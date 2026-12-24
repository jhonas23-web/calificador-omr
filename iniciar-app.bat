@echo off
REM ---------------------------------------------------------------
REM  Enciende el servidor local y abre la app en el navegador.
REM  Deja esta ventana ABIERTA mientras califiques.
REM  Para apagar: cierra la ventana o pulsa Ctrl + C.
REM ---------------------------------------------------------------

REM Nos movemos a la carpeta donde esta este archivo
cd /d "%~dp0"

REM Si el servidor ya esta encendido, solo abrimos la app y salimos
netstat -ano | findstr ":8123" | findstr "LISTENING" >nul
if not errorlevel 1 (
  start "" http://localhost:8123/index.html
  exit /b 0
)

echo.
echo  Calificador OMR
echo  ---------------------------------------------------
echo  Abriendo http://localhost:8123/index.html
echo.
echo  NO CIERRES ESTA VENTANA mientras uses la app.
echo  Para apagar el servidor: Ctrl + C, o cierra la ventana.
echo  ---------------------------------------------------
echo.

REM Abrimos el navegador en segundo plano (espera 2s a que el servidor arranque)
start "" cmd /c "timeout /t 2 >nul & start "" http://localhost:8123/index.html"

REM Arrancamos el servidor (esto se queda corriendo aqui)
python servidor.py 8123

REM Si python fallara, la ventana no se cierra de golpe y puedes leer el error
if errorlevel 1 (
  echo.
  echo  *** No se pudo iniciar el servidor. ***
  echo  Revisa que Python este instalado: python --version
  echo.
  pause
)
