@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
rem Reuse V8 bytecode across CLI invocations and the station it launches.
if not defined NODE_COMPILE_CACHE if defined BANDSHIFT_HOME set "NODE_COMPILE_CACHE=%BANDSHIFT_HOME%\.compile-cache"
if not defined NODE_COMPILE_CACHE if defined LOCALAPPDATA set "NODE_COMPILE_CACHE=%LOCALAPPDATA%\Bandshift\compile-cache"
"%~dp0..\Bandshift.exe" "%~dp0..\resources\app.asar\dist\cli.cjs" %*
exit /b %ERRORLEVEL%
