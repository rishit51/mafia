from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

from fastapi import FastAPI, HTTPException, WebSocket
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from game_manager import GameManager, RoomError
from models import CreateRoomRequest, JoinRoomRequest, RoomJoinResponse

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
INDEX_FILE = STATIC_DIR / "index.html"

manager = GameManager()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Manage background room cleanup and clean shutdown."""
    manager.start_background_tasks()
    try:
        yield
    finally:
        await manager.shutdown()


app = FastAPI(title="Mafia", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR), check_dir=False), name="static")


@app.get("/", include_in_schema=False)
async def serve_index() -> FileResponse:
    """Serve the single-page mobile frontend."""
    if not INDEX_FILE.is_file():
        raise HTTPException(status_code=404, detail="Frontend not found.")
    return FileResponse(INDEX_FILE)


@app.post("/api/rooms", response_model=RoomJoinResponse)
async def create_room(payload: CreateRoomRequest) -> RoomJoinResponse:
    """Create a new room and return its room_code and host player_id."""
    try:
        return await manager.create_room(payload.player_name)
    except RoomError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


@app.post("/api/rooms/{room_code}/join", response_model=RoomJoinResponse)
async def join_room(room_code: str, payload: JoinRoomRequest) -> RoomJoinResponse:
    """Join an existing lobby room."""
    try:
        return await manager.join_room(room_code, payload.player_name)
    except RoomError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


@app.websocket("/ws/{room_code}/{player_id}")
async def websocket_endpoint(websocket: WebSocket, room_code: str, player_id: str) -> None:
    """Handle real-time player WebSocket session."""
    await manager.handle_websocket(websocket, room_code, player_id)
