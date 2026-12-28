from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Optional

from pydantic import BaseModel


class Role(str, Enum):
    """Player roles assigned at game start."""

    MAFIA = "MAFIA"
    DOCTOR = "DOCTOR"
    DETECTIVE = "DETECTIVE"
    TOWN = "TOWN"


class Phase(str, Enum):
    """Game state machine phases."""

    LOBBY = "LOBBY"
    ROLE_REVEAL = "ROLE_REVEAL"
    INTRO = "INTRO"
    NIGHT = "NIGHT"
    DAY_VOTE = "DAY_VOTE"
    REVOTE = "REVOTE"
    GAME_OVER = "GAME_OVER"


class RevoteReason(str, Enum):
    """Reason a ballot escalated to a revote."""

    TIE = "TIE"
    NO_VOTES = "NO_VOTES"


class Winner(str, Enum):
    """Winning team."""

    TOWN = "TOWN"
    MAFIA = "MAFIA"


class CreateRoomRequest(BaseModel):
    """HTTP request body for creating a new game room."""

    player_name: str


class JoinRoomRequest(BaseModel):
    """HTTP request body for joining an existing game room."""

    player_name: str


class RoomJoinResponse(BaseModel):
    """HTTP response returned when creating or joining a room."""

    room_code: str
    player_id: str


@dataclass(slots=True)
class ActivityLogEntry:
    """Public activity log item included in STATE_SYNC payloads."""

    round: int
    phase: str
    message: str

    def to_dict(self) -> dict[str, Any]:
        """Serialize entry for JSON transmission."""
        return {
            "round": self.round,
            "phase": self.phase,
            "message": self.message,
        }


@dataclass
class Player:
    """In-memory state for a single participant in a room."""

    id: str
    name: str
    avatar_id: int
    joined_seq: int
    role: Optional[Role] = None
    is_alive: bool = True
    is_connected: bool = False
    is_host: bool = False
    has_permanently_left: bool = False
    websocket: Optional[Any] = None
    conn_id: Optional[str] = None
    disconnect_task: Optional[asyncio.Task[None]] = None


@dataclass
class Room:
    """In-memory state for a single Mafia game room."""

    room_code: str
    phase: Phase = Phase.LOBBY
    round: int = 0
    phase_id: int = 1
    phase_ends_at: Optional[int] = None
    phase_deadline_monotonic: Optional[float] = None
    players: dict[str, Player] = field(default_factory=dict)
    next_joined_seq: int = 0

    # ROLE_REVEAL
    ready_players: set[str] = field(default_factory=set)

    # NIGHT
    night_started_at: Optional[float] = None
    night_submitted: set[str] = field(default_factory=set)
    mafia_target: Optional[str] = None
    doctor_target: Optional[str] = None
    detective_target: Optional[str] = None
    detective_submitted_at: Optional[float] = None
    current_detective_result: Optional[dict[str, Any]] = None
    night_lights: dict[str, bool] = field(default_factory=dict)

    # DAY_VOTE / REVOTE
    day_votes: dict[str, str] = field(default_factory=dict)
    revote_candidates: list[str] = field(default_factory=list)
    revote_reason: Optional[str] = None

    # Public announcements & end state
    last_event: Optional[dict[str, Any]] = None
    game_over: Optional[dict[str, str]] = None
    activity_log: list[ActivityLogEntry] = field(default_factory=list)

    # Lifecycle & concurrency
    empty_since: Optional[float] = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    phase_timer_task: Optional[asyncio.Task[None]] = None
    early_night_task: Optional[asyncio.Task[None]] = None
    light_tasks: dict[str, asyncio.Task[None]] = field(default_factory=dict)
