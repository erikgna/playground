@echo off
chcp 65001 >nul
title Assistente do Passaporte - NAO FECHE ESTA JANELA (pode minimizar)
cd /d "%~dp0"
set "PATH=%USERPROFILE%\.local\bin;%LOCALAPPDATA%\Microsoft\WinGet\Links;%PATH%"
set PYTHONUTF8=1
uv run agendar_passaporte.py %*
echo.
echo O assistente parou. Pode fechar esta janela.
pause
