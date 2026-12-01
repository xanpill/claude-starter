@echo off
rem Add the ClaudeStarter harness to an EXISTING project folder (never overwrites files).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\new-project.ps1" -Existing %*
pause
