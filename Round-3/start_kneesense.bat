@echo off
title KneeSense Local Research Platform (VK26-IITI-HT-0186)
echo ============================================================
echo   KneeSense — Offline Knee-Movement Assessment Dashboard
echo ============================================================
echo.
if not exist node_modules (
    echo Installing local dependencies...
    call npm install
)
echo Starting local server on http://localhost:3000 ...
start "" http://localhost:3000
call npm run dev
pause
