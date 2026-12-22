@echo off
setlocal
cd /d "%~dp0"
set "PORT=5188"
set "HOST=127.0.0.1"
set "ALLOW_ANY_HOST=0"
set "TRIAL_DIR=%~dp0.taste-skill\team-preview"
node launch.mjs
if errorlevel 1 pause
