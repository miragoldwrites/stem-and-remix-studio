"""Stem & Remix Studio as a desktop app (the downloadable Mac .dmg and Windows installer).

It starts the studio's local server inside this program, opens it in your normal web browser (Chrome or Edge
work best: DJ controllers and the microphone need a full browser), and shows a small window with Open and
Quit buttons. Closing that window stops the studio. Running from source with start.sh / start.bat is unchanged.

    desktop.py                 run the app
    desktop.py --selftest      start everything, split a short test sound, check each part, exit (used by the builds)
    desktop.py -m MODULE ...   run a Python module (the app uses this to run the stem splitter in its own process)
"""
from __future__ import annotations

import multiprocessing
import os
import shutil
import socket
import sys
import threading
import time
import urllib.request
import json
from pathlib import Path

TITLE = "Stem & Remix Studio"
PREFERRED_PORT = 8796
FROZEN = bool(getattr(sys, "frozen", False))


# ------------------------------------------------------------------ helpers

def _fix_streams() -> None:
    """A windowed app has no console, so print() would fail. Point the streams at whatever the parent gave us
    (a pipe when the app runs the stem splitter), or at nothing."""
    for name, fd in (("stdout", 1), ("stderr", 2)):
        if getattr(sys, name) is not None:
            continue
        stream = None
        try:
            stream = os.fdopen(os.dup(fd), "w", buffering=1, encoding="utf-8", errors="replace")
        except OSError:
            if sys.platform.startswith("win"):
                try:
                    import ctypes
                    import msvcrt
                    h = ctypes.windll.kernel32.GetStdHandle(-11 if fd == 1 else -12)
                    if h and h != -1:
                        stream = os.fdopen(msvcrt.open_osfhandle(h, 0), "w", buffering=1, encoding="utf-8", errors="replace")
                except Exception:
                    stream = None
        setattr(sys, name, stream or open(os.devnull, "w"))


_TRACE = None


def _trace(msg: str) -> None:
    """Self-test only: note each startup step in selftest.log, so a stuck build shows where it stopped."""
    if _TRACE:
        _TRACE.write(f"{time.strftime('%H:%M:%S')} {msg}\n")
        _TRACE.flush()


def _data_dir() -> Path:
    return Path(os.environ.get("STEM_STUDIO_DATA") or Path.home() / "Music" / "Stem & Remix Studio Data").expanduser()


def _prepare_environment() -> None:
    """Where songs and settings live, a writable cache, and the bundled ffmpeg."""
    data = _data_dir()
    os.environ["STEM_STUDIO_DATA"] = str(data)
    os.environ.setdefault("PYTHONUTF8", "1")  # the stem splitter's own process reads and writes UTF-8 too
    cache = data / ".cache"
    cache.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("NUMBA_CACHE_DIR", str(cache / "numba"))
    if not shutil.which("ffmpeg"):
        try:
            import imageio_ffmpeg
            exe = Path(imageio_ffmpeg.get_ffmpeg_exe())
            bindir = cache / "bin"
            bindir.mkdir(parents=True, exist_ok=True)
            target = bindir / ("ffmpeg.exe" if sys.platform.startswith("win") else "ffmpeg")
            if not target.exists() or target.stat().st_size != exe.stat().st_size:
                shutil.copy2(exe, target)
                target.chmod(0o755)
            os.environ["PATH"] = str(bindir) + os.pathsep + os.environ.get("PATH", "")
        except Exception as e:  # the app still opens; the Library shows that ffmpeg is missing
            print(f"Bundled ffmpeg unavailable: {e}", file=sys.stderr)


def _run_module(argv: list[str]) -> int:
    """`app -m demucs.separate …`: what `python -m …` does, for the packaged app."""
    import runpy
    module = argv[0]
    sys.argv = [module] + argv[1:]
    try:
        runpy.run_module(module, run_name="__main__", alter_sys=True)
    except SystemExit as e:
        return e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
    return 0


def _ours(url: str) -> bool:
    try:
        with urllib.request.urlopen(url + "/api/health", timeout=2) as r:
            return json.loads(r.read().decode()).get("app") == "stem-remix-studio"
    except Exception:
        return False


def _free_port(preferred: int) -> int:
    for port in [preferred] + list(range(preferred + 1, preferred + 20)):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _start_server(port: int):
    import uvicorn
    _trace("loading the studio's code")
    from server.app import app
    _trace("studio code loaded")
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", log_config=None)
    server = uvicorn.Server(config)
    threading.Thread(target=server.run, daemon=True).start()
    return server


def _wait_until_up(url: str, seconds: float = 90) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if _ours(url):
            return True
        time.sleep(0.3)
    return False


# ------------------------------------------------------------------ self-test (automatic builds)

def _selftest(url: str) -> int:
    import numpy as np
    import soundfile as sf
    problems = []
    def say(line: str) -> None:
        print(line, flush=True)
        _trace(line)

    def check(name, fn):
        t = time.time()
        say(f"  ...  {name}")
        try:
            fn()
            say(f"  ok   {name} ({time.time() - t:.1f}s)")
        except Exception as e:  # noqa: BLE001
            problems.append(name)
            say(f"  FAIL {name}: {e!r}")

    with urllib.request.urlopen(url + "/", timeout=5) as r:
        page = r.read().decode("utf-8", "replace")
    check("home page", lambda: None if "<html" in page.lower() else (_ for _ in ()).throw(RuntimeError("no page")))
    health = json.loads(urllib.request.urlopen(url + "/api/health", timeout=5).read())
    check("ffmpeg found", lambda: None if health["ffmpeg"] else (_ for _ in ()).throw(RuntimeError("missing")))
    check("MIDI engine", lambda: None if health["basic_pitch"] else (_ for _ in ()).throw(RuntimeError("missing")))

    work = _data_dir() / ".cache" / "selftest"
    work.mkdir(parents=True, exist_ok=True)
    sr = 44100
    t = np.arange(int(sr * 6)) / sr
    tone = 0.3 * np.sin(2 * np.pi * 220 * t) * (np.sin(2 * np.pi * 2 * t) > 0)
    clicks = np.zeros_like(t)
    clicks[:: sr // 2] = 0.9
    audio = np.stack([tone + clicks, tone + clicks], axis=1).astype("float32")
    wav = work / "test.wav"
    sf.write(wav, audio, sr)

    from server import analysis
    info = {}
    check("tempo, key and chords", lambda: info.update(analysis.analyze(wav)))
    check("loudness (ffmpeg)", lambda: analysis.level_info(wav))
    check("MIDI transcription", lambda: analysis.extract_midi({"other": wav, "drums": wav}, work / "midi",
                                                              info.get("bpm") or 120, log=lambda m: None))

    def split():
        import subprocess
        out = work / "split"
        r = subprocess.run([sys.executable, "-m", "demucs.separate", "-n", "htdemucs", "-d", "cpu", "-o", str(out),
                            "--filename", "{stem}.{ext}", str(wav)], capture_output=True, text=True, timeout=600,
                           stdin=subprocess.DEVNULL)
        if r.returncode != 0 or not (out / "htdemucs" / "vocals.wav").exists():
            raise RuntimeError((r.stdout + r.stderr)[-800:])
    check("stem splitting (Demucs)", split)

    def lyrics_engine():
        import faster_whisper  # noqa: F401
    check("lyrics engine loads", lyrics_engine)

    def sheet_music():
        import music21  # noqa: F401
    check("sheet music engine loads", sheet_music)

    shutil.rmtree(work, ignore_errors=True)
    say("selftest: " + ("all ok" if not problems else "FAILED: " + ", ".join(problems)))
    return 1 if problems else 0


# ------------------------------------------------------------------ the small control window

LAUNCHER_HTML = """<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#1e1e1e;color:#d4d4d4;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;text-align:center}
h1{font-size:17px;margin:0 0 4px;color:#fff}p{margin:0 0 16px;color:#9d9d9d;font-size:12.5px}
button{font:inherit;border:0;border-radius:6px;padding:8px 18px;margin:0 4px;cursor:pointer}
#o{background:#00c97f;color:#062b1d;font-weight:600}#q{background:#3c3c3c;color:#d4d4d4}
</style></head><body><h1>&#127911; Stem &amp; Remix Studio is running</h1>
<p>It opens in your web browser. Keep this window open while you use it.<br>Closing it stops the studio.</p>
<div><button id="o" onclick="pywebview.api.open()">Open the studio</button>
<button id="q" onclick="pywebview.api.quit()">Quit</button></div></body></html>"""


class _Api:
    def __init__(self, url: str):
        self.url = url
        self.window = None

    def open(self):
        import webbrowser
        webbrowser.open(self.url)

    def quit(self):
        if self.window:
            self.window.destroy()


def main() -> int:
    if len(sys.argv) > 2 and sys.argv[1] == "-m":
        _fix_streams()
        _prepare_environment()
        return _run_module(sys.argv[2:])
    _fix_streams()
    selftest = "--selftest" in sys.argv
    if selftest:
        global _TRACE
        _data_dir().mkdir(parents=True, exist_ok=True)
        _TRACE = open(_data_dir() / "selftest.log", "a", encoding="utf-8")
        import faulthandler
        faulthandler.dump_traceback_later(240, repeat=True, file=_TRACE)  # if anything freezes, record where
        _trace("starting")
    _prepare_environment()
    _trace("environment ready")
    import webbrowser

    url = f"http://127.0.0.1:{PREFERRED_PORT}"
    if not selftest and _ours(url):  # already running: just show it
        webbrowser.open(url)
        return 0
    port = _free_port(PREFERRED_PORT)
    url = f"http://127.0.0.1:{port}"
    _trace(f"starting server on {port}")
    server = _start_server(port)
    _trace("server thread started, waiting for it to answer")
    if not _wait_until_up(url):
        _trace("server never answered")
        print(f"{TITLE} didn't start.", file=sys.stderr)
        return 1
    _trace("server is up")
    if selftest:
        code = _selftest(url)
        _trace(f"finished, code {code}")
        server.should_exit = True
        os._exit(code)  # don't wait on background workers

    webbrowser.open(url)
    try:
        import webview
        api = _Api(url)
        api.window = webview.create_window(TITLE, html=LAUNCHER_HTML, js_api=api, width=420, height=230, resizable=False)
        webview.start()
    except Exception as e:  # no window available: keep serving until the process is stopped
        print(f"Couldn't open the control window ({e}). The studio is at {url}", file=sys.stderr)
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
    server.should_exit = True
    os._exit(0)  # stop the background workers too


if __name__ == "__main__":
    multiprocessing.freeze_support()
    try:
        code = main()
    except BaseException as e:  # noqa: BLE001 - never leave a frozen, invisible process behind
        if isinstance(e, SystemExit):
            raise
        import traceback
        msg = traceback.format_exc()
        print(msg, file=sys.stderr, flush=True)
        _trace("crashed:\n" + msg)
        try:
            log = _data_dir() / "startup-error.log"
            log.parent.mkdir(parents=True, exist_ok=True)
            log.write_text(msg, encoding="utf-8")
        except Exception:
            pass
        os._exit(1)
    sys.exit(code)
