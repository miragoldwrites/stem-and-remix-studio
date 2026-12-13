"""Stem & Remix Studio MCP connector — lets Claude Desktop, Cursor, Hermes Agent (or any MCP app) use Stem & Remix Studio.

Stem & Remix Studio must be running (bash start.sh / start.bat). This talks to it at http://127.0.0.1:8796
(set STEM_STUDIO_URL to change). Configure your AI app to run:  <Stem & Remix Studio>/.venv/bin/python mcp_server.py
"""
import os

import httpx
try:  # MCP Python SDK 2.x
    from mcp.server.mcpserver import MCPServer as _Server
except ImportError:  # SDK 1.x
    from mcp.server.fastmcp import FastMCP as _Server

BASE = os.environ.get("STEM_STUDIO_URL", "http://127.0.0.1:8796").rstrip("/")
mcp = _Server("Stem & Remix Studio")


def _call(name: str, **args):
    args = {k: v for k, v in args.items() if v is not None}
    try:
        r = httpx.post(f"{BASE}/api/tools/{name}", json=args, timeout=120)
    except httpx.ConnectError:
        return {"error": "Stem & Remix Studio isn't running. Start it (bash start.sh on Mac, start.bat on Windows) and try again."}
    return r.json()


@mcp.tool()
def list_tracks(query: str = "") -> dict:
    """List songs in the Stem & Remix Studio library with BPM, key, Camelot code and stems. Optional title filter."""
    return {"tracks": _call("list_tracks", query=query)}


@mcp.tool()
def get_track(track: str) -> dict:
    """Details for one track (id or part of its title): BPM, key, first chords, stems, MIDI files, folder path."""
    return _call("get_track", track=track)


@mcp.tool()
def find_compatible(track: str, max_bpm_change_percent: float = 8.0) -> dict:
    """Find library tracks that mix well with a track (tempo within range, harmonic Camelot key)."""
    return {"matches": _call("find_compatible", track=track, max_bpm_change_percent=max_bpm_change_percent)}


@mcp.tool()
def import_song(path: str, six_stems: bool = False) -> dict:
    """Import an audio file from this computer into Stem & Remix Studio; it is split into stems, analyzed and transcribed to MIDI."""
    return _call("import_song", path=path, six_stems=six_stems)


@mcp.tool()
def list_samples() -> dict:
    """List sampler sounds (starter kit, recordings, uploads)."""
    return {"samples": _call("list_samples")}


@mcp.tool()
def list_deliveries() -> dict:
    """List recent client deliveries with their status, files and folder."""
    return {"deliveries": _call("list_deliveries")}


@mcp.tool()
def create_delivery(track: str, title: str, client: str = "", event: str = "", mixed_by: str = "", date: str = "",
                    loudness: str = "-14", video_shape: str = "square", video_seconds: float = 0,
                    start_seconds: float = 0, end_seconds: float = 0, fade_out_seconds: float = 3) -> dict:
    """Make a client package from a library track: MP3/M4A with cover art and tags, cover image, MP4 video, and a zip.
    loudness: -14 (streaming), -9 (loud/club), -16 (gentle) or off. video_shape: square, vertical or wide.
    video_seconds: 0 for the whole song. For custom cover designs, use the Deliver tab in the app."""
    return _call("create_delivery", track=track, title=title, client=client, event=event, mixed_by=mixed_by, date=date,
                 loudness=loudness, video_shape=video_shape, video_seconds=video_seconds,
                 start_seconds=start_seconds, end_seconds=end_seconds, fade_out_seconds=fade_out_seconds)


@mcp.tool()
def app_status() -> dict:
    """Check Stem & Remix Studio: GPU or CPU, ffmpeg, Rubber Band, MIDI engine, queue length."""
    return _call("app_status")


if __name__ == "__main__":
    mcp.run()
