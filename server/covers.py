"""Cover art: free AI generation (Draw Things / Automatic1111-style local apps, or NVIDIA's free FLUX tier),
plus a simple server-side template used when the assistant makes a delivery without the browser."""
from __future__ import annotations

import base64
import io
import random

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response

from . import settings as S

router = APIRouter()
NVIDIA_URL = "https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-schnell"
STYLE = ", album cover art, square composition, high quality, no text, no letters, no watermark"


def generate(prompt: str, engine: str | None = None) -> bytes:
    cfg = S.load()["cover_ai"]
    engine = engine or cfg.get("engine", "a1111")
    seed = random.randint(1, 2**31 - 1)
    full = prompt.strip() + STYLE
    if engine == "nvidia":
        key = cfg.get("nvidia_key", "")
        if not key:
            raise RuntimeError("Add your free NVIDIA key in Settings → Cover art (get one at build.nvidia.com).")
        r = httpx.post(NVIDIA_URL, headers={"Authorization": f"Bearer {key}", "Accept": "application/json"},
                       json={"prompt": full[:1000], "width": 1024, "height": 1024, "seed": seed, "steps": 4}, timeout=180)
        if r.status_code >= 400:
            raise RuntimeError(f"NVIDIA said {r.status_code}: {r.text[:200]}")
        d = r.json()
        arts = d.get("artifacts") or []
        if arts and arts[0].get("base64"):
            return base64.b64decode(arts[0]["base64"])
        items = d.get("data") or []
        if items and items[0].get("b64_json"):
            return base64.b64decode(items[0]["b64_json"])
        raise RuntimeError("NVIDIA returned no picture.")
    url = (cfg.get("a1111_url") or "http://127.0.0.1:7860").rstrip("/")
    try:
        r = httpx.post(f"{url}/sdapi/v1/txt2img", json={
            "prompt": full, "negative_prompt": "text, letters, words, watermark, logo, signature, blurry",
            "width": 1024, "height": 1024, "seed": seed, "batch_size": 1, "batch_count": 1,
        }, timeout=600)
    except httpx.ConnectError:
        raise RuntimeError(f"Can't reach the image app at {url}. On a Mac: open Draw Things → Settings → API Server "
                           "→ turn it on (HTTP, port 7860). On Windows: start Stable Diffusion WebUI (Forge or "
                           "Automatic1111) with the --api option.")
    if r.status_code >= 400:
        raise RuntimeError(f"The image app said {r.status_code}: {r.text[:200]}")
    images = (r.json() or {}).get("images") or []
    if not images:
        raise RuntimeError("The image app returned no picture — check that a model is selected in it.")
    return base64.b64decode(images[0].split(",", 1)[-1])


@router.post("/api/cover/ai")
def ai_cover(body: dict):
    prompt = (body.get("prompt") or "").strip()
    if not prompt:
        raise HTTPException(400, "Describe the picture you want")
    try:
        data = generate(prompt, body.get("engine"))
    except RuntimeError as e:
        raise HTTPException(502, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, f"Image service error: {e}")
    return Response(data, media_type="image/png")


def simple_cover(title: str, sub: str = "", size: int = 1400, color: str = "#1d1630") -> bytes:
    """Plain gradient cover with centered text (used by the assistant / MCP)."""
    from PIL import Image, ImageDraw, ImageFont

    img = Image.new("RGB", (size, size), color)
    top = tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))
    d = ImageDraw.Draw(img)
    for y in range(size):
        k = y / size
        d.line([(0, y), (size, y)], fill=tuple(int(c * (1 - 0.6 * k) + 10 * k) for c in top))
    d.rectangle([40, 40, size - 40, size - 40], outline=(212, 175, 55), width=4)

    def font(px):
        try:
            return ImageFont.load_default(size=px)
        except TypeError:  # very old Pillow
            return ImageFont.load_default()

    for text, px, y in ((title, 96, size * 0.44), (sub, 54, size * 0.58)):
        if not text:
            continue
        f = font(px)
        w = d.textlength(text, font=f)
        while w > size - 200 and px > 30:
            px -= 6; f = font(px); w = d.textlength(text, font=f)
        d.text(((size - w) / 2, y), text, font=f, fill=(245, 230, 200))
    buf = io.BytesIO(); img.save(buf, "PNG")
    return buf.getvalue()
