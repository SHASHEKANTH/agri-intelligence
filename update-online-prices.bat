@echo off
REM Send this PC's official mandi prices to the online server (Render cannot reach data.gov.in).
REM 1) Saves backend\seed\market_snapshot.json.gz  2) commits it  3) pushes to GitHub main
REM    as the SHASHEKANTH account (sign in as SHASHEKANTH if GitHub asks).
REM Render redeploys automatically and loads the prices when it starts.
cd /d "%~dp0"
if not exist "backend\.venv\Scripts\python.exe" (
  echo Run start-windows.bat once first, and let it load prices.
  pause
  exit /b 1
)
git pull
cd /d "%~dp0backend"
".venv\Scripts\python.exe" export_snapshot.py
if errorlevel 1 (
  echo Saving the prices failed.
  pause
  exit /b 1
)
cd /d "%~dp0"
git add backend\seed\market_snapshot.json.gz
git commit -m "Update online price snapshot"
git push https://SHASHEKANTH@github.com/SHASHEKANTH/agri-intelligence.git HEAD:main
if errorlevel 1 (
  echo Push failed. Check the message above.
  pause
  exit /b 1
)
echo.
echo Done. Render redeploys in about 3 minutes, then the website shows these prices.
pause
