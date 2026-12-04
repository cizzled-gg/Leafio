@echo off
rem Windows twin of tools/run-all-and-log.sh. In a Codespace (Linux) you do not need this file: run   bash tools/run-all-and-log.sh
rem Needs "bash": Git for Windows (Git Bash) or WSL. Runs every automatic check and writes ONE log file into the logs folder.
cd /d "%~dp0\.."
where bash >nul 2>nul
if errorlevel 1 (
  echo bash was not found. Install Git for Windows ^(it includes Git Bash^) or WSL, or run this in your Codespace:  bash tools/run-all-and-log.sh
  pause
  exit /b 1
)
bash tools/run-all-and-log.sh %*
echo.
echo Send the NEWEST file in the logs folder.
pause
