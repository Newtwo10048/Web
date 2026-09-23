from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from pathlib import Path

app = FastAPI()
app.mount("/", StaticFiles(directory=Path(__file__).parent / "web目錄", html=True), name="site")
