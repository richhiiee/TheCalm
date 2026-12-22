@echo off
setlocal
"%~dp0CalmSkipBridge.exe" install
set "result=%errorlevel%"
pause
exit /b %result%
