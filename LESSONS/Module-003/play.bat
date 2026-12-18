@echo off
REM Start the local Hello Neighbor server and open the game.
cd /d "%~dp0"
start "" http://localhost:8000/
python serve.py 8000
