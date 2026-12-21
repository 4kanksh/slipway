@echo off
rem Starts Slipway inside WSL. Needs a WSL Linux with Docker.
wsl --cd "%~dp0." -- bash ./start.sh %1
