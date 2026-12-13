# Stem & Remix Studio

**by [Mira Gold's Writing Forge™](https://miragoldswritingforge.com)**

A free music workstation for DJs, producers and musicians that runs on your own computer. Split any song into stems, see its BPM, key and chords, turn it into MIDI, lyrics and sheet music, build remixes and mashups, and mix on two DJ decks. There's no account, no subscription and no per-song limit, and your music is never uploaded anywhere.

---

## What it does

| Tab | What it does |
|---|---|
| **Library** | Drop in songs. Each one is split into stems (vocals, drums, bass, other, or 6 stems with guitar and piano), analyzed for BPM, key/Camelot and chords, and transcribed to MIDI. |
| **Stems** | Mute, solo and set the volume of each stem, with live chords. Download WAV stems and MIDI, or export or deliver any mix (instrumental, acapella…). |
| **Lyrics, Notes, Sheet music** | AI lyric transcription you can follow along with, clean or pad sections, and save as `.lrc`. A piano roll of every transcribed part, and printable sheet music (MusicXML). |
| **Remix** | A bar-and-beat arranger. Stems from any songs are auto-matched to one tempo and key. Copy, paste, duplicate or delete bars, split, reverse, fades, volume curves, undo/redo, saved projects and one-click mashups. |
| **Sampler** | 16 pads with a free starter kit (air horn, riser, impact…). Record from the mic, voice FX (radio, robot, echo, reverb), a loop pedal with overdubs, and a producer tag. |
| **DJ** | Two decks with stem toggles, SYNC, keylock, key shift and match, EQ, filter, FX per deck or per stem, hot cues that can fire pads, loops and rolls, auto-mix, set lists and set recording. Live mic talkover that ducks the music. Works with MIDI DJ controllers. |
| **Export to DJ software** | Sends stems, acapellas and instrumentals to rekordbox and Serato with BPM, key, beat grid and hot cues. |
| **Deliver** | Client packages: trim, fades, loudness, cover art (templates, your photo or free AI), tagged MP3/M4A, WAV, and MP4 video (square, vertical or wide, with a visualizer), all zipped. |
| **💬 Assistant** | A chat that knows the app and can take actions for you. Works with Ollama, LM Studio, OpenRouter, NVIDIA, Claude, OpenAI or any OpenAI-compatible server. Optional. |

---

## Download the app (easiest)

No Python, no Terminal. Download, install and open it like any other app.

| Your computer | Download |
|---|---|
| **Mac with Apple Silicon** (M1, M2, M3, M4; most Macs from 2020 on) | [⬇ Download for Mac (Apple Silicon)](https://github.com/miragoldwrites/stem-and-remix-studio/releases/latest/download/StemRemixStudio-mac-apple-silicon.dmg) |
| **Mac with Intel** (older Macs) | [⬇ Download for Mac (Intel)](https://github.com/miragoldwrites/stem-and-remix-studio/releases/latest/download/StemRemixStudio-mac-intel.dmg) |
| **Windows 10 or 11** | [⬇ Download for Windows](https://github.com/miragoldwrites/stem-and-remix-studio/releases/latest/download/StemRemixStudio-windows-setup.exe) |

Not sure which Mac you have? Click the Apple menu → **About This Mac**. "Chip: Apple M…" means Apple Silicon. "Processor: … Intel" means Intel. All versions are also on the [Releases page](https://github.com/miragoldwrites/stem-and-remix-studio/releases/latest).

It's a big download because the AI that splits the stems is built in. The first time you split a song, the app downloads the splitting model once (about 80 MB), so be online for that.

**Mac:** open the downloaded `.dmg` and drag **Stem & Remix Studio** into **Applications**. The first time you open it, macOS says it can't verify the app, because the app isn't signed by Apple yet. Click **Done**, then open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to Stem & Remix Studio. Confirm, and it opens. You only have to do this once.

**Windows:** run the downloaded installer. If Windows shows "Windows protected your PC," click **More info → Run anyway**. It installs for your user only (no admin password needed) and adds **Stem and Remix Studio** to the Start menu.

**How it opens:** the studio opens in your web browser, and a small window says it's running. Keep that small window open while you work. Closing it (or clicking **Quit**) stops the studio. Use **Chrome or Edge** if you have a DJ controller or want to record from the microphone; Safari and Firefox can't use controllers.

When a new version is out, the studio shows a banner with an **Update now** button.

## Run it from the source code

Choose this if you want the newest changes, want to change the code, or want to use the AI-app connector (MCP).

### What you need

- A **Mac** or a **Windows PC** (Linux works too, using the Mac steps)
- **Python 3.10 to 3.13.** The start script installs Python 3.12 for you if you don't have a suitable version (through Homebrew on a Mac, through winget on Windows).
- **Mac only: [Homebrew](https://brew.sh).** The start script uses it to install ffmpeg (free).
- **Git** (recommended, so you get updates). Macs prompt you to install it the first time you type `git` in Terminal. On Windows, install it from [git-scm.com](https://git-scm.com/download/win) with the default options.
- About **3 GB of free disk space** for the AI parts.

### Install on a Mac

Open **Terminal** and paste these lines one at a time:

```bash
cd ~/Documents
git clone https://github.com/miragoldwrites/stem-and-remix-studio.git
cd stem-and-remix-studio
bash start.sh
```

The first start installs everything (free, about 10 minutes; it downloads 1–2 GB). Then the studio opens in your browser at **http://localhost:8796**. Leave the Terminal window open while you work. Closing it stops the studio.

### Install on Windows

Open **Command Prompt** (press the Windows key, type `cmd`, press Enter) and paste these lines one at a time:

```bat
cd %USERPROFILE%\Documents
git clone https://github.com/miragoldwrites/stem-and-remix-studio.git
cd stem-and-remix-studio
start.bat
```

The first start installs everything, including Python and ffmpeg if you need them. If it installs one of those, it asks you to close the window and double-click `start.bat` again; that's expected. After setup, double-click `start.bat` in the folder whenever you want the studio.

**No Git?** Click the green **Code** button on this page → **Download ZIP**, unzip it, and run `start.sh` (Mac) or `start.bat` (Windows) from the unzipped folder. To update, download the ZIP again and replace the folder. Your songs aren't stored in the app folder, so that's safe.

### Updating the source copy

Press **Ctrl+C** in the Terminal (or close the window on Windows), run `git pull` in the folder, run the start file again, then refresh the browser. Any new parts install themselves. The studio also shows a banner when there's a new version.

---

## Where your music is kept

Everything the studio makes (songs, stems, MIDI, lyrics, remixes, sampler pads, deliveries and settings) is saved in **Music → Stem & Remix Studio Data** in your home folder. The downloaded app and the source copy use the same folder, so you can switch between them. API keys for the optional Assistant and cover-art AI are saved only there and are sent only to the service they belong to.

Exports to DJ software go to **Music → Stem Studio Export**.

## Faster splitting

Stems are split on the computer's processor, which takes a minute or two per song. If you run from the source code on a Windows PC with an NVIDIA graphics card, install the CUDA version of PyTorch into the `.venv` folder and splitting gets much faster. The studio uses the graphics card automatically when it finds one.

## Use it from Claude, Cursor or other AI apps (MCP)

When you run from the source code, `mcp_server.py` lets Claude Desktop, Cursor, Hermes Agent or any MCP app search your library, import songs and check the studio's status. Open **💬 Assistant → Settings** in the studio for the exact settings to paste. The studio must be running.

## Free parts it uses

[Demucs](https://github.com/facebookresearch/demucs) (Meta, MIT), [Basic Pitch](https://github.com/spotify/basic-pitch) (Spotify, Apache 2.0), [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (MIT), [librosa](https://librosa.org) (ISC), [music21](https://web.mit.edu/music21/) (BSD), [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org) (BSD), [Rubber Band](https://breakfastquay.com/rubberband/) (GPL, optional), [ffmpeg](https://ffmpeg.org) (LGPL/GPL), PyTorch, FastAPI and the MCP SDK. Cover-art AI is optional: Draw Things (Mac) or Stable Diffusion WebUI (Windows) running locally, or NVIDIA's free FLUX tier.

## Please use music you have the rights to

Splitting a song for practice, study or a private DJ set is one thing. Publishing a remix, mashup or stems of someone else's music needs their permission. You're responsible for what you share.

## Bugs, ideas and help

Found a bug or have an idea? Open the **Issues** tab and choose **Bug report** or **Feature suggestion**. See [SUPPORT.md](SUPPORT.md) for what help is available.

## License

[GNU AGPL-3.0](LICENSE). You can use, study, change and share it for free. If you share a changed version, or run one as a service for other people, you must share your source code under the same license.

© 2026 Mira Gold's Writing Forge™
