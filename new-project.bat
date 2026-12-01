@echo off
rem Create a new project from ClaudeStarter\template (asks for name / folder / remote).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\new-project.ps1" %*
pause
