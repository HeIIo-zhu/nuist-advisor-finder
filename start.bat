@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "NODE="
where node >nul 2>&1
if not errorlevel 1 set "NODE=node"
if not defined NODE for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do @if exist "%%D\node.exe" set "NODE=%%D\node.exe"

if defined NODE goto :run
echo.
echo [错误] 未检测到 Node.js，无法启动本程序。
echo   请安装官方 Node.js：https://nodejs.org （选 LTS 版，安装时勾选 Add to PATH）
echo   或直接使用 WorkBuddy 自带的 Node 运行环境，重新双击本文件即可。
echo.
pause
exit /b 1

:run
echo.
echo   南信大科研导师硬指标筛查器
echo   ----------------------------------------
echo   使用 Node: %NODE%
echo   数据不存在或超过24小时将自动重新抓取（约3分钟）
echo   启动成功后会自动打开浏览器，无需手动输入地址
echo   如需停止，直接关闭这个窗口 或 按 Ctrl+C
echo.
"%NODE%" src/server.js --port=5173 --open
echo.
echo   [已退出] 若上方提示端口被占用，请关闭占用 5173 的程序后重试。
echo.
pause
