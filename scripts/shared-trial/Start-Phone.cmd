@echo off
setlocal
cd /d "%~dp0..\.."
node scripts\shared-trial\phone.mjs
if errorlevel 1 pause
