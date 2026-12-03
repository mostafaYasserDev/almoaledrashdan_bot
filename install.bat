@echo off
title Rashdan Bot Installer
setlocal
cd /d "%~dp0"
if exist "setup.ps1" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/mostafaYasserDev/almoaledrashdan_bot/main/setup.ps1 | iex"
)
pause
