"""Stem & Remix Studio — local AI stem splitter, analyzer, remix maker and DJ decks."""
from __future__ import annotations

import json
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import analysis, assistant, covers, deliver, library, samples, settings
from .paths import DATA, TRACKS, WEB

STEM_SETS = {
    "4": ("htdemucs", ["vocals", "drums", "bass", "other"]),
    "6": ("htdemucs_6s", ["vocals", "drums", "bass", "guitar", "piano", "other"]),
}
AUDIO_EXT = {".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".aiff", ".aif", ".wma", ".webm", ".mp4"}

app = FastAPI(title="Stem & Remix Studio")
for _r in (settings.router, samples.router, covers.router, deliver.router, assistant.router, library.router):
    app.include_router(_r)
_lock = threading.Lock()
_jobs: "queue.Queue[str]" = queue.Queue()


# ---------------------------------------------------------------- metadata helpers

def tdir(tid: str) -> Path:
    if not re.fullmatch(r"[a-f0-9]{12}", tid):
        raise HTTPException(400, "bad track id")
    return TRACKS / tid


def read_meta(tid: str) -> dict:
    p = tdir(tid) / "meta.json"
    if not p.exists():
        raise HTTPException(404, "track not found")
    return json.loads(p.read_text(encoding="utf-8"))


def write_meta(tid: str, meta: dict) -> None:
    with _lock:
        p = tdir(tid) / "meta.json"
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(meta, indent=2), encoding="utf-8")
        tmp.replace(p)


def update(tid: str, **kw) -> dict:
    meta = read_meta(tid)
    meta.update(kw)
    write_meta(tid, meta)
    return meta


def log(tid: str, msg: str) -> None:
    print(f"[{tid}] {msg}", flush=True)
    meta = read_meta(tid)
    meta.setdefault("log", []).append(msg)
    meta["log"] = meta["log"][-40:]
    write_meta(tid, meta)


def pick_device() -> str:
    forced = os.environ.get("STEM_STUDIO_DEVICE")
    if forced:
        return forced
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda"
    except Exception:
        pass
    return "cpu"


# ---------------------------------------------------------------- processing pipeline

def run_demucs(tid: str, src: Path, model: str) -> Path:
    out = tdir(tid) / "demucs"
    cmd = [
        sys.executable, "-m", "demucs.separate",
        "-n", model, "-d", pick_device(),
        "-o", str(out), "--filename", "{stem}.{ext}",
        str(src),
    ]
    log(tid, f"Separating with {model} on {pick_device()}…")
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    buf, last = "", 0.0
    assert proc.stdout
    while True:
        ch = proc.stdout.read(1)
        if not ch:
            break
        if ch in "\r\n":
            m = re.search(r"(\d+(?:\.\d+)?)%", buf)
            if m and time.time() - last > 1.0:
                update(tid, progress=round(float(m.group(1)), 1))
                last = time.time()
            elif buf.strip() and "%" not in buf:
                print(f"[{tid}] demucs: {buf.strip()}", flush=True)
            buf = ""
        else:
            buf += ch
    if proc.wait() != 0:
        raise RuntimeError("Demucs failed — see the terminal window for details.")
    return out / model


def process(tid: str) -> None:
    meta = read_meta(tid)
    d = tdir(tid)
    try:
        model, stems = STEM_SETS[meta.get("stem_set", "4")]
        mix = d / "mix.wav"
        update(tid, status="converting", progress=0)
        subprocess.run(
            ["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(d / meta["source_file"]), "-ac", "2", "-ar", "44100", str(mix)],
            check=True,
        )
        update(tid, status="separating", progress=0)
        stem_dir = run_demucs(tid, mix, model)
        stem_files: dict[str, str] = {}
        for s in stems:
            f = stem_dir / f"{s}.wav"
            if f.exists():
                dest = d / "stems" / f"{s}.wav"
                dest.parent.mkdir(exist_ok=True)
                shutil.move(str(f), dest)
                stem_files[s] = f"stems/{s}.wav"
        shutil.rmtree(d / "demucs", ignore_errors=True)
        update(tid, stems=stem_files, status="analyzing", progress=0)

        log(tid, "Detecting tempo, key and chords…")
        harmonic = [d / p for s, p in stem_files.items() if s != "drums"]
        info = analysis.analyze(mix, harmonic or None)
        info.update(analysis.level_info(mix))
        update(tid, analysis=info, status="midi")

        log(tid, "Transcribing MIDI…")
        midi = analysis.extract_midi(
            {s: d / p for s, p in stem_files.items()}, d / "midi", info["bpm"], log=lambda m: log(tid, m)
        )
        update(tid, midi={k: f"midi/{v}" for k, v in midi.items()}, status="done", progress=100)
        log(tid, "Done.")
    except Exception as e:  # noqa: BLE001
        log(tid, f"Error: {e}")
        update(tid, status="error", error=str(e))


def worker() -> None:
    while True:
        tid = _jobs.get()
        try:
            process(tid)
        finally:
            _jobs.task_done()


def _backfill_levels() -> None:
    """Older tracks: measure loudness once so they can be level-matched."""
    for p in sorted(TRACKS.glob("*/meta.json")):
        try:
            m = json.loads(p.read_text(encoding="utf-8"))
            if m.get("status") != "done" or "gain_db" in (m.get("analysis") or {}):
                continue
            info = analysis.level_info(p.parent / "mix.wav")
            m2 = read_meta(m["id"]); m2["analysis"].update(info); write_meta(m["id"], m2)
            print(f"[{m['id']}] loudness {info['lufs']} LUFS", flush=True)
        except Exception as e:  # noqa: BLE001
            print("level backfill skipped:", e, flush=True)


@app.on_event("startup")
def _startup() -> None:
    threading.Thread(target=worker, daemon=True).start()
    deliver.start_worker()
    threading.Thread(target=_backfill_levels, daemon=True).start()
    try:
        samples.ensure_starter_kit()
    except Exception as e:  # never block startup on the kit
        print("starter kit skipped:", e)
    # Re-queue anything interrupted by a restart
    for p in sorted(TRACKS.glob("*/meta.json")):
        m = json.loads(p.read_text(encoding="utf-8"))
        if m.get("status") not in ("done", "error"):
            _jobs.put(m["id"])


# ---------------------------------------------------------------- API

@app.get("/api/health")
def health():
    return {
        "app": "stem-remix-studio",
        "ffmpeg": bool(shutil.which("ffmpeg")),
        "rubberband": bool(shutil.which("rubberband")),
        "basic_pitch": analysis.HAVE_BASIC_PITCH,
        "device": pick_device(),
        "queue": _jobs.qsize(),
    }


@app.get("/api/tools")
def tool_list():
    from . import tools
    return tools.schemas(include_ui=False)


@app.post("/api/tools/{name}")
def tool_call(name: str, body: dict):
    from . import tools
    if name not in tools.SERVER_TOOLS:
        raise HTTPException(404, "unknown tool")
    result, _ = tools.run(name, body or {})
    return JSONResponse(json.loads(result))


@app.get("/api/mcp-info")
def mcp_info():
    root = Path(__file__).resolve().parent.parent
    if getattr(sys, "frozen", False):  # the downloadable app has no Python for an AI app to run
        return {"packaged": True}
    return {"python": sys.executable, "script": str(root / "mcp_server.py")}


@app.get("/api/tracks")
def list_tracks():
    out = []
    for p in TRACKS.glob("*/meta.json"):
        try:
            out.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            continue
    out.sort(key=lambda m: m.get("created", 0), reverse=True)
    return out


def new_track(title: str, ext: str, stem_set: str) -> tuple[str, Path, dict]:
    tid = uuid.uuid4().hex[:12]
    d = tdir(tid)
    d.mkdir(parents=True)
    meta = {
        "id": tid, "title": title, "source_file": f"source{ext}", "stem_set": stem_set if stem_set in STEM_SETS else "4",
        "status": "queued", "progress": 0, "created": time.time(), "log": [],
    }
    return tid, d / meta["source_file"], meta


@app.post("/api/tracks")
async def upload(file: UploadFile = File(...), stem_set: str = Form("4")):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in AUDIO_EXT:
        raise HTTPException(400, f"Unsupported file type {ext}")
    tid, src, meta = new_track(Path(file.filename or "Untitled").stem, ext, stem_set)
    with src.open("wb") as fh:
        while chunk := await file.read(1 << 20):
            fh.write(chunk)
    write_meta(tid, meta)
    _jobs.put(tid)
    return meta


def add_track_from_path(path: Path, stem_set: str = "4") -> dict:
    ext = path.suffix.lower()
    if ext not in AUDIO_EXT:
        raise ValueError(f"Unsupported file type {ext}")
    tid, src, meta = new_track(path.stem, ext, stem_set)
    shutil.copy(path, src)
    write_meta(tid, meta)
    _jobs.put(tid)
    return meta


@app.get("/api/tracks/{tid}")
def get_track(tid: str):
    return read_meta(tid)


@app.patch("/api/tracks/{tid}")
def rename(tid: str, body: dict):
    meta = read_meta(tid)
    if "title" in body:
        meta["title"] = str(body["title"])[:200]
    if "cues" in body and isinstance(body["cues"], list):  # DJ hot cues, kept with the track
        meta["cues"] = [None if c is None else round(float(c), 3) for c in body["cues"][:8]] + [None] * max(0, 8 - len(body["cues"]))
    if "clean_regions" in body and isinstance(body["clean_regions"], list):
        meta["clean_regions"] = [{"start": float(r["start"]), "end": float(r["end"]), "mode": str(r.get("mode", "mute"))}
                                 for r in body["clean_regions"] if "start" in r and "end" in r][:500]
    if "bpm" in body and meta.get("analysis"):  # manual BPM correction (e.g. half/double time)
        meta["analysis"]["bpm"] = float(body["bpm"])
    write_meta(tid, meta)
    return meta


@app.delete("/api/tracks/{tid}")
def delete(tid: str):
    d = tdir(tid)
    if d.exists():
        shutil.rmtree(d)
    return {"ok": True}


@app.post("/api/tracks/{tid}/retry")
def retry(tid: str):
    update(tid, status="queued", error=None, progress=0)
    _jobs.put(tid)
    return read_meta(tid)


@app.get("/api/tracks/{tid}/file/{path:path}")
def track_file(tid: str, path: str):
    d = tdir(tid).resolve()
    f = (d / path).resolve()
    if d not in f.parents or not f.exists():
        raise HTTPException(404)
    meta = read_meta(tid)
    nice = re.sub(r"[^\w\- ]", "", meta.get("title", "track")).strip() or "track"
    return FileResponse(f, filename=f"{nice} - {f.name}")


@app.get("/api/tracks/{tid}/stretch")
def stretch(tid: str, stem: str, rate: float = 1.0, semitones: float = 0.0):
    """Return a stem time-stretched / pitch-shifted (cached). stem may be 'mix'."""
    meta = read_meta(tid)
    d = tdir(tid)
    if stem == "mix":
        src = d / "mix.wav"
    elif stem in meta.get("stems", {}):
        src = d / meta["stems"][stem]
    else:
        raise HTTPException(404, "no such stem")
    rate = max(0.5, min(2.0, rate))
    semitones = max(-12.0, min(12.0, semitones))
    if abs(rate - 1) < 1e-3 and abs(semitones) < 1e-3:
        return FileResponse(src)
    cache = d / "cache"
    cache.mkdir(exist_ok=True)
    dst = cache / f"{stem}_r{rate:.4f}_p{semitones:+.2f}.wav"
    if not dst.exists():
        tmp = dst.with_name("tmp_" + uuid.uuid4().hex[:6] + ".wav")
        analysis.stretch_file(src, tmp, rate, semitones)
        tmp.replace(dst)
    return FileResponse(dst)


@app.post("/api/convert")
async def convert(file: UploadFile = File(...), fmt: str = Form("wav")):
    """Convert a browser recording (webm/ogg) to wav or mp3."""
    if fmt not in ("wav", "mp3"):
        fmt = "wav"
    tmpdir = DATA / "exports"
    tmpdir.mkdir(exist_ok=True)
    name = uuid.uuid4().hex[:8]
    src = tmpdir / f"{name}.in"
    src.write_bytes(await file.read())
    dst = tmpdir / f"Stem-Studio-set-{time.strftime('%Y%m%d-%H%M')}.{fmt}"
    args = ["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(src)]
    args += ["-b:a", "320k"] if fmt == "mp3" else ["-ar", "44100"]
    subprocess.run(args + [str(dst)], check=True)
    src.unlink(missing_ok=True)
    return FileResponse(dst, filename=dst.name)


@app.exception_handler(subprocess.CalledProcessError)
async def _cpe(_, exc):
    return JSONResponse({"detail": f"Command failed: {exc}"}, status_code=500)


@app.get("/api/update-check")
def update_check():
    """Is a newer version on GitHub? (Cached for 6 hours; offline just means no banner.)"""
    from . import updates
    return updates.check()


@app.post("/api/update-install")
def update_install():
    """Desktop app only: download the new release, swap it in and reopen."""
    from . import updates
    return updates.install()


@app.get("/api/update-status")
def update_status():
    from . import updates
    return updates.status()


app.mount("/", StaticFiles(directory=WEB, html=True), name="web")
