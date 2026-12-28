# Mafia architecture

## Overview
A lightweight, phone-only multiplayer **Mafia** web application designed to act as an automated moderator while players communicate over a Microsoft Teams call. No voice, video, or text chat is required.

## Session scope
Designed for a group of 4–15 players on a Teams call, with a target game length of about 15 minutes. Phase timers control play. There is no overall time limit, so repeated revotes may extend the game. Keep all room state in one server process and run a single Uvicorn worker. Restarting the server clears active rooms.

## Tech Stack
* **Backend:** Python 3.11+ with **FastAPI** and **Uvicorn**.
* **Real-Time Transport:** Native FastAPI **WebSockets** (`@app.websocket("/ws/{room_code}/{player_id}")`).
* **Frontend:** Single-page mobile web app (`static/index.html`) using vanilla HTML, CSS, and JavaScript (or Tailwind via CDN) served directly by FastAPI. No build step required.
* **Persistence:** **In-memory Python dictionaries** only. No external database.

## Suggested Project Structure
```text
mafia-app/
├── main.py              # FastAPI app, HTTP routes, WebSocket endpoint
├── game_manager.py      # Room registry, state machine, timers, win-condition checks
├── models.py            # Pydantic models / dataclasses for Room, Player, Messages
├── static/
│   └── index.html       # Self-contained phone-only frontend (HTML + CSS + JS)
└── requirements.txt     # fastapi, uvicorn[standard], pydantic
```

## Session & Reconnection Design (Mobile Resilience)
Mobile browsers drop WebSocket connections when screens lock or users switch to Teams.
1. **Identity:** When a player creates or joins a room via HTTP POST, the server generates a UUID `player_id` and returns `{ room_code, player_id }`.
2. **Persistence on Client:** The frontend stores `mafia_room_code` and `mafia_player_id` in `localStorage`.
3. **Auto-Reconnect:** On page load or WebSocket `onclose`, the client automatically attempts to reconnect using stored credentials with exponential backoff (1s, 2s, 4s, max 10s).
4. **Disconnect Grace Period:**
   * When a WebSocket disconnects, set `player.is_connected = False` and broadcast the updated player list (UI shows a gray/offline dot).
   * Start a **90-second disconnect timer** for that player.
   * If they reconnect within 90 seconds, cancel the timer, set `player.is_connected = True`, and immediately send them their current personalized `STATE_SYNC`.
   * If the 90-second timer expires (or the player explicitly clicks **Leave Game**), permanently remove/eliminate them from the active game (see [game rules](game_rules_and_state_machine.md)).

## Room Cleanup
* Rooms with 0 connected players for more than **10 minutes** are automatically deleted from memory to prevent memory leaks.

## VPS deployment and invitations

* Serve the game from a single public HTTPS origin on the VPS. Terminate TLS at a reverse proxy, forward WebSocket upgrades and allow idle connections through long voting phases. Use same-origin WSS from the phone.
* The host shares an invitation such as `https://<game-host>/?room=K7MP`. Include only the room code. Opening the link shows a name form. Joining requires an explicit tap. Reopening the same room resumes an existing session first. Confirm leaving a different active room before switching.
* Serve illustrations, avatar assets and audio locally. No Teams integration is needed. Players handle the call and microphone themselves.
* Serialize room changes on the server. Discard callbacks from expired phases or ballots, including repeated revotes in the same round. Reconnects restore current deadlines and never pause play. Keep the current investigation result only in transient server and client memory during that night. Exclude it from logs and persistent storage. Play Again reuses the room and advances the phase ID so previous timers and messages cannot affect the next game.
