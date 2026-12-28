from __future__ import annotations

import asyncio
import logging
import random
import secrets
import time
import uuid
from collections import Counter
from typing import Any, Optional

from fastapi import WebSocket, WebSocketDisconnect

from models import (
    ActivityLogEntry,
    Phase,
    Player,
    RevoteReason,
    Role,
    Room,
    RoomJoinResponse,
    Winner,
)

logger = logging.getLogger(__name__)

# Game timing constants (seconds)
ROLE_REVEAL_SECONDS = 15
INTRO_SECONDS = 30
NIGHT_SECONDS = 60
NIGHT_MIN_EARLY_SECONDS = 10.0
DETECTIVE_READ_SECONDS = 3.0
NIGHT_LIGHT_MIN_DELAY = 3.0
NIGHT_LIGHT_MAX_DELAY = 8.0
DAY_VOTE_SECONDS = 180
REVOTE_SECONDS = 60
DISCONNECT_GRACE_SECONDS = 90.0
ROOM_IDLE_CLEANUP_SECONDS = 600.0
ROOM_CLEANUP_INTERVAL_SECONDS = 30.0

# Room & player limits
MIN_PLAYERS = 4
MAX_PLAYERS = 15
MAX_NAME_LENGTH = 20
AVATAR_COUNT = 15
ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
ROOM_CODE_LENGTH = 4
CLOSE_CODE_STALE_SESSION = 4403
WS_SEND_TIMEOUT_SECONDS = 2.0

SPECIAL_ROLES = (Role.MAFIA, Role.DOCTOR, Role.DETECTIVE)


class RoomError(Exception):
    """Domain error mapped to an HTTP status code."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _role_article(role: Optional[Role]) -> str:
    if role == Role.MAFIA:
        return "the Mafia"
    if role == Role.DOCTOR:
        return "the Doctor"
    if role == Role.DETECTIVE:
        return "the Detective"
    if role == Role.TOWN:
        return "a Townsperson"
    return "Unknown"


def _validate_player_name(raw_name: str) -> str:
    if not isinstance(raw_name, str):
        raise RoomError(400, "Player name is required.")
    name = raw_name.strip()
    if not name:
        raise RoomError(400, "Player name is required.")
    if len(name) > MAX_NAME_LENGTH:
        raise RoomError(400, f"Player name must be at most {MAX_NAME_LENGTH} characters.")
    return name


class GameManager:
    """Single-process in-memory Mafia room registry and state machine."""

    def __init__(self) -> None:
        self.rooms: dict[str, Room] = {}
        self._cleanup_task: Optional[asyncio.Task[None]] = None

    def start_background_tasks(self) -> None:
        """Start periodic idle room cleanup loop."""
        if self._cleanup_task is None or self._cleanup_task.done():
            self._cleanup_task = asyncio.create_task(self._cleanup_loop())

    async def shutdown(self) -> None:
        """Cancel all background loops, room timers, and active sockets."""
        if self._cleanup_task is not None and not self._cleanup_task.done():
            self._cleanup_task.cancel()
            try:
                await self._cleanup_task
            except asyncio.CancelledError:
                pass
            self._cleanup_task = None

        for room in list(self.rooms.values()):
            self._cancel_all_room_timers(room)
            for player in list(room.players.values()):
                self._cancel_player_disconnect_timer(player)
                if player.websocket is not None:
                    await self._safe_close(player.websocket, 1001, "Server shutting down")
                    player.websocket = None
                    player.conn_id = None
        self.rooms.clear()

    # ------------------------------------------------------------------
    # HTTP Room Operations
    # ------------------------------------------------------------------

    def _generate_room_code(self) -> str:
        for _ in range(100):
            code = "".join(secrets.choice(ROOM_CODE_ALPHABET) for _ in range(ROOM_CODE_LENGTH))
            if code not in self.rooms:
                return code
        raise RoomError(503, "Unable to allocate a unique room code.")

    def _pick_avatar_id(self, room: Room) -> int:
        used = {p.avatar_id for p in room.players.values()}
        available = [i for i in range(AVATAR_COUNT) if i not in used]
        if available:
            return random.choice(available)
        return random.randrange(AVATAR_COUNT)

    async def create_room(self, player_name: str) -> RoomJoinResponse:
        """Create a new room in LOBBY and register the creator as host."""
        name = _validate_player_name(player_name)
        room_code = self._generate_room_code()
        room = Room(room_code=room_code, empty_since=time.monotonic())
        player = Player(
            id=str(uuid.uuid4()),
            name=name,
            avatar_id=self._pick_avatar_id(room),
            joined_seq=room.next_joined_seq,
            is_host=True,
        )
        room.next_joined_seq += 1
        room.players[player.id] = player
        self.rooms[room_code] = room
        self._schedule_disconnect_timer(room, player)
        return RoomJoinResponse(room_code=room_code, player_id=player.id)

    async def join_room(self, room_code: str, player_name: str) -> RoomJoinResponse:
        """Join an existing LOBBY room."""
        code = room_code.strip().upper()
        room = self.rooms.get(code)
        if room is None:
            raise RoomError(404, "Room not found.")

        async with room.lock:
            if self.rooms.get(code) is not room:
                raise RoomError(404, "Room not found.")
            if room.phase != Phase.LOBBY:
                raise RoomError(400, "Game has already started.")
            if len(room.players) >= MAX_PLAYERS:
                raise RoomError(400, "Room is full.")

            name = _validate_player_name(player_name)
            if any(p.name.lower() == name.lower() for p in room.players.values()):
                raise RoomError(400, "A player with that name is already in the room.")

            player = Player(
                id=str(uuid.uuid4()),
                name=name,
                avatar_id=self._pick_avatar_id(room),
                joined_seq=room.next_joined_seq,
                is_host=not room.players,
            )
            room.next_joined_seq += 1
            room.players[player.id] = player
            self._schedule_disconnect_timer(room, player)
            await self._broadcast_state_sync(room)
            return RoomJoinResponse(room_code=code, player_id=player.id)

    # ------------------------------------------------------------------
    # WebSocket Lifecycle
    # ------------------------------------------------------------------

    async def handle_websocket(self, websocket: WebSocket, room_code: str, player_id: str) -> None:
        """Accept and serve a player's WebSocket connection."""
        code = room_code.strip().upper()
        room = self.rooms.get(code)
        player = room.players.get(player_id) if room is not None else None

        if room is None or player is None or player.has_permanently_left:
            await websocket.accept()
            await self._safe_close(websocket, CLOSE_CODE_STALE_SESSION, "Invalid or expired session")
            return

        await websocket.accept()
        conn_id = str(uuid.uuid4())
        old_ws: Optional[WebSocket] = None

        async with room.lock:
            current_room = self.rooms.get(code)
            player = current_room.players.get(player_id) if current_room is not None else None
            if current_room is not room or player is None or player.has_permanently_left:
                await self._safe_close(websocket, CLOSE_CODE_STALE_SESSION, "Invalid or expired session")
                return

            self._cancel_player_disconnect_timer(player)
            if player.websocket is not None and player.websocket is not websocket:
                old_ws = player.websocket

            player.websocket = websocket
            player.conn_id = conn_id
            was_connected = player.is_connected
            player.is_connected = True
            room.empty_since = None

            await self._send_state_sync_to_player(room, player)
            if (
                room.phase == Phase.NIGHT
                and player.is_alive
                and player.role == Role.DETECTIVE
                and room.current_detective_result is not None
            ):
                await self._send_to_player(player, room.current_detective_result)

            if not was_connected:
                await self._broadcast_state_sync(room, exclude_player_id=player.id)

        if old_ws is not None:
            await self._safe_close(old_ws, 4409, "Superseded by new connection")

        try:
            # Leaving or replacing this connection clears its ownership.
            while player.conn_id == conn_id:
                raw_text = await websocket.receive_text()
                await self._handle_raw_message(code, player_id, conn_id, raw_text)
        except WebSocketDisconnect:
            pass
        except Exception:
            logger.exception("Unexpected WebSocket error for room=%s player=%s", code, player_id)
        finally:
            await self._handle_disconnect(code, player_id, conn_id)

    async def _handle_disconnect(self, room_code: str, player_id: str, conn_id: str) -> None:
        room = self.rooms.get(room_code)
        if room is None:
            return

        async with room.lock:
            if self.rooms.get(room_code) is not room:
                return
            player = room.players.get(player_id)
            if player is None or player.conn_id != conn_id:
                return

            player.websocket = None
            player.conn_id = None
            if player.has_permanently_left:
                return

            player.is_connected = False
            self._update_empty_since(room)
            self._schedule_disconnect_timer(room, player)
            await self._broadcast_state_sync(room)

    def _schedule_disconnect_timer(self, room: Room, player: Player) -> None:
        self._cancel_player_disconnect_timer(player)
        room_code = room.room_code
        player_id = player.id

        async def _timeout() -> None:
            try:
                await asyncio.sleep(DISCONNECT_GRACE_SECONDS)
            except asyncio.CancelledError:
                return
            target_room = self.rooms.get(room_code)
            if target_room is None:
                return
            async with target_room.lock:
                if self.rooms.get(room_code) is not target_room:
                    return
                target_player = target_room.players.get(player_id)
                if (
                    target_player is None
                    or target_player.is_connected
                    or target_player.has_permanently_left
                ):
                    return
                target_player.disconnect_task = None
                await self._execute_permanent_departure(
                    target_room,
                    target_player,
                    reason="disconnected",
                )

        player.disconnect_task = asyncio.create_task(_timeout())

    # ------------------------------------------------------------------
    # Client Message Dispatch
    # ------------------------------------------------------------------

    async def _handle_raw_message(
        self,
        room_code: str,
        player_id: str,
        conn_id: str,
        raw_text: str,
    ) -> None:
        import json

        try:
            data = json.loads(raw_text)
        except Exception:
            await self._send_error_by_id(room_code, player_id, conn_id, "Invalid JSON payload.")
            return

        if not isinstance(data, dict) or not isinstance(data.get("type"), str):
            await self._send_error_by_id(room_code, player_id, conn_id, "Message must be a JSON object with a type.")
            return

        room = self.rooms.get(room_code)
        if room is None:
            return

        async with room.lock:
            if self.rooms.get(room_code) is not room:
                return
            player = room.players.get(player_id)
            if player is None or player.conn_id != conn_id or player.has_permanently_left:
                return

            msg_type = data["type"]
            if msg_type == "START_GAME":
                await self._on_start_game(room, player)
            elif msg_type == "KICK_PLAYER":
                await self._on_kick_player(room, player, data)
            elif msg_type == "PLAYER_READY":
                await self._on_player_ready(room, player, data)
            elif msg_type == "NIGHT_ACTION":
                await self._on_night_action(room, player, data)
            elif msg_type == "CAST_VOTE":
                await self._on_cast_vote(room, player, data)
            elif msg_type == "LEAVE_GAME":
                await self._execute_permanent_departure(room, player, reason="left")
            elif msg_type == "PLAY_AGAIN":
                await self._on_play_again(room, player)
            else:
                await self._send_error(player, f"Unknown message type: {msg_type}")

    async def _send_error_by_id(
        self,
        room_code: str,
        player_id: str,
        conn_id: str,
        message: str,
    ) -> None:
        room = self.rooms.get(room_code)
        if room is None:
            return
        async with room.lock:
            player = room.players.get(player_id)
            if player is not None and player.conn_id == conn_id:
                await self._send_error(player, message)

    def _validate_echoed_phase_id(self, room: Room, data: dict[str, Any]) -> bool:
        if "phase_id" not in data:
            return True
        req_phase_id = data.get("phase_id")
        if isinstance(req_phase_id, bool) or not isinstance(req_phase_id, int):
            return False
        return req_phase_id == room.phase_id

    async def _on_start_game(self, room: Room, player: Player) -> None:
        if room.phase != Phase.LOBBY:
            await self._send_error(player, "Game has already started.")
            return
        if not player.is_host:
            await self._send_error(player, "Only the host can start the game.")
            return

        connected_players = [p for p in room.players.values() if p.is_connected]
        if len(connected_players) < MIN_PLAYERS:
            await self._send_error(player, f"Need at least {MIN_PLAYERS} connected players to start.")
            return
        if len(connected_players) > MAX_PLAYERS:
            await self._send_error(player, f"Cannot start with more than {MAX_PLAYERS} players.")
            return

        # Prune unconnected lobby seats so roles are assigned to the connected roster only.
        for pid in list(room.players.keys()):
            candidate = room.players[pid]
            if not candidate.is_connected:
                self._cancel_player_disconnect_timer(candidate)
                del room.players[pid]

        roles = [Role.MAFIA, Role.DOCTOR, Role.DETECTIVE] + [Role.TOWN] * (len(connected_players) - 3)
        random.shuffle(roles)
        for p, assigned_role in zip(connected_players, roles):
            p.role = assigned_role
            p.is_alive = True

        room.round = 0
        room.ready_players.clear()
        room.night_submitted.clear()
        room.mafia_target = None
        room.doctor_target = None
        room.detective_target = None
        room.detective_submitted_at = None
        room.current_detective_result = None
        room.night_lights = {}
        room.day_votes = {}
        room.revote_candidates = []
        room.revote_reason = None
        room.last_event = None
        room.game_over = None
        room.activity_log = [
            ActivityLogEntry(
                round=0,
                phase=Phase.ROLE_REVEAL.value,
                message="Game started. Roles have been assigned.",
            )
        ]

        await self._transition_phase(room, Phase.ROLE_REVEAL, duration=ROLE_REVEAL_SECONDS)
        await self._broadcast_state_sync(room)

    async def _on_kick_player(self, room: Room, player: Player, data: dict[str, Any]) -> None:
        if room.phase != Phase.LOBBY:
            await self._send_error(player, "Players can only be removed in the lobby.")
            return
        if not player.is_host:
            await self._send_error(player, "Only the host can remove players.")
            return

        target_id = data.get("target_id")
        if not isinstance(target_id, str) or not target_id:
            await self._send_error(player, "Missing target_id.")
            return
        if target_id == player.id:
            await self._send_error(player, "You cannot remove yourself.")
            return

        target = room.players.get(target_id)
        if target is None:
            await self._send_error(player, "Player not found.")
            return

        self._cancel_player_disconnect_timer(target)
        target_ws = target.websocket
        target.websocket = None
        target.conn_id = None
        target.is_connected = False
        del room.players[target_id]
        self._update_empty_since(room)

        if target_ws is not None:
            await self._safe_send(target_ws, {"type": "REMOVED"})
            await self._safe_close(target_ws, 1000, "Removed by host")

        await self._broadcast_state_sync(room)

    async def _on_player_ready(self, room: Room, player: Player, data: dict[str, Any]) -> None:
        if not self._validate_echoed_phase_id(room, data):
            await self._send_error(player, "Stale action for an expired phase.")
            return
        if room.phase != Phase.ROLE_REVEAL:
            await self._send_error(player, "Ready is only available during role reveal.")
            return
        if not player.is_alive:
            await self._send_error(player, "Only living players can mark ready.")
            return

        if player.id not in room.ready_players:
            room.ready_players.add(player.id)

        living_ids = {p.id for p in room.players.values() if p.is_alive}
        if living_ids and living_ids.issubset(room.ready_players):
            await self._start_intro(room)
        else:
            await self._send_state_sync_to_player(room, player)

    async def _on_night_action(self, room: Room, player: Player, data: dict[str, Any]) -> None:
        if not self._validate_echoed_phase_id(room, data):
            await self._send_error(player, "Stale action for an expired phase.")
            return
        if room.phase != Phase.NIGHT:
            await self._send_error(player, "Night actions are only valid during the night.")
            return
        if not player.is_alive:
            await self._send_error(player, "Eliminated players cannot act at night.")
            return
        if player.role not in SPECIAL_ROLES:
            await self._send_error(player, "Your role has no night action.")
            return
        if player.id in room.night_submitted:
            await self._send_error(player, "Your night action is already locked in.")
            return

        target_id = data.get("target_id")
        if not isinstance(target_id, str) or not target_id:
            await self._send_error(player, "Missing target_id.")
            return
        target = room.players.get(target_id)
        if target is None or not target.is_alive:
            await self._send_error(player, "Target must be a living player.")
            return

        if player.role == Role.MAFIA:
            if target.role == Role.MAFIA or target.id == player.id:
                await self._send_error(player, "Mafia must choose a living non-Mafia player.")
                return
            room.mafia_target = target.id
        elif player.role == Role.DOCTOR:
            room.doctor_target = target.id
        elif player.role == Role.DETECTIVE:
            if target.id == player.id:
                await self._send_error(player, "Detective cannot investigate themselves.")
                return
            room.detective_target = target.id
            room.detective_submitted_at = time.monotonic()
            room.current_detective_result = {
                "type": "DETECTIVE_RESULT",
                "phase_id": room.phase_id,
                "round": room.round,
                "target_id": target.id,
                "target_name": target.name,
                "is_mafia": target.role == Role.MAFIA,
            }

        room.night_submitted.add(player.id)

        # Acknowledge only the acting player (no public sync on secret submission).
        await self._send_state_sync_to_player(room, player)
        if player.role == Role.DETECTIVE and room.current_detective_result is not None:
            await self._send_to_player(player, room.current_detective_result)

        # Schedule delayed extinguishing of this role's public light.
        self._schedule_night_light_dim(room, player.role)

        # Check early night resolution conditions.
        await self._maybe_schedule_early_night_resolution(room)

    async def _on_cast_vote(self, room: Room, player: Player, data: dict[str, Any]) -> None:
        if not self._validate_echoed_phase_id(room, data):
            await self._send_error(player, "Stale vote for an expired ballot.")
            return
        if room.phase not in (Phase.DAY_VOTE, Phase.REVOTE):
            await self._send_error(player, "Voting is not active in this phase.")
            return
        if not player.is_alive:
            await self._send_error(player, "Eliminated players cannot vote.")
            return

        target_id = data.get("target_id")
        if not isinstance(target_id, str) or not target_id:
            await self._send_error(player, "Missing target_id.")
            return
        target = room.players.get(target_id)
        if target is None or not target.is_alive:
            await self._send_error(player, "Target must be a living player.")
            return
        if target.id == player.id:
            await self._send_error(player, "You cannot vote for yourself.")
            return
        if room.phase == Phase.REVOTE and target.id not in room.revote_candidates:
            await self._send_error(player, "You can only vote for an eligible revote candidate.")
            return

        room.day_votes[player.id] = target.id

        living_ids = {p.id for p in room.players.values() if p.is_alive}
        if living_ids and living_ids.issubset(room.day_votes.keys()):
            await self._resolve_ballot(room)
        else:
            await self._broadcast_state_sync(room)

    async def _on_play_again(self, room: Room, player: Player) -> None:
        if room.phase != Phase.GAME_OVER:
            await self._send_error(player, "Play Again is only available after the game ends.")
            return
        if not player.is_host:
            await self._send_error(player, "Only the host can restart the room.")
            return

        self._cancel_all_room_timers(room)

        # Remove players who permanently left; retain active/grace-period seats.
        for pid in list(room.players.keys()):
            if room.players[pid].has_permanently_left:
                self._cancel_player_disconnect_timer(room.players[pid])
                del room.players[pid]

        for p in room.players.values():
            p.role = None
            p.is_alive = True

        room.phase = Phase.LOBBY
        room.round = 0
        room.phase_id += 1
        room.phase_ends_at = None
        room.phase_deadline_monotonic = None
        room.ready_players.clear()
        room.night_started_at = None
        room.night_submitted.clear()
        room.mafia_target = None
        room.doctor_target = None
        room.detective_target = None
        room.detective_submitted_at = None
        room.current_detective_result = None
        room.night_lights = {}
        room.day_votes = {}
        room.revote_candidates = []
        room.revote_reason = None
        room.last_event = None
        room.game_over = None
        room.activity_log = []

        await self._broadcast_state_sync(room)

    # ------------------------------------------------------------------
    # State Machine Transitions & Timers
    # ------------------------------------------------------------------

    async def _transition_phase(self, room: Room, next_phase: Phase, duration: Optional[int]) -> int:
        """Advance phase_id, cancel phase timers, set deadlines, and start phase timer."""
        self._cancel_phase_timers(room)
        room.phase = next_phase
        room.phase_id += 1
        current_phase_id = room.phase_id

        if duration is not None:
            now_wall = int(time.time())
            now_mono = time.monotonic()
            room.phase_ends_at = now_wall + duration
            room.phase_deadline_monotonic = now_mono + duration
            room.phase_timer_task = asyncio.create_task(
                self._phase_timeout_worker(room.room_code, current_phase_id, float(duration))
            )
        else:
            room.phase_ends_at = None
            room.phase_deadline_monotonic = None

        return current_phase_id

    async def _phase_timeout_worker(self, room_code: str, expected_phase_id: int, delay: float) -> None:
        try:
            await asyncio.sleep(delay)
        except asyncio.CancelledError:
            return

        room = self.rooms.get(room_code)
        if room is None:
            return

        async with room.lock:
            if self.rooms.get(room_code) is not room or room.phase_id != expected_phase_id:
                return
            room.phase_timer_task = None
            if room.phase == Phase.ROLE_REVEAL:
                await self._start_intro(room)
            elif room.phase == Phase.INTRO:
                await self._start_night(room, next_round=1)
            elif room.phase == Phase.NIGHT:
                await self._resolve_night(room)
            elif room.phase in (Phase.DAY_VOTE, Phase.REVOTE):
                await self._resolve_ballot(room)

    async def _start_intro(self, room: Room) -> None:
        room.ready_players.clear()
        room.round = 0
        await self._transition_phase(room, Phase.INTRO, duration=INTRO_SECONDS)
        await self._broadcast_state_sync(room)

    async def _start_night(self, room: Room, next_round: int) -> None:
        room.round = next_round
        room.night_started_at = time.monotonic()
        room.night_submitted.clear()
        room.mafia_target = None
        room.doctor_target = None
        room.detective_target = None
        room.detective_submitted_at = None
        room.current_detective_result = None
        room.day_votes = {}
        room.revote_candidates = []
        room.revote_reason = None
        room.night_lights = {
            role.value: any(p.is_alive and p.role == role for p in room.players.values())
            for role in SPECIAL_ROLES
        }
        self._append_log(room, f"Night {room.round} has fallen.", phase=Phase.NIGHT)
        await self._transition_phase(room, Phase.NIGHT, duration=NIGHT_SECONDS)
        await self._broadcast_state_sync(room)

    def _schedule_night_light_dim(self, room: Room, role: Role) -> None:
        role_key = role.value
        existing = room.light_tasks.pop(role_key, None)
        if existing is not None and not existing.done():
            existing.cancel()

        room_code = room.room_code
        expected_phase_id = room.phase_id
        delay = random.uniform(NIGHT_LIGHT_MIN_DELAY, NIGHT_LIGHT_MAX_DELAY)

        async def _dim_worker() -> None:
            try:
                await asyncio.sleep(delay)
            except asyncio.CancelledError:
                return
            target_room = self.rooms.get(room_code)
            if target_room is None:
                return
            async with target_room.lock:
                if (
                    self.rooms.get(room_code) is not target_room
                    or target_room.phase != Phase.NIGHT
                    or target_room.phase_id != expected_phase_id
                ):
                    return
                target_room.light_tasks.pop(role_key, None)
                if target_room.night_lights.get(role_key):
                    target_room.night_lights[role_key] = False
                    await self._broadcast_state_sync(target_room)

        room.light_tasks[role_key] = asyncio.create_task(_dim_worker())

    async def _maybe_schedule_early_night_resolution(self, room: Room) -> None:
        if room.phase != Phase.NIGHT:
            return

        required_actor_ids = {
            p.id
            for p in room.players.values()
            if p.is_alive and p.role in SPECIAL_ROLES
        }
        if not required_actor_ids.issubset(room.night_submitted):
            return

        if room.early_night_task is not None and not room.early_night_task.done():
            room.early_night_task.cancel()
            room.early_night_task = None

        now_mono = time.monotonic()
        night_start = room.night_started_at if room.night_started_at is not None else now_mono
        min_night_time = night_start + NIGHT_MIN_EARLY_SECONDS

        detective_alive = any(p.is_alive and p.role == Role.DETECTIVE for p in room.players.values())
        detective_read_time = (
            room.detective_submitted_at + DETECTIVE_READ_SECONDS
            if detective_alive and room.detective_submitted_at is not None
            else 0.0
        )

        deadline = room.phase_deadline_monotonic if room.phase_deadline_monotonic is not None else (night_start + NIGHT_SECONDS)
        resolve_at = min(deadline, max(min_night_time, detective_read_time))
        delay = resolve_at - now_mono

        if delay <= 0:
            await self._resolve_night(room)
            return

        room_code = room.room_code
        expected_phase_id = room.phase_id

        async def _early_resolve() -> None:
            try:
                await asyncio.sleep(delay)
            except asyncio.CancelledError:
                return
            target_room = self.rooms.get(room_code)
            if target_room is None:
                return
            async with target_room.lock:
                if (
                    self.rooms.get(room_code) is not target_room
                    or target_room.phase != Phase.NIGHT
                    or target_room.phase_id != expected_phase_id
                ):
                    return
                target_room.early_night_task = None
                await self._resolve_night(target_room)

        room.early_night_task = asyncio.create_task(_early_resolve())

    async def _resolve_night(self, room: Room) -> None:
        self._cancel_phase_timers(room)

        victim: Optional[Player] = None
        if room.mafia_target is not None and room.mafia_target != room.doctor_target:
            candidate = room.players.get(room.mafia_target)
            if candidate is not None and candidate.is_alive:
                victim = candidate

        # Clear transient night state before checking win or entering day.
        room.night_lights = {}
        room.night_submitted.clear()
        room.mafia_target = None
        room.doctor_target = None
        room.detective_target = None
        room.detective_submitted_at = None
        room.current_detective_result = None
        room.night_started_at = None

        if victim is not None:
            victim.is_alive = False
            msg = f"{victim.name} was eliminated in the night. They were {_role_article(victim.role)}."
            room.last_event = {
                "message": msg,
                "eliminated_id": victim.id,
                "eliminated_role": victim.role.value if victim.role else None,
            }
            self._append_log(room, msg, phase=Phase.NIGHT)
        else:
            msg = "No one died last night."
            room.last_event = {
                "message": msg,
                "eliminated_id": None,
                "eliminated_role": None,
            }
            self._append_log(room, msg, phase=Phase.NIGHT)

        if await self._check_and_handle_win(room):
            return

        await self._start_day_vote(room)

    async def _start_day_vote(self, room: Room) -> None:
        room.day_votes = {}
        room.revote_candidates = []
        room.revote_reason = None
        await self._transition_phase(room, Phase.DAY_VOTE, duration=DAY_VOTE_SECONDS)
        await self._broadcast_state_sync(room)

    async def _resolve_ballot(self, room: Room) -> None:
        self._cancel_phase_timers(room)

        # Keep only valid votes from living voters for living eligible targets.
        valid_voters = {p.id for p in room.players.values() if p.is_alive}
        if room.phase == Phase.REVOTE:
            valid_targets = {
                pid for pid in room.revote_candidates
                if pid in room.players and room.players[pid].is_alive
            }
        else:
            valid_targets = set(valid_voters)

        cleaned_votes = {
            voter_id: target_id
            for voter_id, target_id in room.day_votes.items()
            if voter_id in valid_voters and target_id in valid_targets and voter_id != target_id
        }

        if not cleaned_votes:
            if room.phase == Phase.REVOTE:
                candidates = [
                    p.id for p in room.players.values()
                    if p.is_alive and p.id in valid_targets
                ]
                if not candidates:
                    candidates = [p.id for p in room.players.values() if p.is_alive]
            else:
                candidates = [p.id for p in room.players.values() if p.is_alive]

            room.day_votes = {}
            room.revote_candidates = candidates
            room.revote_reason = RevoteReason.NO_VOTES.value
            room.last_event = None
            self._append_log(room, "No votes were cast. Starting a revote.", phase=room.phase)
            await self._transition_phase(room, Phase.REVOTE, duration=REVOTE_SECONDS)
            await self._broadcast_state_sync(room)
            return

        counts = Counter(cleaned_votes.values())
        max_votes = max(counts.values())
        leaders = [pid for pid, count in counts.items() if count == max_votes]

        if len(leaders) == 1:
            victim = room.players[leaders[0]]
            victim.is_alive = False
            msg = f"{victim.name} was voted out. They were {_role_article(victim.role)}."
            room.last_event = {
                "message": msg,
                "eliminated_id": victim.id,
                "eliminated_role": victim.role.value if victim.role else None,
            }
            self._append_log(room, msg, phase=room.phase)
            room.day_votes = {}
            room.revote_candidates = []
            room.revote_reason = None

            if await self._check_and_handle_win(room, mafia_out_reason="The Mafia was voted out."):
                return

            await self._start_night(room, next_round=room.round + 1)
            return

        # Tie -> narrow revote pool to tied leaders (preserving roster order).
        tied_candidates = [p.id for p in room.players.values() if p.id in leaders]
        names = ", ".join(room.players[pid].name for pid in tied_candidates)
        room.day_votes = {}
        room.revote_candidates = tied_candidates
        room.revote_reason = RevoteReason.TIE.value
        room.last_event = None
        self._append_log(room, f"Tie! Revote between: {names}.", phase=room.phase)
        await self._transition_phase(room, Phase.REVOTE, duration=REVOTE_SECONDS)
        await self._broadcast_state_sync(room)

    # ------------------------------------------------------------------
    # Win Conditions & Departures
    # ------------------------------------------------------------------

    async def _check_and_handle_win(
        self,
        room: Room,
        mafia_out_reason: str = "The Mafia was eliminated.",
    ) -> bool:
        living_players = [p for p in room.players.values() if p.is_alive]
        living_mafia = sum(1 for p in living_players if p.role == Role.MAFIA)
        living_town = sum(1 for p in living_players if p.role != Role.MAFIA)

        if living_mafia == 0:
            await self._end_game(room, Winner.TOWN, mafia_out_reason)
            return True
        if living_mafia >= living_town:
            await self._end_game(room, Winner.MAFIA, "The Mafia reached parity with the Town.")
            return True
        return False

    async def _end_game(self, room: Room, winner: Winner, reason: str) -> None:
        self._cancel_all_room_timers(room)
        room.phase = Phase.GAME_OVER
        room.phase_id += 1
        room.phase_ends_at = None
        room.phase_deadline_monotonic = None
        room.day_votes = {}
        room.revote_candidates = []
        room.revote_reason = None
        room.night_lights = {}
        room.night_submitted.clear()
        room.mafia_target = None
        room.doctor_target = None
        room.detective_target = None
        room.detective_submitted_at = None
        room.current_detective_result = None
        room.game_over = {"winner": winner.value, "reason": reason}
        team_label = "Town" if winner == Winner.TOWN else "Mafia"
        self._append_log(room, f"{team_label} wins! {reason}", phase=Phase.GAME_OVER)
        await self._broadcast_state_sync(room)

    async def _execute_permanent_departure(self, room: Room, player: Player, reason: str) -> None:
        self._cancel_player_disconnect_timer(player)
        ws = player.websocket
        player.websocket = None
        player.conn_id = None
        player.is_connected = False

        if ws is not None:
            await self._safe_close(ws, 1000, "Left the game")

        if room.phase == Phase.LOBBY:
            self._reassign_host_if_needed(room, player)
            room.players.pop(player.id, None)
            self._update_empty_since(room)
            await self._broadcast_state_sync(room)
            return

        if room.phase == Phase.GAME_OVER:
            player.has_permanently_left = True
            self._reassign_host_if_needed(room, player)
            self._update_empty_since(room)
            await self._broadcast_state_sync(room)
            return

        # Active game departure
        player.has_permanently_left = True
        was_alive = player.is_alive
        self._reassign_host_if_needed(room, player)
        self._update_empty_since(room)

        if not was_alive:
            self._append_log(room, f"{player.name} left the game.")
            await self._broadcast_state_sync(room)
            return

        player.is_alive = False
        verb = "left the game" if reason == "left" else "disconnected and left the game"
        msg = f"{player.name} {verb}. They were {_role_article(player.role)}."
        room.last_event = {
            "message": msg,
            "eliminated_id": player.id,
            "eliminated_role": player.role.value if player.role else None,
        }
        self._append_log(room, msg)

        if player.role == Role.MAFIA:
            await self._end_game(room, Winner.TOWN, "The Mafia left the game.")
            return

        if await self._check_and_handle_win(room, mafia_out_reason="The Mafia left the game."):
            return

        if room.phase == Phase.ROLE_REVEAL:
            room.ready_players.discard(player.id)
            living_ids = {p.id for p in room.players.values() if p.is_alive}
            if living_ids and living_ids.issubset(room.ready_players):
                await self._start_intro(room)
                return

        elif room.phase == Phase.NIGHT:
            room.night_submitted.discard(player.id)
            if player.role == Role.MAFIA:
                room.mafia_target = None
            elif player.role == Role.DOCTOR:
                room.doctor_target = None
            elif player.role == Role.DETECTIVE:
                room.detective_target = None
                room.detective_submitted_at = None
                room.current_detective_result = None

            if room.mafia_target == player.id:
                room.mafia_target = None
            if room.doctor_target == player.id:
                room.doctor_target = None
            if room.detective_target == player.id:
                room.detective_target = None
                room.current_detective_result = None

            if player.role in SPECIAL_ROLES:
                role_key = player.role.value
                room.night_lights[role_key] = False
                light_task = room.light_tasks.pop(role_key, None)
                if light_task is not None and not light_task.done():
                    light_task.cancel()

            await self._maybe_schedule_early_night_resolution(room)
            if room.phase != Phase.NIGHT:
                return

        elif room.phase == Phase.REVOTE and player.id in room.revote_candidates:
            self._append_log(room, "A revote candidate left. Restarting Day Vote.")
            await self._start_day_vote(room)
            return

        elif room.phase in (Phase.DAY_VOTE, Phase.REVOTE):
            room.day_votes = {
                voter_id: target_id
                for voter_id, target_id in room.day_votes.items()
                if voter_id != player.id and target_id != player.id
            }
            living_ids = {p.id for p in room.players.values() if p.is_alive}
            if living_ids and living_ids.issubset(room.day_votes.keys()):
                await self._resolve_ballot(room)
                return

        await self._broadcast_state_sync(room)

    def _reassign_host_if_needed(self, room: Room, departing_player: Player) -> None:
        if not departing_player.is_host:
            return
        departing_player.is_host = False

        candidates = [
            p
            for p in room.players.values()
            if p.id != departing_player.id and not p.has_permanently_left
        ]
        connected_candidates = [p for p in candidates if p.is_connected]
        pool = connected_candidates if connected_candidates else candidates
        if pool:
            longest_standing = min(pool, key=lambda p: p.joined_seq)
            longest_standing.is_host = True

    # ------------------------------------------------------------------
    # Personalized STATE_SYNC & Messaging
    # ------------------------------------------------------------------

    def _has_submitted(self, room: Room, player: Player) -> bool:
        if not player.is_alive:
            return False
        if room.phase == Phase.ROLE_REVEAL:
            return player.id in room.ready_players
        if room.phase == Phase.NIGHT:
            return player.id in room.night_submitted
        if room.phase in (Phase.DAY_VOTE, Phase.REVOTE):
            return player.id in room.day_votes
        return False

    def build_state_sync(self, room: Room, viewer: Player) -> dict[str, Any]:
        """Build a strict per-player STATE_SYNC payload without leaking secrets."""
        show_all_roles = room.phase == Phase.GAME_OVER
        players_payload = [
            {
                "id": p.id,
                "name": p.name,
                "avatar_id": p.avatar_id,
                "is_alive": p.is_alive,
                "is_connected": p.is_connected,
                "is_host": p.is_host,
                "revealed_role": (
                    p.role.value
                    if (p.role is not None and (show_all_roles or not p.is_alive))
                    else None
                ),
            }
            for p in room.players.values()
        ]

        payload: dict[str, Any] = {
            "type": "STATE_SYNC",
            "room_code": room.room_code,
            "phase": room.phase.value,
            "phase_id": room.phase_id,
            "round": room.round,
            "server_time": int(time.time()),
            "phase_ends_at": room.phase_ends_at,
            "me": {
                "id": viewer.id,
                "name": viewer.name,
                "avatar_id": viewer.avatar_id,
                "role": viewer.role.value if viewer.role is not None else None,
                "is_alive": viewer.is_alive,
                "is_host": viewer.is_host,
                "has_submitted": self._has_submitted(room, viewer),
            },
            "players": players_payload,
            "last_event": room.last_event,
            "day_votes": dict(room.day_votes),
            "revote_candidates": list(room.revote_candidates),
            "revote_reason": room.revote_reason,
            "game_over": room.game_over,
            "activity_log": [entry.to_dict() for entry in room.activity_log],
        }

        if room.phase == Phase.NIGHT:
            payload["night_lights"] = dict(room.night_lights)

        return payload

    async def _send_state_sync_to_player(self, room: Room, player: Player) -> None:
        if not player.is_connected or player.websocket is None:
            return
        await self._send_to_player(player, self.build_state_sync(room, player))

    async def _broadcast_state_sync(
        self,
        room: Room,
        exclude_player_id: Optional[str] = None,
    ) -> None:
        targets = [
            p
            for p in room.players.values()
            if p.is_connected and p.websocket is not None and p.id != exclude_player_id
        ]
        if not targets:
            return
        await asyncio.gather(
            *(self._send_to_player(p, self.build_state_sync(room, p)) for p in targets),
            return_exceptions=True,
        )

    async def _send_error(self, player: Player, message: str) -> None:
        await self._send_to_player(player, {"type": "ERROR", "message": message})

    async def _send_to_player(self, player: Player, payload: dict[str, Any]) -> None:
        ws = player.websocket
        if ws is None:
            return
        await self._safe_send(ws, payload)

    async def _safe_send(self, websocket: WebSocket, payload: dict[str, Any]) -> None:
        try:
            await asyncio.wait_for(websocket.send_json(payload), timeout=WS_SEND_TIMEOUT_SECONDS)
        except Exception:
            pass

    async def _safe_close(self, websocket: WebSocket, code: int, reason: str) -> None:
        try:
            await asyncio.wait_for(websocket.close(code=code, reason=reason), timeout=WS_SEND_TIMEOUT_SECONDS)
        except Exception:
            pass

    # ------------------------------------------------------------------
    # Helpers & Room Cleanup
    # ------------------------------------------------------------------

    def _append_log(
        self,
        room: Room,
        message: str,
        phase: Optional[Phase] = None,
    ) -> None:
        target_phase = phase if phase is not None else room.phase
        room.activity_log.append(
            ActivityLogEntry(
                round=room.round,
                phase=target_phase.value,
                message=message,
            )
        )

    def _update_empty_since(self, room: Room) -> None:
        if any(p.is_connected for p in room.players.values()):
            room.empty_since = None
        elif room.empty_since is None:
            room.empty_since = time.monotonic()

    def _cancel_player_disconnect_timer(self, player: Player) -> None:
        if player.disconnect_task is not None and not player.disconnect_task.done():
            player.disconnect_task.cancel()
        player.disconnect_task = None

    def _cancel_phase_timers(self, room: Room) -> None:
        if room.phase_timer_task is not None and not room.phase_timer_task.done():
            room.phase_timer_task.cancel()
        room.phase_timer_task = None

        if room.early_night_task is not None and not room.early_night_task.done():
            room.early_night_task.cancel()
        room.early_night_task = None

        for task in room.light_tasks.values():
            if not task.done():
                task.cancel()
        room.light_tasks.clear()

    def _cancel_all_room_timers(self, room: Room) -> None:
        self._cancel_phase_timers(room)

    async def _cleanup_loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(ROOM_CLEANUP_INTERVAL_SECONDS)
                await self.cleanup_idle_rooms()
            except asyncio.CancelledError:
                return
            except Exception:
                logger.exception("Error during idle room cleanup")

    async def cleanup_idle_rooms(self) -> int:
        """Delete rooms with 0 connected players for longer than 10 minutes."""
        now = time.monotonic()
        removed = 0
        for code in list(self.rooms.keys()):
            room = self.rooms.get(code)
            if room is None:
                continue
            async with room.lock:
                if self.rooms.get(code) is not room:
                    continue
                if any(p.is_connected for p in room.players.values()):
                    room.empty_since = None
                    continue
                if (
                    room.empty_since is not None
                    and (now - room.empty_since) >= ROOM_IDLE_CLEANUP_SECONDS
                ):
                    self._cancel_all_room_timers(room)
                    for player in room.players.values():
                        self._cancel_player_disconnect_timer(player)
                    self.rooms.pop(code, None)
                    removed += 1
        return removed
