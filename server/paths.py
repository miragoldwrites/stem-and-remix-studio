import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# Songs, stems, projects and settings live outside the app folder, so updating or replacing the app never touches them.
DATA = Path(os.environ.get("STEM_STUDIO_DATA") or Path.home() / "Music" / "Stem & Remix Studio Data").expanduser()
TRACKS = DATA / "tracks"
SAMPLES = DATA / "samples"
PROJECTS = DATA / "projects"
DELIVERIES = DATA / "deliveries"
for _d in (TRACKS, SAMPLES, PROJECTS, DELIVERIES):
    _d.mkdir(parents=True, exist_ok=True)
WEB = ROOT / "web"
