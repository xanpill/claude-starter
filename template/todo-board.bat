@echo off
rem TODO board for this project (port in harness.json). Close this window to stop.
cd /d "%~dp0"
for /f "usebackq delims=" %%p in (`node -e "console.log(require('./harness.json').boardPort||8790)"`) do set PORT=%%p
start "" http://localhost:%PORT%
node scripts/todo-board/server.mjs
pause
