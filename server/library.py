"""Set lists, clean edits, and export to Rekordbox (XML) and Serato (crates + cue tags)."""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import struct
import subprocess
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import quote
from xml.sax.saxutils import quoteattr

import numpy as np
import soundfile as sf
from fastapi import APIRouter, HTTPException

from . import settings as S
from .paths import DATA, TRACKS

router = APIRouter()
SETLISTS = DATA / "setlists"
SETLISTS.mkdir(parents=True, exist_ok=True)
NOTE = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]


def _meta(tid: str) -> dict:
    if not re.fullmatch(r"[a-f0-9]{12}", tid or ""):
        raise HTTPException(400, "bad track id")
    p = TRACKS / tid / "meta.json"
    if not p.exists():
        raise HTTPException(404, "track not found")
    return json.loads(p.read_text(encoding="utf-8"))


def _safe(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r'[\\/:*?"<>|]', "", s or "")).strip()[:120] or "Untitled"


# ---------------------------------------------------------------- set lists

def _sid(sid: str) -> str:
    if not re.fullmatch(r"[a-f0-9]{10}", sid):
        raise HTTPException(400, "bad set list id")
    return sid


@router.get("/api/setlists")
def list_setlists():
    out = []
    for p in SETLISTS.glob("*.json"):
        try:
            out.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            pass
    return sorted(out, key=lambda s: s.get("updated", 0), reverse=True)


@router.post("/api/setlists")
def new_setlist(body: dict):
    sid = uuid.uuid4().hex[:10]
    s = {"id": sid, "name": str(body.get("name") or "New set")[:100], "tracks": list(body.get("tracks") or []),
         "notes": "", "updated": time.time()}
    (SETLISTS / f"{sid}.json").write_text(json.dumps(s, indent=2), encoding="utf-8")
    return s


@router.put("/api/setlists/{sid}")
def save_setlist(sid: str, body: dict):
    p = SETLISTS / f"{_sid(sid)}.json"
    s = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"id": sid}
    for k in ("name", "tracks", "notes"):
        if k in body:
            s[k] = body[k]
    s["updated"] = time.time()
    p.write_text(json.dumps(s, indent=2), encoding="utf-8")
    return s


@router.delete("/api/setlists/{sid}")
def delete_setlist(sid: str):
    (SETLISTS / f"{_sid(sid)}.json").unlink(missing_ok=True)
    return {"ok": True}


# ---------------------------------------------------------------- clean edits

WORDS_FILE = Path(__file__).parent / "explicit_words.txt"


def _word_list() -> list[str]:
    base = [w.strip().lower() for w in WORDS_FILE.read_text(encoding="utf-8").splitlines() if w.strip() and not w.startswith("#")]
    extra = [w.strip().lower() for w in (S.load().get("clean_words") or "").split(",") if w.strip()]
    return base + extra


def _is_explicit(word: str, words: list[str]) -> bool:
    w = re.sub(r"[^a-z']", "", word.lower())
    if not w:
        return False
    for bad in words:
        if bad.endswith("*"):
            if w.startswith(bad[:-1]):
                return True
        elif w == bad or w == bad + "s" or w == bad + "ed" or w == bad + "ing" or w == bad + "in" or w == bad + "er":
            return True
    return False


def _censor(word: str) -> str:
    w = word.strip()
    return w[0] + "*" * max(1, len(w) - 1) if w else w


_whisper = {"model": None, "lock": threading.Lock()}


def _model():
    if _whisper["model"] is None:
        try:
            from faster_whisper import WhisperModel
        except ImportError:
            raise HTTPException(501, "The lyrics AI isn't installed yet. Restart Stem & Remix Studio (bash start.sh) so it installs.")
        device = "cpu"
        try:
            import torch
            if torch.cuda.is_available():
                device = "cuda"
        except Exception:
            pass
        try:
            _whisper["model"] = WhisperModel(os.environ.get("STEM_STUDIO_WHISPER", "small.en"), device=device,
                                             compute_type="float16" if device == "cuda" else "int8")
        except Exception as e:  # noqa: BLE001
            raise HTTPException(502, f"Couldn't load the speech model (it downloads once, ~500 MB): {e}")
    return _whisper["model"]


def _lyrics_path(tid: str) -> Path:
    return TRACKS / tid / "lyrics.json"


def _flag(lyrics: dict) -> dict:
    words = _word_list()
    for seg in lyrics.get("lines", []):
        for w in seg["words"]:
            w["x"] = _is_explicit(w["w"], words)
    return lyrics


def transcribe(tid: str) -> dict:
    """Transcribe the vocal stem with word timings (free Whisper model, runs on this computer)."""
    m = _meta(tid)
    voc = TRACKS / tid / (m.get("stems") or {}).get("vocals", "")
    if not voc.is_file():
        raise HTTPException(400, "This track has no vocal stem")
    with _whisper["lock"]:
        segments, _ = _model().transcribe(str(voc), word_timestamps=True, vad_filter=True, language="en")
        lines = []
        for seg in segments:
            ws = [{"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3)} for w in (seg.words or []) if w.word.strip()]
            if ws:
                lines.append({"s": ws[0]["s"], "e": ws[-1]["e"], "words": ws})
    lyrics = _flag({"lines": lines, "edited": False, "made": time.time()})
    _lyrics_path(tid).write_text(json.dumps(lyrics), encoding="utf-8")
    p = TRACKS / tid / "meta.json"
    mm = json.loads(p.read_text(encoding="utf-8")); mm["has_lyrics"] = True; p.write_text(json.dumps(mm, indent=2), encoding="utf-8")
    return lyrics


@router.get("/api/tracks/{tid}/lyrics")
def get_lyrics(tid: str):
    _meta(tid)
    p = _lyrics_path(tid)
    if not p.exists():
        return {"lines": None}
    return _flag(json.loads(p.read_text(encoding="utf-8")))


@router.post("/api/tracks/{tid}/lyrics")
def make_lyrics(tid: str):
    return transcribe(tid)


@router.put("/api/tracks/{tid}/lyrics")
def save_lyrics(tid: str, body: dict):
    _meta(tid)
    lines = []
    for ln in body.get("lines", []):
        ws = [{"w": str(w["w"])[:60], "s": float(w["s"]), "e": float(w["e"])} for w in ln.get("words", []) if str(w.get("w", "")).strip()]
        if ws:
            lines.append({"s": ws[0]["s"], "e": ws[-1]["e"], "words": ws})
    lyrics = _flag({"lines": lines, "edited": True, "made": time.time()})
    _lyrics_path(tid).write_text(json.dumps(lyrics), encoding="utf-8")
    return lyrics


@router.post("/api/tracks/{tid}/find-explicit")
def find_explicit(tid: str):
    """List explicit words with their times (uses the saved lyrics, or transcribes first)."""
    p = _lyrics_path(tid)
    lyrics = _flag(json.loads(p.read_text(encoding="utf-8"))) if p.exists() else transcribe(tid)
    hits, n = [], 0
    for ln in lyrics["lines"]:
        for w in ln["words"]:
            n += 1
            if w["x"]:
                hits.append({"word": _censor(w["w"]), "start": round(max(0.0, w["s"] - 0.05), 3), "end": round(w["e"] + 0.05, 3)})
    return {"hits": hits, "words": n}


@router.post("/api/tracks/{tid}/clip-to-sample")
def clip_to_sample(tid: str, body: dict):
    """Cut a stretch of a stem (default: vocals) into a new sampler sound, optionally onto a pad."""
    from . import samples
    m = _meta(tid)
    stem = body.get("stem", "vocals")
    rel = (m.get("stems") or {}).get(stem) if stem != "mix" else "mix.wav"
    if not rel:
        raise HTTPException(400, "No such stem")
    a, b = float(body.get("start", 0)), float(body.get("end", 0))
    if b - a < 0.05 or b - a > 60:
        raise HTTPException(400, "Pick between a split second and 60 seconds")
    info = sf.info(str(TRACKS / tid / rel))
    y, sr = sf.read(str(TRACKS / tid / rel), start=int(a * info.samplerate), stop=int(b * info.samplerate), always_2d=True)
    tmp = TRACKS / tid / f"clip_{uuid.uuid4().hex[:6]}.wav"
    sf.write(str(tmp), y, sr)
    try:
        meta = samples.import_audio(tmp, str(body.get("name") or "Vocal chop")[:60], trim=False)
    finally:
        tmp.unlink(missing_ok=True)
    pad = body.get("pad")
    if isinstance(pad, int) and 0 <= pad < 16:
        s = S.load(); s["pads"][pad] = meta["id"]; S.save(s)
    return meta


def _apply_region(v: np.ndarray, sr: int, start: float, end: float, mode: str) -> None:
    a, b = max(0, int(start * sr)), min(len(v), int(end * sr))
    if b - a < 8:
        return
    f = min((b - a) // 4, int(0.012 * sr))
    ramp_in, ramp_out = np.linspace(0, 1, f)[:, None], np.linspace(1, 0, f)[:, None]
    seg = v[a:b].copy()
    if mode == "reverse":
        new = seg[::-1].copy()
    elif mode == "bleep":
        t = np.arange(b - a) / sr
        tone = (0.18 * np.sin(2 * np.pi * 1000 * t))[:, None] * np.ones((1, v.shape[1]))
        new = tone
    else:  # mute
        new = np.zeros_like(seg)
    # crossfade the edges so there are no clicks
    new[:f] = seg[:f] * ramp_out + new[:f] * ramp_in
    new[-f:] = new[-f:] * ramp_out + seg[-f:] * ramp_in
    v[a:b] = new


@router.post("/api/tracks/{tid}/clean")
def make_clean(tid: str, body: dict):
    """Render a clean version (vocal edits) as a new library track."""
    from .app import write_meta

    m = _meta(tid)
    regions = [r for r in body.get("regions") or [] if float(r.get("end", 0)) > float(r.get("start", 0))]
    if not regions:
        raise HTTPException(400, "Mark at least one spot to clean first")
    src = TRACKS / tid
    if not (src / m["stems"].get("vocals", "x")).is_file():
        raise HTTPException(400, "This track has no vocal stem")
    nid = uuid.uuid4().hex[:12]
    dst = TRACKS / nid
    (dst / "stems").mkdir(parents=True)
    mix = None
    for stem, rel in m["stems"].items():
        y, sr = sf.read(str(src / rel), always_2d=True, dtype="float32")
        if stem == "vocals":
            for r in regions:
                _apply_region(y, sr, float(r["start"]), float(r["end"]), r.get("mode", "mute"))
        sf.write(str(dst / rel), y, sr, subtype="PCM_16")
        mix = y.copy() if mix is None else mix[: min(len(mix), len(y))] + y[: min(len(mix), len(y))]
    peak = float(np.max(np.abs(mix))) if mix is not None and mix.size else 0
    if peak > 0.99:
        mix = mix / peak * 0.99
    sf.write(str(dst / "mix.wav"), mix, sr, subtype="PCM_16")
    if (src / "midi").exists():
        shutil.copytree(src / "midi", dst / "midi")
    meta = json.loads(json.dumps(m))
    meta.update({"id": nid, "title": body.get("title") or f"{m['title']} (Clean)", "created": time.time(),
                 "source_file": "mix.wav", "clean_of": tid, "clean_regions": regions, "log": ["Clean version"],
                 "status": "done", "progress": 100})
    meta.pop("explicit", None)
    write_meta(nid, meta)
    # remember the marks on the original so they can be adjusted later
    p = src / "meta.json"
    m2 = json.loads(p.read_text(encoding="utf-8")); m2["clean_regions"] = regions; p.write_text(json.dumps(m2, indent=2), encoding="utf-8")
    return meta


# ---------------------------------------------------------------- export: Rekordbox XML + Serato crates

_jobs: dict[str, dict] = {}


def _serato_markers2(cues: list, bpm_lock: bool = False) -> bytes:
    """Serato 'Markers2' GEOB payload with hot cues (format documented by the serato-tags project)."""
    colors = [(0xCC, 0x00, 0x00), (0xCC, 0x88, 0x00), (0x00, 0x00, 0xCC), (0xCC, 0xCC, 0x00),
              (0x00, 0xCC, 0x00), (0xCC, 0x00, 0xCC), (0x00, 0xCC, 0xCC), (0x88, 0x00, 0xCC)]

    def entry(name: str, data: bytes) -> bytes:
        return name.encode() + b"\x00" + struct.pack(">I", len(data)) + data

    body = entry("COLOR", b"\x00" + bytes((0xFF, 0xFF, 0xFF)))
    for i, c in enumerate(cues[:8]):
        if c is None:
            continue
        data = b"\x00" + bytes([i]) + struct.pack(">I", int(c * 1000)) + b"\x00" + bytes(colors[i]) + b"\x00\x00" + b"\x00"
        body += entry("CUE", data)
    body += entry("BPMLOCK", b"\x01" if bpm_lock else b"\x00")
    raw = b"\x01\x01" + body + b"\x00"
    b64 = base64.b64encode(raw).rstrip(b"=")
    b64 = b"\n".join(b64[i:i + 72] for i in range(0, len(b64), 72))
    out = b"\x01\x01" + b64 + b"\x00"
    return out + b"\x00" * max(0, 470 - len(out))


def _tag_file(path: Path, title: str, artist: str, bpm: float, key: str, cues: list) -> None:
    from mutagen.aiff import AIFF
    from mutagen.id3 import GEOB, TBPM, TIT2, TKEY, TPE1, TXXX

    f = AIFF(str(path))
    if f.tags is None:
        f.add_tags()
    t = f.tags
    t.add(TIT2(encoding=3, text=title))
    if artist:
        t.add(TPE1(encoding=3, text=artist))
    t.add(TBPM(encoding=3, text=f"{bpm:.2f}"))
    if key:
        t.add(TKEY(encoding=3, text=key))
    t.add(TXXX(encoding=3, desc="Made with", text="Stem & Remix Studio"))
    t.add(GEOB(encoding=0, mime="application/octet-stream", desc="Serato Markers2", data=_serato_markers2(cues)))
    f.save()


def _crate_bytes(paths: list[Path]) -> bytes:
    def field(tag: bytes, data: bytes) -> bytes:
        return tag + struct.pack(">I", len(data)) + data

    out = field(b"vrsn", "1.0/Serato ScratchLive Crate".encode("utf-16-be"))
    for p in paths:
        rel = str(p.resolve())
        anchor = p.resolve().anchor
        rel = rel[len(anchor):] if anchor and rel.startswith(anchor) else rel.lstrip("/")
        out += field(b"otrk", field(b"ptrk", rel.encode("utf-16-be")))
    return out


def _location(p: Path) -> str:
    s = p.resolve().as_posix()
    if not s.startswith("/"):
        s = "/" + s  # Windows drive letter
    return "file://localhost" + quote(s, safe="/:")


def _run_export(jid: str, body: dict) -> None:
    job = _jobs[jid]
    try:
        tids = body.get("tracks") or []
        inc = body.get("include") or {"mix": True}
        name = _safe(body.get("name") or time.strftime("Stem Studio %Y-%m-%d"))
        dest = Path(body.get("dest") or (Path.home() / "Music" / "Stem Studio Export")).expanduser() / name
        dest.mkdir(parents=True, exist_ok=True)
        artist = S.load().get("artist", "")
        exported: list[dict] = []   # {path, title, bpm, key, first_beat, cues, seconds}
        for n, tid in enumerate(tids):
            m = _meta(tid)
            if m.get("status") != "done":
                continue
            a = m.get("analysis") or {}
            job.update(step=f"{n + 1}/{len(tids)} · {m['title']}", progress=round(90 * n / max(1, len(tids))))
            d = TRACKS / tid
            versions: list[tuple[str, list[Path]]] = []
            if inc.get("mix", True):
                versions.append(("", [d / "mix.wav"]))
            stems = {k: d / v for k, v in (m.get("stems") or {}).items()}
            if inc.get("acapella") and "vocals" in stems:
                versions.append((" (Acapella)", [stems["vocals"]]))
            if inc.get("instrumental") and "vocals" in stems:
                versions.append((" (Instrumental)", [p for k, p in stems.items() if k != "vocals"]))
            if inc.get("stems"):
                for k, p in stems.items():
                    versions.append((f" ({k.capitalize()})", [p]))
            for suffix, parts in versions:
                title = f"{m['title']}{suffix}"
                out = dest / f"{_safe(title)}.aiff"
                mix = None
                for p in parts:
                    y, sr = sf.read(str(p), always_2d=True, dtype="float32")
                    mix = y if mix is None else mix[: min(len(mix), len(y))] + y[: min(len(mix), len(y))]
                peak = float(np.max(np.abs(mix))) if mix.size else 0
                if peak > 0.99:
                    mix = mix / peak * 0.99
                tmp = out.with_suffix(".wav")
                sf.write(str(tmp), mix, sr, subtype="PCM_16")
                subprocess.run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(tmp), "-c:a", "pcm_s16be", str(out)], check=True)
                tmp.unlink(missing_ok=True)
                cues = (m.get("cues") or [None] * 8)[:8]
                _tag_file(out, title, artist, float(a.get("bpm") or 0), a.get("key", ""), cues)
                exported.append({"path": out, "title": title, "bpm": float(a.get("bpm") or 0), "key": a.get("key", ""),
                                 "first_beat": float(a.get("first_beat") or 0), "cues": cues,
                                 "seconds": int(len(mix) / sr), "tid": tid})
        fmts = body.get("formats") or {"rekordbox": True, "serato": True}
        notes = []
        playlist = _safe(body.get("playlist") or name)
        if fmts.get("rekordbox", True):
            job.update(step="Writing rekordbox.xml", progress=93)
            xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<DJ_PLAYLISTS Version="1.0.0">',
                   '  <PRODUCT Name="Stem Studio" Version="1.0" Company="Mira Gold Writing Forge"/>', f'  <COLLECTION Entries="{len(exported)}">']
            for i, e in enumerate(exported, 1):
                xml.append(f'    <TRACK TrackID="{i}" Name={quoteattr(e["title"])} Artist={quoteattr(artist)} Kind="AIFF File" '
                           f'TotalTime="{e["seconds"]}" AverageBpm="{e["bpm"]:.2f}" Tonality={quoteattr(e["key"])} '
                           f'Location={quoteattr(_location(e["path"]))} DateAdded="{time.strftime("%Y-%m-%d")}" Comments="Stem Studio">')
                if e["bpm"]:
                    xml.append(f'      <TEMPO Inizio="{e["first_beat"]:.3f}" Bpm="{e["bpm"]:.2f}" Metro="4/4" Battito="1"/>')
                for n, c in enumerate(e["cues"]):
                    if c is not None:
                        xml.append(f'      <POSITION_MARK Name="" Type="0" Start="{c:.3f}" Num="{n}"/>')
                xml.append('    </TRACK>')
            xml += ['  </COLLECTION>', '  <PLAYLISTS>', '    <NODE Type="0" Name="ROOT" Count="1">',
                    '      <NODE Type="0" Name="Stem Studio" Count="1">',
                    f'        <NODE Name={quoteattr(playlist)} Type="1" KeyType="0" Entries="{len(exported)}">']
            xml += [f'          <TRACK Key="{i}"/>' for i in range(1, len(exported) + 1)]
            xml += ['        </NODE>', '      </NODE>', '    </NODE>', '  </PLAYLISTS>', '</DJ_PLAYLISTS>']
            (dest / "rekordbox.xml").write_text("\n".join(xml), encoding="utf-8")
            notes.append(f"Rekordbox: {dest / 'rekordbox.xml'}")
        if fmts.get("serato", True):
            job.update(step="Writing Serato crate", progress=97)
            crate = _crate_bytes([e["path"] for e in exported])
            crate_name = "Stem Studio%%" + re.sub(r"[%/\\]", "-", playlist) + ".crate"
            (dest / crate_name).write_bytes(crate)
            serato = Path.home() / "Music" / "_Serato_"
            if body.get("serato_install", True) and serato.is_dir():
                (serato / "Subcrates").mkdir(exist_ok=True)
                (serato / "Subcrates" / crate_name).write_bytes(crate)
                notes.append(f"Serato: crate “Stem Studio › {playlist}” added (restart Serato to see it)")
            else:
                notes.append("Serato: open Serato once on this computer, then export again to add the crate automatically — "
                             "or drag the export folder into Serato's library")
        job.update(status="done", progress=100, step="Done", folder=str(dest), files=len(exported), notes=notes)
    except Exception as e:  # noqa: BLE001
        job.update(status="error", error=str(e))


@router.post("/api/export")
def start_export(body: dict):
    if not body.get("tracks"):
        raise HTTPException(400, "Pick at least one track")
    jid = uuid.uuid4().hex[:10]
    _jobs[jid] = {"id": jid, "status": "working", "progress": 0, "step": "Starting"}
    threading.Thread(target=_run_export, args=(jid, body), daemon=True).start()
    return _jobs[jid]


@router.get("/api/export/{jid}")
def export_status(jid: str):
    if jid not in _jobs:
        raise HTTPException(404)
    return _jobs[jid]


@router.post("/api/export/{jid}/open")
def open_folder(jid: str):
    """Show the export folder in Finder / Explorer."""
    folder = _jobs.get(jid, {}).get("folder")
    if not folder:
        raise HTTPException(404)
    import platform
    sysname = platform.system()
    cmd = ["open", folder] if sysname == "Darwin" else ["explorer", folder] if sysname == "Windows" else ["xdg-open", folder]
    try:
        subprocess.Popen(cmd)
    except Exception:
        pass
    return {"ok": True}


# ---------------------------------------------------------------- notes (piano roll from the MIDI transcription)

@router.get("/api/tracks/{tid}/notes")
def get_notes(tid: str, stem: str = "vocals"):
    import pretty_midi

    m = _meta(tid)
    rel = (m.get("midi") or {}).get(stem)
    if not rel or not (TRACKS / tid / rel).is_file():
        raise HTTPException(404, "No notes for that part")
    pm = pretty_midi.PrettyMIDI(str(TRACKS / tid / rel))
    notes = []
    for inst in pm.instruments:
        for n in inst.notes:
            notes.append([round(n.start, 3), round(n.end, 3), int(n.pitch), int(n.velocity)])
    notes.sort()
    return {"stem": stem, "drums": any(i.is_drum for i in pm.instruments), "notes": notes[:20000]}


# ---------------------------------------------------------------- sheet music (MusicXML via music21)

@router.get("/api/tracks/{tid}/score")
def get_score(tid: str, stem: str = "vocals", refresh: bool = False):
    """Turn a part's MIDI into readable sheet music (MusicXML): lined up to the beat, quantized to 16ths/triplets,
    with the song's key and tempo. Opens in the app, or in MuseScore / Sibelius / Finale / Dorico."""
    from fastapi.responses import Response
    import pretty_midi

    m = _meta(tid)
    rel = (m.get("midi") or {}).get(stem)
    if not rel or not (TRACKS / tid / rel).is_file() or stem == "drums":
        raise HTTPException(404, "No sheet music for that part" + (" (drums show on the piano roll)" if stem == "drums" else ""))
    out = TRACKS / tid / "midi" / f"{stem}.musicxml"
    if out.exists() and not refresh and out.stat().st_mtime >= (TRACKS / tid / rel).stat().st_mtime:
        return Response(out.read_bytes(), media_type="application/vnd.recordare.musicxml+xml")
    try:
        from music21 import clef, converter, key as m21key, metadata, meter, tempo as m21tempo
    except ImportError:
        raise HTTPException(501, "Sheet music needs music21 — restart Stem & Remix Studio (bash start.sh) so it installs.")
    a = m.get("analysis") or {}
    bpm, first = float(a.get("bpm") or 120), float(a.get("first_beat") or 0)
    src = pretty_midi.PrettyMIDI(str(TRACKS / tid / rel))
    pm = pretty_midi.PrettyMIDI(initial_tempo=float(round(bpm)))
    inst = pretty_midi.Instrument(program=src.instruments[0].program if src.instruments else 0, name=stem)
    for i in src.instruments:
        for n in i.notes:
            s, e = n.start - first, n.end - first
            if e > 0.02:
                inst.notes.append(pretty_midi.Note(n.velocity, n.pitch, max(0.0, s), e))
    pm.instruments.append(inst)
    tmp = out.with_suffix(".aligned.mid")
    pm.write(str(tmp))
    try:
        score = converter.parse(str(tmp), quantizePost=True, quarterLengthDivisors=(4, 3))
    finally:
        tmp.unlink(missing_ok=True)
    score.metadata = metadata.Metadata()
    score.metadata.title = m.get("title", "")
    score.metadata.movementName = ""
    score.metadata.movementNumber = None
    score.metadata.composer = f"{stem.capitalize()} · transcribed by Stem & Remix Studio"
    tonic = NOTE[int(a.get("tonic", 0))].replace("b", "-")
    try:
        ks = m21key.Key(tonic, "minor" if a.get("mode") == "minor" else "major")
    except Exception:
        ks = None
    pitches = [n.pitch for n in inst.notes]
    low = bool(pitches) and sorted(pitches)[len(pitches) // 2] < 55
    for part in score.parts:
        meas = part.getElementsByClass("Measure")
        first_m = meas[0] if len(meas) else None
        target = first_m if first_m is not None else part
        for cls in (m21key.KeySignature, m21tempo.MetronomeMark):
            for old in list(part.recurse().getElementsByClass(cls)):
                old.activeSite.remove(old)
        if ks is not None:
            target.insert(0, ks)
        target.insert(0, clef.BassClef() if low or stem == "bass" else clef.TrebleClef())
        if not part.recurse().getElementsByClass(meter.TimeSignature):
            target.insert(0, meter.TimeSignature("4/4"))
        target.insert(0, m21tempo.MetronomeMark(number=round(bpm)))
        part.partName = stem.capitalize()
    score.write("musicxml", fp=str(out))
    return Response(out.read_bytes(), media_type="application/vnd.recordare.musicxml+xml")
