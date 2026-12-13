@echo off
rem TODO board for this project. The board itself lives in the central knowledge base
rem (claude-starter, ~/.claude-starter/kit) - this only starts it. Close this window to stop it.
cd /d "%~dp0"
node .claude\claude-starter.mjs todo-board --open
pause
