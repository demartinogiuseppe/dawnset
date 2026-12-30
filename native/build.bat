@echo off
rem Compila il motore audio nativo (dawnset-audio.exe) con MSVC.
setlocal
cd /d "%~dp0"
call "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat" >nul
if not exist build mkdir build
set SS=third_party\signalsmith-stretch-1.4.0
set SL=third_party\signalsmith-linear-0.6.4\include
cl /nologo /O2 /EHsc /std:c++17 /MT /fp:fast /D_USE_MATH_DEFINES /I%SS% /I%SL% engine\engine.cpp /Fo:build\ /Fe:build\dawnset-audio.exe || exit /b 1
echo OK
