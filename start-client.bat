@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
node launch.mjs client %*
set "rc=%errorlevel%"
popd
exit /b %rc%
