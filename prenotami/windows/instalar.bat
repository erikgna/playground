@echo off
chcp 65001 >nul
title Instalador do Assistente do Passaporte
echo Instalando o Assistente do Passaporte...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar.ps1"
echo.
pause
