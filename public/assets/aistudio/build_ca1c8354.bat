@echo off
cd /d "%~dp0"
call install_dependencies.bat || exit /b 1
py -3.12 -m pytest -q || exit /b 1
if not exist vendor\SumatraPDF.exe (
  powershell -NoProfile -Command "$ErrorActionPreference='Stop'; Invoke-WebRequest https://www.sumatrapdfreader.org/dl/rel/3.5.2/SumatraPDF-3.5.2-64.zip -OutFile s.zip; Expand-Archive s.zip vendor -Force; Move-Item vendor\SumatraPDF-*.exe vendor\SumatraPDF.exe; Remove-Item s.zip" || exit /b 1
)
py -3.12 -m PyInstaller --noconfirm --windowed --name PrintDrop-Agent --hidden-import win32timezone --hidden-import pystray._win32 app.py || exit /b 1
xcopy /y /i vendor\SumatraPDF.exe dist\PrintDrop-Agent\vendor\ || exit /b 1
"%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" installer.iss || exit /b 1
echo DONE: Output\PrintDrop-Setup.exe
