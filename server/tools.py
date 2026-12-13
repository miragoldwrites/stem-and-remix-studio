"""Actions the AI assistant (in-app chat) and the MCP connector can take. UI tools only work in the in-app chat:
they are sent back to the browser to perform."""
from __future__ import annotations

import json
from pathlib import Path

from . import deliver, samples
from .paths import TRACKS

NOTE = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]


def _tracks() -> list[dict]:
    out = []
    for p in TRACKS.glob("*/meta.json"):
        try:
            out.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            pass
    return sorted(out, key=lambda m: m.get("created", 0), reverse=True)


def _short(t: dict) -> dict:
    a = t.get("analysis") or {}
    return {"id": t["id"], "title": t["title"], "status": t["status"], "bpm": a.get("bpm"), "key": a.get("key"),
            "camelot": a.get("camelot"), "seconds": a.get("duration"), "stems": list((t.get("stems") or {}).keys())}


def _find(track: str) -> dict:
    ts = _tracks()
    for t in ts:
        if t["id"] == track:
            return t
    low = track.lower()
    for t in ts:
        if low in t["title"].lower():
            return t
    raise ValueError(f"No track matching '{track}'. Use list_tracks to see what's in the library.")


def _camelot_ok(a: str, b: str) -> str:
    if not a or not b or "?" in (a, b):
        return "unknown"
    na, nb, la, lb = int(a[:-1]), int(b[:-1]), a[-1], b[-1]
    if a == b:
        return "perfect"
    if (la == lb and (abs(na - nb) in (1, 11))) or na == nb:
        return "harmonic"
    return "clash"


# ---------------------------------------------------------------- server tools

def list_tracks(query: str = "") -> list[dict]:
    return [_short(t) for t in _tracks() if not query or query.lower() in t["title"].lower()]


def get_track(track: str) -> dict:
    t = _find(track)
    a = t.get("analysis") or {}
    chords = [c["chord"] for c in a.get("chords", [])[:24]]
    return {**_short(t), "first_beat": a.get("first_beat"), "chords_start": chords,
            "midi_files": list((t.get("midi") or {}).keys()), "error": t.get("error"),
            "folder": str((TRACKS / t["id"]).resolve())}


def find_compatible(track: str, max_bpm_change_percent: float = 8.0) -> list[dict]:
    base = _find(track)
    ba = base.get("analysis") or {}
    out = []
    for t in _tracks():
        a = t.get("analysis") or {}
        if t["id"] == base["id"] or not a.get("bpm") or not ba.get("bpm"):
            continue
        ratio = min((ba["bpm"] / (a["bpm"] * f) for f in (0.5, 1, 2)), key=lambda r: abs(r - 1))
        change = (ratio - 1) * 100
        if abs(change) <= max_bpm_change_percent:
            out.append({**_short(t), "tempo_change_percent": round(change, 1), "key_match": _camelot_ok(ba.get("camelot"), a.get("camelot"))})
    rank = {"perfect": 0, "harmonic": 1, "unknown": 2, "clash": 3}
    return sorted(out, key=lambda x: (rank[x["key_match"]], abs(x["tempo_change_percent"])))


def import_song(path: str, six_stems: bool = False) -> dict:
    from .app import add_track_from_path
    p = Path(path).expanduser()
    if not p.exists():
        raise ValueError(f"File not found: {p}")
    return _short(add_track_from_path(p, "6" if six_stems else "4"))


def list_samples() -> list[dict]:
    return [{"id": s["id"], "name": s["name"], "seconds": s["duration"], "mode": s["mode"]} for s in samples.list_samples()]


def list_deliveries() -> list[dict]:
    return [{"id": j["id"], "title": j.get("title"), "client": j.get("client"), "status": j["status"], "files": j.get("files", []),
             "folder": str((deliver.DELIVERIES / j["id"]).resolve())} for j in deliver.list_deliveries()[:20]]


def create_delivery(track: str, title: str, client: str = "", event: str = "", mixed_by: str = "", date: str = "",
                    loudness: str = "-14", video_shape: str = "square", video_seconds: float = 0,
                    start_seconds: float = 0, end_seconds: float = 0, fade_out_seconds: float = 3) -> dict:
    t = _find(track)
    opts = {
        "title": title, "client": client, "event": event, "artist": mixed_by, "date": date, "loud": loudness,
        "start": start_seconds, "end": end_seconds, "fadeOut": fade_out_seconds,
        "video": {"shape": video_shape, "motion": "zoom", "viz": "wave", "color": "#ffffff",
                  "range": "clip" if video_seconds else "all", "from": 0, "len": video_seconds or 30, "fade": True},
    }
    j = deliver.create_from_track(t["id"], opts)
    return {"delivery_id": j["id"], "status": "queued", "note": "Check progress with list_deliveries. Files appear on the Deliver tab."}


def app_status() -> dict:
    from .app import health
    return health()


SERVER_TOOLS = {
    "list_tracks": (list_tracks, "List songs in the library with BPM, key, Camelot code and stems. Optional text filter.",
                    {"query": {"type": "string", "description": "Part of a title to filter by"}}, []),
    "get_track": (get_track, "Details for one track (by id or part of its title): BPM, key, first chords, stems, MIDI.",
                  {"track": {"type": "string"}}, ["track"]),
    "find_compatible": (find_compatible, "Find library tracks that mix well with a track: tempo within range and harmonic key.",
                        {"track": {"type": "string"}, "max_bpm_change_percent": {"type": "number"}}, ["track"]),
    "import_song": (import_song, "Import an audio file from a path on this computer and split it into stems.",
                    {"path": {"type": "string"}, "six_stems": {"type": "boolean"}}, ["path"]),
    "list_samples": (list_samples, "List sampler sounds (starter kit, recordings, uploads).", {}, []),
    "list_deliveries": (list_deliveries, "List recent client deliveries and their files.", {}, []),
    "create_delivery": (create_delivery, "Make a client package from a library track: tagged MP3/M4A with cover, cover image, MP4 video, zip.",
                        {"track": {"type": "string"}, "title": {"type": "string"}, "client": {"type": "string"},
                         "event": {"type": "string"}, "mixed_by": {"type": "string"}, "date": {"type": "string"},
                         "loudness": {"type": "string", "enum": ["-14", "-9", "-16", "off"]},
                         "video_shape": {"type": "string", "enum": ["square", "vertical", "wide"]},
                         "video_seconds": {"type": "number", "description": "0 = whole song"},
                         "start_seconds": {"type": "number"}, "end_seconds": {"type": "number"},
                         "fade_out_seconds": {"type": "number"}}, ["track", "title"]),
    "app_status": (app_status, "Check Stem & Remix Studio's status: GPU/CPU, ffmpeg, Rubber Band, MIDI engine, queue.", {}, []),
}

# Tools the browser performs (in-app chat only)
UI_TOOLS = {
    "open_tab": ("Switch the app to a tab.", {"tab": {"type": "string", "enum": ["library", "stems", "remix", "sampler", "dj", "deliver"]}}, ["tab"]),
    "open_in_stems": ("Open a track in the Stems tab.", {"track_id": {"type": "string"}}, ["track_id"]),
    "load_deck": ("Load a track onto DJ deck A or B.", {"deck": {"type": "string", "enum": ["A", "B"]}, "track_id": {"type": "string"}}, ["deck", "track_id"]),
    "mashup": ("In Remix, put the vocals of one track over the instrumental of another (auto key/tempo matched).",
               {"vocals_track_id": {"type": "string"}, "beat_track_id": {"type": "string"}}, ["vocals_track_id", "beat_track_id"]),
    "add_to_remix": ("Add a track's stems (or one stem) to the Remix arranger.",
                     {"track_id": {"type": "string"}, "stem": {"type": "string", "description": "vocals, drums, bass, other, guitar, piano, mix — omit for all"}}, ["track_id"]),
    "set_remix": ("Set the Remix project tempo and/or key (e.g. 'Am', 'F#').", {"bpm": {"type": "number"}, "key": {"type": "string"}}, []),
    "prepare_delivery": ("Open the Deliver tab with a track loaded and details filled in, so the user can pick a cover and export.",
                         {"track_id": {"type": "string"}, "title": {"type": "string"}, "client": {"type": "string"}, "event": {"type": "string"}}, ["track_id"]),
}


def schemas(include_ui: bool) -> list[dict]:
    """Neutral tool list: [{name, description, parameters(JSON schema)}]."""
    out = []
    for name, (_, desc, props, req) in SERVER_TOOLS.items():
        out.append({"name": name, "description": desc, "parameters": {"type": "object", "properties": props, "required": req}})
    if include_ui:
        for name, (desc, props, req) in UI_TOOLS.items():
            out.append({"name": name, "description": desc + " (performed in the app window)",
                        "parameters": {"type": "object", "properties": props, "required": req}})
    return out


def run(name: str, args: dict) -> tuple[str, dict | None]:
    """Run a tool. Returns (result text for the model, ui action or None)."""
    if name in UI_TOOLS:
        return json.dumps({"ok": True, "done_in_app": name}), {"action": name, **args}
    if name not in SERVER_TOOLS:
        return json.dumps({"error": f"unknown tool {name}"}), None
    fn = SERVER_TOOLS[name][0]
    try:
        res = fn(**{k: v for k, v in (args or {}).items() if v is not None})
        return json.dumps(res, default=str)[:12000], None
    except Exception as e:  # noqa: BLE001
        return json.dumps({"error": str(e)}), None
