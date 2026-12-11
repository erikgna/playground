@echo off
chcp 65001 >nul
title Teste dos sons do Assistente do Passaporte
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.local\bin;%LOCALAPPDATA%\Microsoft\WinGet\Links;%PATH%"
set PYTHONUTF8=1
uv run agendar_passaporte.py --testar-sons
pause
