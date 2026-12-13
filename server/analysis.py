"""Music analysis: tempo, beat grid, key (with Camelot), chords, and MIDI extraction."""
from __future__ import annotations

import math
from pathlib import Path

import librosa
import numpy as np
import pretty_midi
import soundfile as sf

NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]

# Krumhansl-Schmuckler key profiles
MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])

# Camelot wheel: pitch class -> code
CAMELOT_MAJOR = {0: "8B", 7: "9B", 2: "10B", 9: "11B", 4: "12B", 11: "1B", 6: "2B", 1: "3B", 8: "4B", 3: "5B", 10: "6B", 5: "7B"}
CAMELOT_MINOR = {9: "8A", 4: "9A", 11: "10A", 6: "11A", 1: "12A", 8: "1A", 3: "2A", 10: "3A", 5: "4A", 0: "5A", 7: "6A", 2: "7A"}

ANALYSIS_SR = 22050


def load_mono(path: Path, sr: int = ANALYSIS_SR) -> np.ndarray:
    y, _ = librosa.load(str(path), sr=sr, mono=True)
    return y


def mix_files(paths: list[Path], sr: int = ANALYSIS_SR) -> np.ndarray:
    mix = None
    for p in paths:
        y = load_mono(p, sr)
        if mix is None:
            mix = y
        else:
            n = min(len(mix), len(y))
            mix = mix[:n] + y[:n]
    return mix if mix is not None else np.zeros(1)


def detect_tempo_and_beats(y: np.ndarray, sr: int = ANALYSIS_SR) -> dict:
    onset_env = librosa.onset.onset_strength(y=y, sr=sr)
    tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr)
    tempo = float(np.atleast_1d(tempo)[0])
    beats = librosa.frames_to_time(beat_frames, sr=sr)
    if len(beats) > 8:
        # Refine tempo from the median beat interval (more stable than the global estimate)
        # Linear fit through the beat times is robust to a few jittery beats
        slope = float(np.polyfit(np.arange(len(beats)), beats, 1)[0])
        if slope > 0:
            tempo = 60.0 / slope
    # Fold into a DJ-friendly range
    while tempo and tempo < 75:
        tempo *= 2
    while tempo > 175:
        tempo /= 2
    first_beat = float(beats[0]) if len(beats) else 0.0
    # Pull the first beat back to the earliest grid position >= 0
    beat_len = 60.0 / tempo if tempo else 0.5
    first_beat = first_beat - math.floor(first_beat / beat_len) * beat_len
    return {
        "bpm": round(tempo, 2),
        "first_beat": round(first_beat, 4),
        "beats": [round(float(b), 3) for b in beats],
    }


def detect_key(y: np.ndarray, sr: int = ANALYSIS_SR) -> dict:
    y_h = librosa.effects.harmonic(y)
    chroma = librosa.feature.chroma_cqt(y=y_h, sr=sr)
    profile = chroma.sum(axis=1)
    if profile.sum() == 0:
        return {"key": "?", "tonic": 0, "mode": "major", "camelot": "?", "confidence": 0.0}
    scores = []
    for tonic in range(12):
        rolled = np.roll(profile, -tonic)
        scores.append(("major", tonic, float(np.corrcoef(rolled, MAJOR_PROFILE)[0, 1])))
        scores.append(("minor", tonic, float(np.corrcoef(rolled, MINOR_PROFILE)[0, 1])))
    scores.sort(key=lambda s: s[2], reverse=True)
    mode, tonic, score = scores[0]
    runner_up = scores[1][2]
    name = NOTE_NAMES[tonic] + ("m" if mode == "minor" else "")
    camelot = (CAMELOT_MINOR if mode == "minor" else CAMELOT_MAJOR)[tonic]
    return {
        "key": name,
        "tonic": tonic,
        "mode": mode,
        "camelot": camelot,
        "confidence": round(max(0.0, score - runner_up) * 10, 2),
    }


def _chord_templates():
    names, temps = [], []
    for root in range(12):
        for quality, intervals in (("", (0, 4, 7)), ("m", (0, 3, 7))):
            t = np.zeros(12)
            for i in intervals:
                t[(root + i) % 12] = 1.0
            names.append(NOTE_NAMES[root] + quality)
            temps.append(t / np.linalg.norm(t))
    return names, np.array(temps)


def detect_chords(y: np.ndarray, beats: list[float], sr: int = ANALYSIS_SR) -> list[dict]:
    if len(beats) < 2:
        return []
    y_h = librosa.effects.harmonic(y)
    chroma = librosa.feature.chroma_cqt(y=y_h, sr=sr)
    beat_frames = librosa.time_to_frames(beats, sr=sr)
    # One chord estimate per 2 beats keeps things readable
    sync = librosa.util.sync(chroma, beat_frames[::2], aggregate=np.median)
    times = list(beats[::2]) + [beats[-1] + (beats[-1] - beats[-2])]
    names, temps = _chord_templates()
    energy = sync.sum(axis=0)
    thresh = np.percentile(energy, 10) if len(energy) else 0
    out: list[dict] = []
    for i in range(sync.shape[1]):
        col = sync[:, i]
        if i >= len(times) - 1:
            break
        if energy[i] <= thresh * 0.5 or np.linalg.norm(col) == 0:
            label = "N"
        else:
            sims = temps @ (col / np.linalg.norm(col))
            label = names[int(np.argmax(sims))]
        start, end = float(times[i]), float(times[i + 1])
        if out and out[-1]["chord"] == label:
            out[-1]["end"] = round(end, 3)
        else:
            out.append({"chord": label, "start": round(start, 3), "end": round(end, 3)})
    return out


def analyze(mix_path: Path, harmonic_paths: list[Path] | None = None) -> dict:
    """Full analysis. Tempo comes from the full mix; key/chords from non-drum stems when available."""
    y_full = load_mono(mix_path)
    duration = len(y_full) / ANALYSIS_SR
    tempo = detect_tempo_and_beats(y_full)
    y_harm = mix_files(harmonic_paths) if harmonic_paths else y_full
    key = detect_key(y_harm)
    chords = detect_chords(y_harm, tempo["beats"])
    return {"duration": round(duration, 3), **tempo, **key, "chords": chords}


# ---------------------------------------------------------------- MIDI

GM_PROGRAMS = {"vocals": 54, "bass": 33, "piano": 0, "guitar": 25, "other": 81}
PITCH_RANGES = {  # Hz limits help basic-pitch stay on the right instrument
    "vocals": (80, 1100),
    "bass": (30, 400),
    "guitar": (80, 1400),
    "piano": (27, 4200),
    "other": (50, 4000),
}

try:
    from basic_pitch import ICASSP_2022_MODEL_PATH
    from basic_pitch.inference import Model as _BPModel, predict as _bp_predict

    _BP_MODEL = None
    HAVE_BASIC_PITCH = True
except Exception:  # pragma: no cover - optional dependency
    HAVE_BASIC_PITCH = False


def _bp_model():
    global _BP_MODEL
    if _BP_MODEL is None:
        _BP_MODEL = _BPModel(ICASSP_2022_MODEL_PATH)
    return _BP_MODEL


def _melodic_midi(audio_path: Path, stem: str, bpm: float) -> pretty_midi.PrettyMIDI:
    lo, hi = PITCH_RANGES.get(stem, (30, 4000))
    program = GM_PROGRAMS.get(stem, 0)
    if HAVE_BASIC_PITCH:
        _, pm, _ = _bp_predict(
            str(audio_path),
            _bp_model(),
            minimum_frequency=lo,
            maximum_frequency=hi,
            minimum_note_length=80 if stem != "bass" else 100,
            multiple_pitch_bends=False,
            midi_tempo=bpm,
        )
        for inst in pm.instruments:
            inst.program = program
            inst.name = stem
        return pm
    # Fallback: monophonic pitch tracking with pYIN
    y, sr = librosa.load(str(audio_path), sr=ANALYSIS_SR, mono=True)
    f0, voiced, _ = librosa.pyin(y, fmin=lo, fmax=min(hi, 2000), sr=sr)
    times = librosa.times_like(f0, sr=sr)
    pm = pretty_midi.PrettyMIDI(initial_tempo=bpm)
    inst = pretty_midi.Instrument(program=program, name=stem)
    cur, start = None, 0.0
    for t, f, v in zip(times, f0, voiced):
        note = int(round(librosa.hz_to_midi(f))) if v and not np.isnan(f) else None
        if note != cur:
            if cur is not None and t - start > 0.08:
                inst.notes.append(pretty_midi.Note(90, cur, start, t))
            cur, start = note, t
    pm.instruments.append(inst)
    return pm


def _drum_midi(audio_path: Path, bpm: float) -> pretty_midi.PrettyMIDI:
    """Detect drum hits, then label each as kick / snare / hi-hat from its spectral balance."""
    y, sr = librosa.load(str(audio_path), sr=ANALYSIS_SR, mono=True)
    hop = 256
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=hop)) ** 2
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    low = S[(freqs >= 20) & (freqs < 150)].sum(axis=0)
    mid = S[(freqs >= 150) & (freqs < 4000)].sum(axis=0)
    high = S[(freqs >= 5000)].sum(axis=0)
    onsets = librosa.onset.onset_detect(y=y, sr=sr, hop_length=hop, backtrack=False, delta=0.07, wait=3)
    pm = pretty_midi.PrettyMIDI(initial_tempo=bpm)
    drums = pretty_midi.Instrument(program=0, is_drum=True, name="drums")
    if len(onsets):
        win = 6  # ~70 ms analysis window after each hit
        feats = np.array([[b[f:f + win].sum() for b in (low, mid, high)] for f in onsets])
        # Normalize each band by its typical hit level so quiet bands still register
        ref = np.percentile(feats, 90, axis=0) + 1e-12
        rel = feats / ref
        total = feats.sum(axis=1) + 1e-12
        frac = feats / total[:, None]
        loud = rel.max(axis=1)
        for i, fr in enumerate(onsets):
            t = float(librosa.frames_to_time(fr, sr=sr, hop_length=hop))
            hits = []
            if frac[i, 0] > 0.45 and rel[i, 0] > 0.3:
                hits.append(36)
            if frac[i, 1] > 0.25 and rel[i, 1] > 0.35 and rel[i, 1] >= rel[i, 2] * 0.6:
                hits.append(38)
            if not hits or (frac[i, 2] > 0.5 and 38 not in hits):
                if rel[i, 2] > 0.02:
                    hits.append(42)
            vel = int(np.clip(45 + 82 * min(1.0, loud[i]), 30, 127))
            for n in hits:
                drums.notes.append(pretty_midi.Note(vel, n, t, t + 0.1))
    pm.instruments.append(drums)
    return pm


def extract_midi(stem_paths: dict[str, Path], out_dir: Path, bpm: float, log=print) -> dict[str, str]:
    """Write one .mid per stem plus a combined all-parts file. Returns {stem: filename}."""
    out_dir.mkdir(parents=True, exist_ok=True)
    combined = pretty_midi.PrettyMIDI(initial_tempo=bpm)
    result: dict[str, str] = {}
    for stem, path in stem_paths.items():
        if stem == "mix":
            continue
        log(f"MIDI: {stem}")
        try:
            pm = _drum_midi(path, bpm) if stem == "drums" else _melodic_midi(path, stem, bpm)
        except Exception as e:  # keep going if one stem fails
            log(f"MIDI failed for {stem}: {e}")
            continue
        if not any(i.notes for i in pm.instruments):
            continue
        name = f"{stem}.mid"
        pm.write(str(out_dir / name))
        result[stem] = name
        combined.instruments.extend(pm.instruments)
    if combined.instruments:
        combined.write(str(out_dir / "all_parts.mid"))
        result["all"] = "all_parts.mid"
    return result


# ---------------------------------------------------------------- stretch / pitch

def stretch_file(src: Path, dst: Path, rate: float, semitones: float) -> None:
    """Time-stretch (rate >1 = faster) and pitch-shift a stereo file. Uses Rubber Band if installed."""
    import shutil
    import subprocess

    rb = shutil.which("rubberband")
    if rb:
        cmd = [rb, "-q", "-3", "-t", f"{1.0 / rate:.6f}", "-p", f"{semitones:.4f}", str(src), str(dst)]
        try:
            subprocess.run(cmd, check=True, capture_output=True)
            return
        except subprocess.CalledProcessError:
            cmd.remove("-3")  # older Rubber Band without the R3 engine
            subprocess.run(cmd, check=True, capture_output=True)
            return
    y, sr = sf.read(str(src), always_2d=True)
    chans = []
    for c in range(y.shape[1]):
        ch = y[:, c].astype(np.float32)
        if abs(rate - 1.0) > 1e-4:
            ch = librosa.effects.time_stretch(ch, rate=rate)
        if abs(semitones) > 1e-4:
            ch = librosa.effects.pitch_shift(ch, sr=sr, n_steps=semitones)
        chans.append(ch)
    n = min(len(c) for c in chans)
    out = np.stack([c[:n] for c in chans], axis=1)
    peak = np.max(np.abs(out)) if out.size else 0
    if peak > 1.0:
        out = out / peak
    sf.write(str(dst), out, sr, subtype="PCM_16")


# ---------------------------------------------------------------- loudness (for level-matching tracks)

TARGET_LUFS = -14.0


def measure_lufs(path: Path) -> float | None:
    """Integrated loudness (EBU R128) via ffmpeg. Returns LUFS or None."""
    import json as _json
    import re as _re
    import subprocess

    r = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-i", str(path), "-af",
                        "loudnorm=I=-14:TP=-1:LRA=11:print_format=json", "-f", "null", "-"],
                       capture_output=True, text=True)
    m = _re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", r.stderr, _re.S)
    if not m:
        return None
    try:
        v = float(_json.loads(m.group(0))["input_i"])
    except (ValueError, KeyError):
        return None
    return v if v > -70 else None


def level_info(path: Path) -> dict:
    lufs = measure_lufs(path)
    if lufs is None:
        return {"lufs": None, "gain_db": 0.0}
    return {"lufs": round(lufs, 1), "gain_db": round(max(-12.0, min(12.0, TARGET_LUFS - lufs)), 1)}
