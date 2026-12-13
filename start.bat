@echo off
REM Stem and Remix Studio launcher for Windows. First run installs everything (all free); later runs just start.
setlocal enabledelayedexpansion
cd /d "%~dp0"
set PYTHONUTF8=1
if "%STEM_STUDIO_PORT%"=="" set STEM_STUDIO_PORT=8796

REM ---- ffmpeg (required) and Rubber Band (optional) via winget
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo Installing ffmpeg ^(free^)...
  winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
  echo.
  echo ffmpeg installed. Close this window and double-click start.bat again so Windows picks it up.
  pause
  exit /b
)
where rubberband >nul 2>nul
if errorlevel 1 (
  winget install -e --id BreakfastQuay.RubberBand --accept-source-agreements --accept-package-agreements >nul 2>nul
)

REM ---- Python 3.10-3.13
set PY=
for %%V in (3.12 3.11 3.13 3.10) do (
  if "!PY!"=="" (
    py -%%V -c "import sys" >nul 2>nul && set PY=py -%%V
  )
)
if "!PY!"=="" (
  echo Installing Python 3.12 ^(free^)...
  winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
  echo.
  echo Python installed. Close this window and double-click start.bat again.
  pause
  exit /b
)

if not exist .venv\.ready (
  echo.
  echo First-time setup - downloads 1-3 GB and takes a few minutes...
  !PY! -m venv .venv
  .venv\Scripts\python -m pip install --upgrade pip
  where nvidia-smi >nul 2>nul
  if not errorlevel 1 (
    echo NVIDIA GPU found - installing the GPU build of PyTorch for much faster splitting
    .venv\Scripts\pip install "torch<2.9" "torchaudio<2.9" --index-url https://download.pytorch.org/whl/cu126
  )
  .venv\Scripts\pip install -r requirements.txt
  .venv\Scripts\pip install --no-deps "basic-pitch==0.4.0"
  echo Downloading the stem-splitting AI models ^(one time^)...
  .venv\Scripts\python -c "from demucs.pretrained import get_model; get_model('htdemucs'); get_model('htdemucs_6s')"
  if errorlevel 1 ( echo Setup failed - see the messages above. & pause & exit /b 1 )
  echo ok> .venv\.ready
  copy /y requirements.txt .venv\requirements.installed >nul
)

REM ---- after an update (git pull), install anything new
fc /b requirements.txt .venv\requirements.installed >nul 2>nul
if errorlevel 1 (
  echo Installing new parts from the update...
  .venv\Scripts\pip install -r requirements.txt
  copy /y requirements.txt .venv\requirements.installed >nul
)

echo.
echo Stem ^& Remix Studio running at http://localhost:%STEM_STUDIO_PORT%  (close this window to stop)
start "" /min cmd /c "timeout /t 4 >nul & start http://localhost:%STEM_STUDIO_PORT%"
.venv\Scripts\python -m uvicorn server.app:app --host 127.0.0.1 --port %STEM_STUDIO_PORT%
pause
