"""Builds the desktop app with PyInstaller (run by .github/workflows/build-desktop.yml).

    python packaging/build.py
Result: dist/Stem & Remix Studio.app (Mac) or dist/Stem and Remix Studio/ (Windows)."""
import sys
from pathlib import Path

import PyInstaller.__main__

ROOT = Path(__file__).resolve().parent.parent
NAME = "Stem & Remix Studio" if sys.platform == "darwin" else "Stem and Remix Studio"
SEP = ";" if sys.platform.startswith("win") else ":"

args = [
    str(ROOT / "desktop.py"), "--noconfirm", "--windowed", "--name", NAME,
    "--distpath", str(ROOT / "dist"), "--workpath", str(ROOT / "build"), "--specpath", str(ROOT / "build"),
    "--additional-hooks-dir", str(ROOT / "packaging" / "hooks"),
    "--add-data", f"{ROOT / 'web'}{SEP}web", "--add-data", f"{ROOT / 'VERSION'}{SEP}.",
    "--add-data", f"{ROOT / 'server' / 'knowledge.md'}{SEP}server", "--add-data", f"{ROOT / 'server' / 'explicit_words.txt'}{SEP}server",
]
for pkg in ["server", "uvicorn", "demucs", "dora", "julius", "openunmix", "faster_whisper", "basic_pitch", "mir_eval"]:
    args += ["--collect-submodules", pkg]
for pkg in ["demucs", "librosa", "basic_pitch", "faster_whisper", "pretty_midi", "resampy", "imageio_ffmpeg", "mir_eval"]:
    args += ["--collect-data", pkg]
for pkg in ["ctranslate2", "onnxruntime"]:
    args += ["--collect-all", pkg]
for pkg in ["librosa", "demucs", "torch", "torchaudio", "numba", "faster_whisper", "basic_pitch", "music21"]:
    args += ["--copy-metadata", pkg]
args += ["--exclude-module", "tensorflow", "--exclude-module", "matplotlib.tests", "--exclude-module", "tkinter"]
PyInstaller.__main__.run(args)
