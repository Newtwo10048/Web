from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from pathlib import Path
import os
from trade_api import create_trade_router

ROOT = Path(__file__).parent


def create_app(database_path=None):
    app = FastAPI()
    path = database_path or os.environ.get('PLAYGROUND_DB') or ROOT / 'data' / 'trade.sqlite3'
    app.include_router(create_trade_router(Path(path)))
    # API routes must come before the catch-all static mount.
    app.mount("/", StaticFiles(directory=ROOT / "web目錄", html=True), name="site")
    return app


app = create_app()
