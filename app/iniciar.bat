@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Inventario y Ventas - Oracle 19c

if not exist "node_modules" (
  echo Instalando dependencias por primera vez...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo No se pudieron instalar las dependencias. Revisa que Node.js este instalado.
    pause
    exit /b 1
  )
)

echo.
echo Iniciando la aplicacion en http://localhost:3000 ...
echo Si es la primera vez, edita el archivo .env y escribe tu password de PRACTICAS.
echo Para detener el servidor pulsa Ctrl+C en esta ventana.
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3000"
call npm start
pause
