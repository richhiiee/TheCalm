@echo off
setlocal
"%~dp0CalmSkipBridge.exe" uninstall
set "result=%errorlevel%"
pause
exit /b %result%
