# Bundle music21's own files but not its large song corpus (the studio never reads it).
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

hiddenimports = collect_submodules("music21", filter=lambda name: ".corpus." not in name or name.endswith("corpus.manager"))
datas = collect_data_files("music21", excludes=["corpus/**", "**/corpus/**"])
