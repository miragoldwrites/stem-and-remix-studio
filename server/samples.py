"""Sampler sounds: a free built-in starter kit, recordings and uploads. Also saved remix projects."""
from __future__ import annotations

import json
import re
import subprocess
import threading
import uuid
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from . import settings as S
from .paths import PROJECTS, SAMPLES

router = APIRouter()
META = SAMPLES / "samples.json"
_lock = threading.Lock()
SR = 44100
COLORS = ["#ff5c8a", "#ffb020", "#4cc9f0", "#9b5de5", "#00f5a0", "#f9c74f", "#f15bb5", "#5a6cff"]


def _read() -> list[dict]:
    try:
        return json.loads(META.read_text(encoding="utf-8")) if META.exists() else []
    except Exception:
        return []


def _write(items: list[dict]) -> None:
    tmp = META.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, indent=2), encoding="utf-8")
    tmp.replace(META)


def _public(s: dict) -> dict:
    return {**s, "url": f"/api/samples/{s['id']}/audio?v={s.get('v', 1)}"}


def _new_meta(name: str, path: Path, **kw) -> dict:
    info = sf.info(str(path))
    return {
        "id": path.stem, "name": name[:60], "duration": round(info.duration, 3),
        "mode": kw.get("mode", "oneshot"), "gain": 1.0, "pitch": 0,
        "fx": {"radio": 0, "robot": 0, "echo": 0, "reverb": 0}, "reverse": False,
        "color": kw.get("color", COLORS[hash(name) % len(COLORS)]), "kit": kw.get("kit", False),
        "bpm": kw.get("bpm"), "v": 1,
    }


# ---------------------------------------------------------------- starter kit (synthesized, royalty-free)

def _env(n, a=0.005, r=0.3):
    t = np.arange(n) / SR
    return np.minimum(1, t / a) * np.exp(-t / r)


def _norm(y, peak=0.9):
    m = np.max(np.abs(y)) or 1
    return (y / m * peak).astype(np.float32)


def _saw(f, t):
    return 2 * ((f * t) % 1) - 1


def _lp(y, k=0.1):
    out = np.empty_like(y); acc = 0.0
    for i, v in enumerate(y):
        acc += k * (v - acc); out[i] = acc
    return out


def _starter() -> dict[str, np.ndarray]:
    rng = np.random.default_rng(7)
    kit = {}
    # Air horn: three blasts of detuned saws with vibrato
    t = np.arange(int(SR * 0.42)) / SR
    vib = 1 + 0.01 * np.sin(2 * np.pi * 6 * t)
    blast = sum(_saw(f * vib, t) for f in (440, 444, 554, 660)) * np.minimum(1, t / 0.01) * np.minimum(1, (0.42 - t) / 0.03)
    gap = np.zeros(int(SR * 0.08))
    long_t = np.arange(int(SR * 0.9)) / SR
    vib2 = 1 + 0.01 * np.sin(2 * np.pi * 6 * long_t)
    long = sum(_saw(f * vib2, long_t) for f in (440, 444, 554, 660)) * np.minimum(1, long_t / 0.01) * np.minimum(1, (0.9 - long_t) / 0.1)
    kit["Air Horn"] = np.tanh(np.concatenate([blast, gap, blast, gap, long]) * 0.6)
    # Riser: noise + rising tone over 4 s
    n = SR * 4; t = np.arange(n) / SR
    sweep = np.sin(2 * np.pi * np.cumsum(200 + 1800 * (t / 4) ** 2) / SR)
    noise = rng.standard_normal(n); hp = noise - _lp(noise, 0.02 + 0.3 * 0)  # brightish noise
    kit["Riser"] = (0.5 * sweep + 0.4 * hp) * (t / 4) ** 2
    # Impact / boom
    n = int(SR * 2.5); t = np.arange(n) / SR
    f = 35 + 90 * np.exp(-t * 6)
    boom = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 1.6)
    hit = rng.standard_normal(n) * np.exp(-t * 18) * 0.6
    kit["Impact"] = np.tanh((boom + hit) * 1.5)
    # Sub drop
    n = SR * 2; t = np.arange(n) / SR
    kit["Sub Drop"] = np.sin(2 * np.pi * np.cumsum(70 * np.exp(-t * 0.9) + 25) / SR) * np.minimum(1, t / 0.01) * np.exp(-t * 0.8)
    # Laser zap
    n = int(SR * 0.35); t = np.arange(n) / SR
    kit["Laser"] = np.sign(np.sin(2 * np.pi * np.cumsum(2400 * np.exp(-t * 12) + 150) / SR)) * _env(n, 0.002, 0.12) * 0.6
    # Siren
    n = SR * 3; t = np.arange(n) / SR
    kit["Siren"] = np.sin(2 * np.pi * np.cumsum(850 + 350 * np.sin(2 * np.pi * 1.5 * t)) / SR) * np.minimum(1, t / 0.05) * np.minimum(1, (3 - t) / 0.2)
    # Snare build (2 bars at 120 BPM, accelerating)
    out = np.zeros(SR * 4)
    times = list(np.arange(0, 2, 0.25)) + list(np.arange(2, 3, 0.125)) + list(np.arange(3, 4, 0.0625))
    for i, s0 in enumerate(times):
        m = int(SR * 0.12); tt = np.arange(m) / SR
        hit = (rng.standard_normal(m) * 0.7 + 0.5 * np.sin(2 * np.pi * 190 * tt)) * np.exp(-tt * 30) * (0.3 + 0.7 * i / len(times))
        a = int(s0 * SR); out[a:a + m] += hit[: len(out) - a]
    kit["Snare Build"] = out
    # Clap
    m = int(SR * 0.3); tt = np.arange(m) / SR; clap = np.zeros(m)
    for d in (0, 0.011, 0.022, 0.034):
        a = int(d * SR); clap[a:] += rng.standard_normal(m - a) * np.exp(-tt[: m - a] * 40)
    kit["Clap"] = clap
    # Kick
    m = int(SR * 0.5); tt = np.arange(m) / SR
    kit["Kick"] = np.sin(2 * np.pi * np.cumsum(45 + 110 * np.exp(-tt * 35)) / SR) * np.exp(-tt * 6)
    # Scratch: noise bursts with wobbling pitch
    n = SR; t = np.arange(n) / SR
    wob = np.sin(2 * np.pi * 7 * t)
    scr = np.sin(2 * np.pi * np.cumsum(300 + 900 * np.abs(wob)) / SR) * 0.5 + rng.standard_normal(n) * 0.25
    kit["Scratch"] = scr * (np.abs(wob) > 0.2) * np.minimum(1, (1 - t) / 0.05)
    # Rewind: descending warble
    n = int(SR * 1.6); t = np.arange(n) / SR
    kit["Rewind"] = (np.sin(2 * np.pi * np.cumsum(1500 * np.exp(-t * 1.5) * (1 + 0.3 * np.sin(2 * np.pi * 12 * t))) / SR) * 0.6
                     + rng.standard_normal(n) * 0.15) * np.minimum(1, (1.6 - t) / 0.1)
    # Downlifter
    n = SR * 3; t = np.arange(n) / SR
    kit["Downlifter"] = (np.sin(2 * np.pi * np.cumsum(1600 * np.exp(-t * 1.2) + 60) / SR) * 0.4 + rng.standard_normal(n) * 0.3 * np.exp(-t * 1.5)) * np.exp(-t * 0.6)
    return kit


def ensure_starter_kit() -> None:
    with _lock:
        items = _read()
        if any(s.get("kit") for s in items):
            return
        made = []
        for i, (name, y) in enumerate(_starter().items()):
            sid = "kit" + uuid.uuid4().hex[:8]
            p = SAMPLES / f"{sid}.wav"
            y = _norm(np.asarray(y, dtype=np.float32))
            sf.write(str(p), np.stack([y, y], axis=1), SR, subtype="PCM_16")
            meta = _new_meta(name, p, kit=True, color=COLORS[i % len(COLORS)], mode="hold" if name in ("Siren", "Scratch") else "oneshot")
            made.append(meta)
        _write(items + made)
        s = S.load()
        if not any(s["pads"]):
            s["pads"] = ([m["id"] for m in made] + [None] * 16)[:16]
            S.save(s)


# ---------------------------------------------------------------- import helpers

def _trim_and_normalize(path: Path, trim: bool) -> None:
    y, sr = sf.read(str(path), always_2d=True)
    if trim and len(y):
        level = np.max(np.abs(y), axis=1)
        thresh = max(0.01, 0.03 * level.max())
        idx = np.where(level > thresh)[0]
        if len(idx):
            a = max(0, idx[0] - int(0.01 * sr)); b = min(len(y), idx[-1] + int(0.08 * sr))
            y = y[a:b]
    peak = np.max(np.abs(y)) if len(y) else 0
    if peak > 0:
        y = y / peak * 0.9
    # 5 ms fades to avoid clicks
    f = min(len(y) // 2, int(0.005 * sr))
    if f:
        ramp = np.linspace(0, 1, f)[:, None]
        y[:f] *= ramp; y[-f:] *= ramp[::-1]
    sf.write(str(path), y.astype(np.float32), sr, subtype="PCM_16")


def import_audio(src: Path, name: str, trim: bool = True, bpm: float | None = None, mode: str = "oneshot") -> dict:
    sid = uuid.uuid4().hex[:12]
    dst = SAMPLES / f"{sid}.wav"
    subprocess.run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(src), "-ac", "2", "-ar", str(SR), str(dst)], check=True)
    _trim_and_normalize(dst, trim)
    meta = _new_meta(name, dst, bpm=bpm, mode=mode)
    with _lock:
        items = _read(); items.append(meta); _write(items)
    return meta


# ---------------------------------------------------------------- API

@router.get("/api/samples")
def list_samples():
    return [_public(s) for s in _read()]


@router.post("/api/samples")
async def upload_sample(file: UploadFile = File(...), name: str = Form(""), trim: str = Form("1"),
                        bpm: str = Form(""), mode: str = Form("oneshot"), pad: str = Form("")):
    tmp = SAMPLES / f"up_{uuid.uuid4().hex[:8]}{Path(file.filename or 'x.wav').suffix or '.wav'}"
    tmp.write_bytes(await file.read())
    try:
        meta = import_audio(tmp, name or Path(file.filename or "Sound").stem, trim == "1",
                            float(bpm) if bpm else None, mode if mode in ("oneshot", "loop", "hold") else "oneshot")
    except subprocess.CalledProcessError:
        raise HTTPException(400, "Couldn't read that audio file")
    finally:
        tmp.unlink(missing_ok=True)
    if pad.isdigit() and 0 <= int(pad) < 16:
        s = S.load(); s["pads"][int(pad)] = meta["id"]; S.save(s)
    return _public(meta)


@router.patch("/api/samples/{sid}")
def edit_sample(sid: str, body: dict):
    with _lock:
        items = _read()
        for s in items:
            if s["id"] == sid:
                for k in ("name", "mode", "gain", "pitch", "fx", "reverse", "color", "bpm"):
                    if k in body:
                        s[k] = body[k]
                _write(items)
                return _public(s)
    raise HTTPException(404)


@router.delete("/api/samples/{sid}")
def delete_sample(sid: str):
    with _lock:
        items = [s for s in _read() if s["id"] != sid]
        _write(items)
    (SAMPLES / f"{sid}.wav").unlink(missing_ok=True)
    s = S.load()
    s["pads"] = [None if p == sid else p for p in s["pads"]]
    if s["tag"].get("sample") == sid:
        s["tag"]["sample"] = None
    S.save(s)
    return {"ok": True}


@router.get("/api/samples/{sid}/audio")
def sample_audio(sid: str):
    if not re.fullmatch(r"[A-Za-z0-9]+", sid):
        raise HTTPException(400)
    p = SAMPLES / f"{sid}.wav"
    if not p.exists():
        raise HTTPException(404)
    name = next((s["name"] for s in _read() if s["id"] == sid), sid)
    return FileResponse(p, filename=re.sub(r"[^\w\- ]", "", name) + ".wav")


def sample_path(sid: str | None) -> Path | None:
    if not sid or not re.fullmatch(r"[A-Za-z0-9]+", sid):
        return None
    p = SAMPLES / f"{sid}.wav"
    return p if p.exists() else None


# ---------------------------------------------------------------- saved remix projects

def _pid(pid: str) -> str:
    if not re.fullmatch(r"[a-z0-9\-]{1,64}", pid):
        raise HTTPException(400, "bad project id")
    return pid


@router.get("/api/projects")
def list_projects():
    out = []
    for p in sorted(PROJECTS.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            out.append({"id": p.stem, "name": d.get("name", p.stem) + (" (autosave)" if p.stem == "autosave" else ""),
                        "clips": len(d.get("clips", [])), "bpm": d.get("bpm")})
        except Exception:
            continue
    return out


@router.get("/api/projects/{pid}")
def get_project(pid: str):
    p = PROJECTS / f"{_pid(pid)}.json"
    if not p.exists():
        if pid == "autosave":
            return {}
        raise HTTPException(404)
    return json.loads(p.read_text(encoding="utf-8"))


@router.put("/api/projects/{pid}")
def put_project(pid: str, body: dict):
    p = PROJECTS / f"{_pid(pid)}.json"
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(body), encoding="utf-8")
    tmp.replace(p)
    return {"ok": True}


@router.delete("/api/projects/{pid}")
def delete_project(pid: str):
    (PROJECTS / f"{_pid(pid)}.json").unlink(missing_ok=True)
    return {"ok": True}
