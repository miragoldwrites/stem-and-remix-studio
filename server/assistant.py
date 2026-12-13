"""In-app chat assistant. Works with Ollama, LM Studio, OpenRouter, NVIDIA, OpenAI, any OpenAI-compatible server,
or Claude (Anthropic). It knows the app (knowledge.md + live library summary) and can take actions via tools."""
from __future__ import annotations

import json
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException

from . import settings as S
from . import tools

router = APIRouter()
KNOWLEDGE = (Path(__file__).parent / "knowledge.md").read_text(encoding="utf-8")
MAX_ROUNDS = 6


def _system(ctx: dict) -> str:
    lib = tools.list_tracks()
    lines = [f"- {t['title']} (id {t['id']}): {t['bpm']} BPM, {t['key']} / {t['camelot']}, {t['status']}" for t in lib[:60]]
    return (KNOWLEDGE
            + "\n\n## Right now\n"
            + f"Current tab: {ctx.get('tab', 'library')}. "
            + (f"Remix: {json.dumps(ctx.get('remix'))}. " if ctx.get("remix") else "")
            + (f"Decks: {json.dumps(ctx.get('decks'))}. " if ctx.get("decks") else "")
            + f"\nLibrary ({len(lib)} tracks):\n" + ("\n".join(lines) or "(empty)")
            + "\n\nWhen the user asks you to do something you have a tool for, use the tool, then confirm briefly. "
              "Use track ids from the library list. Keep answers short and step-by-step when explaining how to do something.")


def _cfg() -> tuple[str, str, str, str, bool]:
    s = S.load()["chat"]
    p = s.get("provider", "ollama")
    url = (s.get("urls", {}).get(p) or S.PROVIDERS.get(p, ("", "", False, ""))[1]).rstrip("/")
    model = s.get("models", {}).get(p) or S.PROVIDERS.get(p, ("", "", False, ""))[3]
    key = s.get("keys", {}).get(p, "")
    return p, url, model, key, bool(s.get("actions", True))


# ---------------------------------------------------------------- OpenAI-compatible

def _oa_tools(include_ui: bool):
    return [{"type": "function", "function": t} for t in tools.schemas(include_ui)]


def _chat_openai(url, model, key, system, messages, use_tools, provider):
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    if provider == "openrouter":
        headers.update({"HTTP-Referer": "http://localhost:8796", "X-Title": "Stem & Remix Studio"})
    msgs = [{"role": "system", "content": system}] + messages
    ui_actions, log = [], []
    tools_on = use_tools
    for _ in range(MAX_ROUNDS):
        body = {"model": model, "messages": msgs, "temperature": 0.4}
        if tools_on:
            body["tools"] = _oa_tools(True)
        r = httpx.post(f"{url}/chat/completions", headers=headers, json=body, timeout=300)
        if r.status_code >= 400 and tools_on and ("tool" in r.text.lower() or r.status_code in (400, 422)):
            tools_on = False  # this model doesn't do tools — answer in plain chat
            log.append("(this model can't take actions; answering only)")
            continue
        if r.status_code >= 400:
            raise RuntimeError(f"{provider} said {r.status_code}: {r.text[:300]}")
        msg = (r.json().get("choices") or [{}])[0].get("message") or {}
        calls = msg.get("tool_calls") or []
        if not calls:
            return (msg.get("content") or "").strip(), ui_actions, log
        msgs.append({"role": "assistant", "content": msg.get("content") or "", "tool_calls": calls})
        for c in calls:
            fn = c.get("function", {})
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            result, ui = tools.run(fn.get("name", ""), args)
            if ui:
                ui_actions.append(ui)
            log.append(f"{fn.get('name')}({', '.join(f'{k}={v}' for k, v in args.items())})")
            msgs.append({"role": "tool", "tool_call_id": c.get("id", ""), "content": result})
    return "I took several steps — check the app.", ui_actions, log


# ---------------------------------------------------------------- Anthropic

def _chat_anthropic(url, model, key, system, messages, use_tools):
    if not key:
        raise RuntimeError("Add your Anthropic API key in Settings → Assistant.")
    headers = {"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"}
    msgs = [{"role": m["role"], "content": m["content"]} for m in messages if m["role"] in ("user", "assistant")]
    tl = [{"name": t["name"], "description": t["description"], "input_schema": t["parameters"]} for t in tools.schemas(True)]
    ui_actions, log = [], []
    for _ in range(MAX_ROUNDS):
        body = {"model": model, "max_tokens": 1500, "system": system, "messages": msgs}
        if use_tools:
            body["tools"] = tl
        r = httpx.post(f"{url}/v1/messages", headers=headers, json=body, timeout=300)
        if r.status_code >= 400:
            raise RuntimeError(f"Anthropic said {r.status_code}: {r.text[:300]}")
        d = r.json()
        blocks = d.get("content") or []
        uses = [b for b in blocks if b.get("type") == "tool_use"]
        if not uses:
            return "".join(b.get("text", "") for b in blocks if b.get("type") == "text").strip(), ui_actions, log
        msgs.append({"role": "assistant", "content": blocks})
        results = []
        for u in uses:
            result, ui = tools.run(u["name"], u.get("input") or {})
            if ui:
                ui_actions.append(ui)
            log.append(f"{u['name']}({', '.join(f'{k}={v}' for k, v in (u.get('input') or {}).items())})")
            results.append({"type": "tool_result", "tool_use_id": u["id"], "content": result})
        msgs.append({"role": "user", "content": results})
    return "I took several steps — check the app.", ui_actions, log


@router.post("/api/chat")
def chat(body: dict):
    messages = [m for m in body.get("messages", []) if m.get("role") in ("user", "assistant") and isinstance(m.get("content"), str)][-30:]
    if not messages:
        raise HTTPException(400, "empty conversation")
    provider, url, model, key, actions = _cfg()
    if not url:
        raise HTTPException(400, "Set the server address for the Custom provider in Settings → Assistant.")
    if S.PROVIDERS.get(provider, ("", "", False))[2] and not key:
        raise HTTPException(400, f"Add your {S.PROVIDERS[provider][0].split(' (')[0]} key in Settings → Assistant.")
    if not model:
        raise HTTPException(400, "Pick a model name in Settings → Assistant.")
    system = _system(body.get("context") or {})
    try:
        if provider == "anthropic":
            reply, ui, log = _chat_anthropic(url, model, key, system, messages, actions)
        else:
            reply, ui, log = _chat_openai(url, model, key, system, messages, actions, provider)
    except httpx.ConnectError:
        hint = {"ollama": "Is Ollama running? Install it free from ollama.com, then in Terminal: ollama pull " + model,
                "lmstudio": "Is LM Studio running with its local server started (Developer tab → Start Server) and a model loaded?"}
        raise HTTPException(502, f"Can't reach {provider} at {url}. " + hint.get(provider, ""))
    except httpx.TimeoutException:
        raise HTTPException(504, "The AI took too long to answer. Try a smaller/faster model.")
    except RuntimeError as e:
        raise HTTPException(502, str(e))
    return {"reply": reply or "(no answer)", "ui_actions": ui, "steps": log, "model": f"{provider} · {model}"}


@router.get("/api/chat/models")
def models():
    """List models the current provider offers (works for Ollama, LM Studio, OpenRouter, OpenAI, NVIDIA)."""
    provider, url, _, key, _ = _cfg()
    if provider == "anthropic":
        return {"models": ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"]}
    try:
        r = httpx.get(f"{url}/models", headers={"Authorization": f"Bearer {key}"} if key else {}, timeout=15)
        r.raise_for_status()
        ids = [m.get("id") for m in r.json().get("data", []) if m.get("id")]
        if provider == "openrouter":
            ids = sorted(ids, key=lambda i: (not i.endswith(":free"), i))
        return {"models": ids[:300]}
    except Exception as e:  # noqa: BLE001
        return {"models": [], "error": str(e)}
