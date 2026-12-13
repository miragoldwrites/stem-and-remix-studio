"""Settings stored in data/settings.json. API keys never leave this machine except to the service they belong to."""
from __future__ import annotations

import copy
import json
import threading
from pathlib import Path

from fastapi import APIRouter

from .paths import DATA

FILE = DATA / "settings.json"
_lock = threading.Lock()

PROVIDERS = {
    # name: (label, default base url, needs key, default model)
    "ollama": ("Ollama (free, on this computer)", "http://localhost:11434/v1", False, "hermes3"),
    "lmstudio": ("LM Studio (free, on this computer)", "http://localhost:1234/v1", False, ""),
    "openrouter": ("OpenRouter (free models available)", "https://openrouter.ai/api/v1", True, "meta-llama/llama-3.3-70b-instruct:free"),
    "nvidia": ("NVIDIA build (free developer tier)", "https://integrate.api.nvidia.com/v1", True, "meta/llama-3.3-70b-instruct"),
    "anthropic": ("Claude (Anthropic API key)", "https://api.anthropic.com", True, "claude-sonnet-5-5"),
    "openai": ("OpenAI (API key)", "https://api.openai.com/v1", True, "gpt-4o-mini"),
    "custom": ("Custom (any OpenAI-compatible server)", "", False, ""),
}

DEFAULTS = {
    "artist": "",
    "level_match": True,
    "clean_words": "",
    "midi": {"mapping": None, "mode": "stereo", "jog": 1.0, "output": ""},
    "pads": [None] * 16,
    "tag": {"sample": None, "vol": 1.0, "on": False},
    "chat": {
        "provider": "ollama",
        "models": {k: v[3] for k, v in PROVIDERS.items()},
        "urls": {k: v[1] for k, v in PROVIDERS.items()},
        "keys": {},
        "actions": True,
    },
    "cover_ai": {"engine": "a1111", "a1111_url": "http://127.0.0.1:7860", "nvidia_key": ""},
}

router = APIRouter()


def _merge(base: dict, extra: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (extra or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load() -> dict:
    with _lock:
        try:
            raw = json.loads(FILE.read_text(encoding="utf-8")) if FILE.exists() else {}
        except Exception:
            raw = {}
    s = _merge(DEFAULTS, raw)
    if len(s["pads"]) < 16:
        s["pads"] += [None] * (16 - len(s["pads"]))
    return s


def save(s: dict) -> None:
    with _lock:
        tmp = FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(s, indent=2), encoding="utf-8")
        tmp.replace(FILE)


def _mask(key: str) -> str:
    return ("••••" + key[-4:]) if key else ""


def public(s: dict) -> dict:
    """Settings safe to send to the browser: keys are masked."""
    p = copy.deepcopy(s)
    p["chat"]["keys"] = {k: _mask(v) for k, v in s["chat"].get("keys", {}).items() if v}
    p["cover_ai"]["nvidia_key"] = _mask(s["cover_ai"].get("nvidia_key", ""))
    p["providers"] = {k: {"label": v[0], "url": v[1], "needs_key": v[2], "model": v[3]} for k, v in PROVIDERS.items()}
    return p


@router.get("/api/settings")
def get_settings():
    return public(load())


@router.put("/api/settings")
def put_settings(body: dict):
    s = load()
    body = copy.deepcopy(body)
    body.pop("providers", None)
    # masked keys coming back from the browser mean "unchanged"
    keys = (body.get("chat") or {}).get("keys")
    if isinstance(keys, dict):
        for k, v in list(keys.items()):
            if isinstance(v, str) and v.startswith("••••"):
                keys[k] = s["chat"]["keys"].get(k, "")
    ca = body.get("cover_ai") or {}
    if isinstance(ca.get("nvidia_key"), str) and ca["nvidia_key"].startswith("••••"):
        ca["nvidia_key"] = s["cover_ai"].get("nvidia_key", "")
    s = _merge(s, body)
    if "pads" in body:
        s["pads"] = (list(body["pads"]) + [None] * 16)[:16]
    save(s)
    return public(s)
