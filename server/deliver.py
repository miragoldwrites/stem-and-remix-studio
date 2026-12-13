"""Client deliveries: trimmed, faded, loudness-matched audio with cover art and tags (MP3, M4A, WAV),
a cover image, and a shareable MP4 video with motion, visualizer and fades — zipped together."""
from __future__ import annotations

import io
import json
import queue
import re
import shutil
import subprocess
import threading
import time
import uuid
import zipfile
from pathlib import Path

import soundfile as sf
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from . import settings as S
from .covers import simple_cover
from .paths import DELIVERIES, TRACKS
from .samples import sample_path

router = APIRouter()
_jobs: "queue.Queue[str]" = queue.Queue()
SHAPES = {"square": (1080, 1080), "vertical": (1080, 1920), "wide": (1920, 1080)}
LOUD = {"-14": -14.0, "-16": -16.0, "-9": -9.0}


def ddir(did: str) -> Path:
    if not re.fullmatch(r"[a-f0-9]{12}", did):
        raise HTTPException(400, "bad id")
    return DELIVERIES / did


def _read(did: str) -> dict:
    return json.loads((ddir(did) / "job.json").read_text(encoding="utf-8"))


def _write(did: str, job: dict) -> None:
    p = ddir(did) / "job.json"; tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(job, indent=2), encoding="utf-8"); tmp.replace(p)


def _upd(did: str, **kw) -> dict:
    j = _read(did); j.update(kw); _write(did, j); return j


def _ff(args: list[str]) -> None:
    r = subprocess.run(["ffmpeg", "-y", "-nostdin", "-hide_banner", "-loglevel", "error", *args], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[-600:] or "ffmpeg failed")


def safe(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^\w\-&' ]", "", s or "")).strip()[:80]


def _loudnorm(src: Path, dst: Path, lufs: float) -> str:
    filt = f"loudnorm=I={lufs:g}:TP=-1.0:LRA=11"
    r = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-i", str(src), "-af", filt + ":print_format=json", "-f", "null", "-"],
                       capture_output=True, text=True)
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", r.stderr, re.S)
    if not m:
        shutil.copy(src, dst); return "loudness skipped"
    meas = json.loads(m.group(0))
    two = (f"{filt}:measured_I={meas['input_i']}:measured_TP={meas['input_tp']}:measured_LRA={meas['input_lra']}"
           f":measured_thresh={meas['input_thresh']}:offset={meas['target_offset']}:linear=true")
    _ff(["-i", str(src), "-af", two, "-ar", "44100", "-c:a", "pcm_s16le", str(dst)])
    return f"loudness {meas['input_i']} → {lufs:g} LUFS"


def _video(job: dict, d: Path, master: Path, frame: Path, out: Path, did: str) -> None:
    v = job["video"]
    W, H = SHAPES.get(v.get("shape"), SHAPES["square"])
    total = sf.info(str(master)).duration
    start = max(0.0, float(v.get("from") or 0)) if v.get("range") == "clip" else 0.0
    dur = min(total - start, float(v.get("len") or 30)) if v.get("range") == "clip" else total
    dur = max(1.0, dur)
    fps = 30
    frames = int(dur * fps)
    chains = ["[1:a]asplit=2[av][aa]"]
    # The cover is read once and zoompan generates every frame from it (keeps memory low).
    z = f"1+0.10*on/{frames}" if v.get("motion", "zoom") == "zoom" else "1"
    up = 1.5 if v.get("motion", "zoom") == "zoom" else 1.0
    chains.append(f"[0:v]scale={int(W * up)}:{int(H * up)},zoompan=z='{z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)'"
                  f":d={frames}:s={W}x{H}:fps={fps},setsar=1[bg]")
    color = (v.get("color") or "#ffffff").lstrip("#")
    r, g, b = (int(color[i:i + 2], 16) / 255 for i in (0, 2, 4))
    viz = v.get("viz", "wave")
    vh = int(H * (0.16 if H > W else 0.2)) // 2 * 2
    last = "bg"
    if viz in ("wave", "bars"):
        if viz == "wave":
            chains.append(f"[av]showwaves=s={W}x{vh}:mode=cline:rate={fps}:colors=0x{color}@0.9,format=rgba,colorkey=0x000000:0.01:0[viz]")
        else:
            chains.append(f"[av]showcqt=s={W}x{vh}:r={fps}:sono_h=0:bar_g=2:axis=0:bar_v=12:basefreq=30:endfreq=12000,"
                          f"hue=s=0,format=rgba,colorchannelmixer=rr={r:.3f}:gg={g:.3f}:bb={b:.3f},colorkey=0x000000:0.02:0[viz]")
        y = int(H - vh - H * (0.07 if H > W else 0.05))
        chains.append(f"[bg][viz]overlay=0:{y}:shortest=1[ov]")
        last = "ov"
    else:
        chains.append("[av]anullsink")
    if v.get("fade", True):
        fo = min(1.5, dur / 4)
        chains.append(f"[{last}]fade=t=in:st=0:d=0.8,fade=t=out:st={dur - fo:.2f}:d={fo:.2f}[vout]")
        afilt = f"afade=t=in:st=0:d=0.5,afade=t=out:st={dur - fo:.2f}:d={fo:.2f}"
    else:
        chains.append(f"[{last}]null[vout]")
        afilt = "anull"
    chains.append(f"[aa]{afilt}[aout]")
    cmd = ["ffmpeg", "-y", "-nostdin", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1",
           "-i", str(frame),
           "-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", str(master),
           "-filter_complex", ";".join(chains), "-map", "[vout]", "-map", "[aout]",
           "-t", f"{dur:.3f}", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out)]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    last_t = 0.0
    assert proc.stdout
    for line in proc.stdout:
        if line.startswith("out_time_ms=") and time.time() - last_t > 1:
            try:
                sec = int(line.split("=")[1]) / 1e6
                _upd(did, progress=round(min(99, 40 + 58 * sec / dur), 1)); last_t = time.time()
            except ValueError:
                pass
    err = proc.stderr.read() if proc.stderr else ""
    if proc.wait() != 0:
        raise RuntimeError("Video step failed: " + err.strip()[-500:])


def _default_frame(cover: Path, W: int, H: int, dst: Path) -> None:
    from PIL import Image, ImageFilter
    c = Image.open(cover).convert("RGB")
    bg = c.resize((max(W, H), max(W, H))).filter(ImageFilter.GaussianBlur(40))
    bg = bg.crop(((bg.width - W) // 2, (bg.height - H) // 2, (bg.width - W) // 2 + W, (bg.height - H) // 2 + H))
    bg = Image.blend(bg, Image.new("RGB", (W, H), (0, 0, 0)), 0.35)
    side = int(min(W, H) * 0.78)
    bg.paste(c.resize((side, side)), ((W - side) // 2, int((H - side) * (0.4 if H > W else 0.5))))
    bg.save(dst)


def process(did: str) -> None:
    d = ddir(did)
    job = _read(did)
    try:
        _upd(did, status="working", step="Preparing audio", progress=2)
        src = d / "in.wav"
        _ff(["-i", str(d / job["source_file"]), "-ac", "2", "-ar", "44100", str(src)])
        total = sf.info(str(src)).duration
        a = max(0.0, float(job.get("start") or 0))
        b = float(job.get("end") or 0) or total
        b = min(total, max(a + 0.5, b))
        dur = b - a
        fi, fo = max(0.0, float(job.get("fadeIn") or 0)), max(0.0, float(job.get("fadeOut") or 0))
        af = []
        if fi: af.append(f"afade=t=in:st=0:d={min(fi, dur / 2):.2f}")
        if fo: af.append(f"afade=t=out:st={max(0, dur - fo):.2f}:d={min(fo, dur / 2):.2f}")
        trimmed = d / "trim.wav"
        _ff(["-ss", f"{a:.3f}", "-t", f"{dur:.3f}", "-i", str(src), *(["-af", ",".join(af)] if af else []), "-c:a", "pcm_s16le", str(trimmed)])
        notes = []
        if job.get("tag"):
            tag = S.load()["tag"]
            tp = sample_path(tag.get("sample"))
            if tp:
                tagged = d / "tagged.wav"
                _ff(["-i", str(trimmed), "-i", str(tp), "-filter_complex",
                     f"[1:a]volume={float(tag.get('vol', 1)):.2f}[t];[0:a][t]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97",
                     "-c:a", "pcm_s16le", str(tagged)])
                trimmed = tagged; notes.append("producer tag")
        master = d / "master.wav"
        if job.get("loud") in LOUD:
            _upd(did, step="Matching loudness", progress=15)
            notes.append(_loudnorm(trimmed, master, LOUD[job["loud"]]))
        else:
            shutil.copy(trimmed, master)

        # cover
        _upd(did, step="Cover art", progress=25)
        cover_png = d / "cover_in.png"
        if not cover_png.exists():
            cover_png.write_bytes(simple_cover(job.get("title") or "Untitled", job.get("client") or job.get("event") or ""))
        from PIL import Image
        cover = d / "cover.jpg"
        Image.open(cover_png).convert("RGB").resize((1400, 1400)).save(cover, quality=92)

        base = safe(" - ".join(x for x in [job.get("title"), job.get("client")] if x)) or "Stem Studio mix"
        meta = {
            "title": job.get("title") or base, "artist": job.get("artist") or "", "album_artist": job.get("artist") or "",
            "album": " · ".join(x for x in [job.get("event"), job.get("client")] if x) or (job.get("title") or ""),
            "date": job.get("date") or "", "comment": job.get("note") or "",
        }
        margs = [x for k, v in meta.items() if v for x in ("-metadata", f"{k}={v}")]
        outs = job.get("outputs", {})
        files = []
        _upd(did, step="Writing audio files", progress=32)
        if outs.get("mp3", True):
            f = d / f"{base}.mp3"
            _ff(["-i", str(master), "-i", str(cover), "-map", "0:a", "-map", "1:v", "-c:a", "libmp3lame", "-b:a", "320k",
                 "-c:v", "mjpeg", "-id3v2_version", "3", *margs, "-metadata:s:v", "title=Album cover",
                 "-metadata:s:v", "comment=Cover (front)", "-disposition:v", "attached_pic", str(f)])
            files.append(f.name)
        if outs.get("m4a", True):
            f = d / f"{base}.m4a"
            _ff(["-i", str(master), "-i", str(cover), "-map", "0:a", "-map", "1:v", "-c:a", "aac", "-b:a", "256k",
                 "-c:v", "mjpeg", *margs, "-disposition:v", "attached_pic", str(f)])
            files.append(f.name)
        if outs.get("wav"):
            f = d / f"{base}.wav"
            _ff(["-i", str(master), *margs, "-c:a", "pcm_s16le", str(f)]); files.append(f.name)
        if outs.get("cover", True):
            f = d / f"{base} - cover.jpg"; shutil.copy(cover, f); files.append(f.name)
        if outs.get("mp4", True):
            _upd(did, step="Making the video", progress=40)
            W, H = SHAPES.get(job["video"].get("shape"), SHAPES["square"])
            frame = d / "frame_in.png"
            if not frame.exists():
                frame = d / "frame_auto.png"; _default_frame(cover, W, H, frame)
            f = d / f"{base} - video.mp4"
            _video(job, d, master, frame, f, did)
            files.append(f.name)
        _upd(did, step="Zipping", progress=99)
        z = d / f"{base} - all files.zip"
        with zipfile.ZipFile(z, "w", zipfile.ZIP_STORED) as zf:
            for name in files:
                zf.write(d / name, name)
        for tmp in ("in.wav", "trim.wav", "tagged.wav"):
            (d / tmp).unlink(missing_ok=True)
        _upd(did, status="done", step="Ready", progress=100, files=files, zip=z.name, notes=notes, finished=time.time())
    except Exception as e:  # noqa: BLE001
        _upd(did, status="error", error=str(e))


def worker() -> None:
    while True:
        did = _jobs.get()
        try:
            process(did)
        finally:
            _jobs.task_done()


def start_worker() -> None:
    threading.Thread(target=worker, daemon=True).start()


def create(opts: dict, audio: bytes, audio_name: str, cover: bytes | None = None, frame: bytes | None = None) -> dict:
    did = uuid.uuid4().hex[:12]
    d = DELIVERIES / did; d.mkdir(parents=True)
    ext = Path(audio_name).suffix.lower() or ".wav"
    (d / f"source{ext}").write_bytes(audio)
    if cover: (d / "cover_in.png").write_bytes(cover)
    if frame: (d / "frame_in.png").write_bytes(frame)
    job = {
        "id": did, "created": time.time(), "status": "queued", "progress": 0, "step": "Waiting",
        "source_file": f"source{ext}", "files": [],
        "title": opts.get("title", ""), "client": opts.get("client", ""), "event": opts.get("event", ""),
        "artist": opts.get("artist") or S.load().get("artist", ""), "date": opts.get("date", ""), "note": opts.get("note", ""),
        "start": opts.get("start", 0), "end": opts.get("end", 0), "fadeIn": opts.get("fadeIn", 0), "fadeOut": opts.get("fadeOut", 3),
        "loud": str(opts.get("loud", "-14")), "tag": bool(opts.get("tag")),
        "outputs": opts.get("outputs") or {"mp3": True, "m4a": True, "wav": False, "mp4": True, "cover": True},
        "video": opts.get("video") or {"shape": "square", "motion": "zoom", "viz": "wave", "color": "#ffffff", "range": "all", "fade": True},
    }
    _write(did, job)
    _jobs.put(did)
    return job


@router.post("/api/deliveries")
async def new_delivery(audio: UploadFile = File(...), opts: str = Form("{}"),
                       cover: UploadFile | None = File(None), frame: UploadFile | None = File(None)):
    try:
        o = json.loads(opts)
    except json.JSONDecodeError:
        raise HTTPException(400, "bad options")
    return create(o, await audio.read(), audio.filename or "audio.wav",
                  await cover.read() if cover else None, await frame.read() if frame else None)


def create_from_track(track_id: str, opts: dict) -> dict:
    if not re.fullmatch(r"[a-f0-9]{12}", track_id):
        raise ValueError("bad track id")
    mix = TRACKS / track_id / "mix.wav"
    if not mix.exists():
        raise ValueError("That track isn't ready yet")
    return create(opts, mix.read_bytes(), "mix.wav")


@router.get("/api/deliveries")
def list_deliveries():
    out = []
    for p in DELIVERIES.glob("*/job.json"):
        try:
            out.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            continue
    return sorted(out, key=lambda j: j.get("created", 0), reverse=True)


@router.get("/api/deliveries/{did}")
def get_delivery(did: str):
    return _read(did)


@router.delete("/api/deliveries/{did}")
def delete_delivery(did: str):
    shutil.rmtree(ddir(did), ignore_errors=True)
    return {"ok": True}


@router.get("/api/deliveries/{did}/file/{name}")
def delivery_file(did: str, name: str):
    d = ddir(did).resolve()
    f = (d / name).resolve()
    if f.parent != d or not f.exists():
        raise HTTPException(404)
    return FileResponse(f, filename=f.name)
