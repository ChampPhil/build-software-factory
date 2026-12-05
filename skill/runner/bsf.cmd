@echo off
setlocal enableextensions
set "HERE=%~dp0"
if exist "%HERE%bsf.mjs" goto direct
if not defined TMPDIR set "TMPDIR=%TEMP%"
set "CACHE=%TMPDIR%\bsf-6393c3fedf92"
if exist "%CACHE%\bsf.mjs" goto run
if exist "%CACHE%" rmdir /s /q "%CACHE%" >nul 2>&1
set "STAGE=%TMPDIR%\bsf-unpack.%RANDOM%%RANDOM%"
mkdir "%STAGE%" >nul 2>&1
set "TAR=tar"
if exist "%SystemRoot%\System32\tar.exe" set "TAR=%SystemRoot%\System32\tar.exe"
"%TAR%" -xzf "%HERE%runner.tgz" -C "%STAGE%"
if errorlevel 1 goto tarfail
mkdir "%CACHE%" >nul 2>&1
if errorlevel 1 goto loser
move /y "%STAGE%\schema" "%CACHE%\" >nul 2>&1
if errorlevel 1 goto cleanup_loser
move /y "%STAGE%\vendor" "%CACHE%\" >nul 2>&1
if errorlevel 1 goto cleanup_loser
move /y "%STAGE%\bsf.mjs" "%CACHE%\bsf.mjs" >nul 2>&1
if errorlevel 1 goto cleanup_loser
rmdir "%STAGE%" >nul 2>&1
goto run
:cleanup_loser
rmdir /s /q "%CACHE%" >nul 2>&1
:loser
node "%STAGE%\bsf.mjs" %*
set "RC=%errorlevel%"
rmdir /s /q "%STAGE%" >nul 2>&1
exit /b %RC%
:tarfail
echo bsf: could not unpack runner.tgz. It needs tar, which Windows has shipped since 10 1803. 1>&2
exit /b 1
:direct
node "%HERE%bsf.mjs" %*
exit /b %errorlevel%
:run
node "%CACHE%\bsf.mjs" %*
exit /b %errorlevel%
