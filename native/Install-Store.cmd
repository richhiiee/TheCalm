@echo off
setlocal
"%~dp0CalmSkipBridge.exe" install-store
set "result=%errorlevel%"
pause
exit /b %result%
