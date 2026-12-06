@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"
set "NO_PROXY=127.0.0.1,localhost"
set "no_proxy=127.0.0.1,localhost"
set "RT="
if exist "%~dp0node.exe" set "RT=%~dp0node.exe"

rem ���� 1. ϵͳװ�� Node.js ����
if exist "%ProgramFiles%\nodejs\node.exe" set "RT=%ProgramFiles%\nodejs\node.exe"
if not defined RT for /f "delims=" %%I in ('where node 2^>nul') do if not defined RT set "RT=%%I"

rem ���� 2. DeepSeek Harness �Դ�������ʱ����ǩ�������ᱻ Windows ��������
if not defined RT if exist "D:\deepseek harness\DeepSeek Harness.exe" set "RT=D:\deepseek harness\DeepSeek Harness.exe"
if not defined RT if exist "%LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe" set "RT=%LOCALAPPDATA%\Programs\DeepSeek Harness\DeepSeek Harness.exe"
if not defined RT if exist "%LOCALAPPDATA%\deepseek-harness\DeepSeek Harness.exe" set "RT=%LOCALAPPDATA%\deepseek-harness\DeepSeek Harness.exe"
if not defined RT if exist "%ProgramFiles%\DeepSeek Harness\DeepSeek Harness.exe" set "RT=%ProgramFiles%\DeepSeek Harness\DeepSeek Harness.exe"

if not defined RT (
  echo.
  echo   [��΢] �Ҳ������л�����
  echo   ��̨������û�� node.exe��Ҳû�ҵ� DeepSeek Harness��
  echo   װһ�� Node.js ^(nodejs.org^)������װ�� DSH����˫������ļ���
  echo.
  if not defined JWW_QUIET pause
  exit /b 1
)

echo   [��΢] �������������Եȼ��롭��
set "ELECTRON_RUN_AS_NODE=1"
"%RT%" "%~dp0launch.cjs"
if errorlevel 1 (
  echo.
  echo   [��΢] û��������־��%APPDATA%\��΢\launch.log
  if not defined JWW_QUIET pause
)
exit /b 0
