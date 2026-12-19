@echo off
setlocal
cd /d "%~dp0" || exit /b 1
where node >nul 2>&1 || goto neednode
where npm.cmd >nul 2>&1 || goto neednode
node -e "if (Number(process.versions.node.split('.')[0]) < 20) process.exit(1)" || goto neednode
if not exist "node_modules\.package-lock.json" (
  echo Installing dependencies from package-lock.json...
  call npm.cmd ci --no-audit --no-fund
  if errorlevel 1 goto failed
)
node server.js
if errorlevel 1 goto failed
exit /b 0
:neednode
echo Install Node.js 20 or newer with npm from https://nodejs.org/
goto failed
:failed
echo Review the error above and see README.md for setup instructions.
pause
exit /b 1
