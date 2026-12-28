# Mafia HTTP and WebSocket protocol

## HTTP Endpoints
| Method | Endpoint | Request Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/` | — | Serves `static/index.html` |
| `POST` | `/api/rooms` | `{ "player_name": "Alex" }` | `{ "room_code": "K7MP", "player_id": "uuid" }` |
| `POST` | `/api/rooms/{room_code}/join` | `{ "player_name": "Sam" }` | `{ "room_code": "K7MP", "player_id": "uuid" }` *(404 if not found, 400 if game already started, 15 seats taken, or duplicate name)* |

## WebSocket Endpoint
`ws(s)://<host>/ws/{room_code}/{player_id}`

## Client → Server Messages
All messages are JSON with a `type` field. Validate phase, sender, role and targets server-side. Only living players can ready, act or vote. Any participant may leave. Host permissions survive elimination.

```json
// LOBBY (Host only)
{ "type": "START_GAME" }
{ "type": "KICK_PLAYER", "target_id": "uuid-of-other-lobby-player" }

// ROLE_REVEAL
{ "type": "PLAYER_READY" }

// NIGHT (Mafia / Doctor / Detective only)
{ "type": "NIGHT_ACTION", "target_id": "uuid-of-target" }

// DAY_VOTE or REVOTE (Living players only)
{ "type": "CAST_VOTE", "target_id": "uuid-of-suspect" }

// ANY PHASE (Voluntary exit)
{ "type": "LEAVE_GAME" }

// GAME_OVER (Host only)
{ "type": "PLAY_AGAIN" }
```

## Server → Client Messages

### 1. `STATE_SYNC` (Per-Player Filtered Broadcast)
**CRITICAL SECURITY RULE:** Never broadcast a single shared room object to all clients. Generate a **personalized payload per player** so secret roles and night actions are never exposed in browser DevTools.

```json
{
  "type": "STATE_SYNC",
  "room_code": "K7MP",
  "phase": "DAY_VOTE",
  "round": 1,
  "phase_ends_at": 1735390000,
  "me": {
    "id": "p1",
    "name": "Alex",
    "role": "DETECTIVE",
    "is_alive": true,
    "is_host": true,
    "has_submitted": false
  },
  "players": [
    {
      "id": "p1",
      "name": "Alex",
      "is_alive": true,
      "is_connected": true,
      "is_host": true,
      "revealed_role": null
    },
    {
      "id": "p2",
      "name": "Sam",
      "is_alive": false,
      "is_connected": true,
      "is_host": false,
      "revealed_role": "TOWN"
    }
  ],
  "last_event": {
    "message": "Sam was eliminated in the night. They were a Townsperson.",
    "eliminated_id": "p2",
    "eliminated_role": "TOWN"
  },
  "day_votes": {
    "p1": "p3",
    "p4": "p3"
  },
  "revote_candidates": [],
  "revote_reason": null,
  "game_over": null
}
```
* `day_votes` maps voter IDs to target IDs for the current ballot only. Clear it when a new ballot begins or voting ends.
* During `REVOTE`, `revote_candidates` lists eligible target IDs and `revote_reason` is `"TIE"` or `"NO_VOTES"` based on the preceding ballot. Otherwise send `[]` and `null`. Include these fields on reconnect so the client can render the ballot without prior events.
* `revealed_role` is `null` for all living players (except during `GAME_OVER`, when every player's role is populated).
* `phase_ends_at` is a Unix timestamp (seconds) so clients render a synchronized countdown timer without clock drift.
* `game_over` is `{ "winner": "TOWN" | "MAFIA", "reason": "..." }` when `phase == "GAME_OVER"`.

### 2. `DETECTIVE_RESULT` (Sent ONLY to the Detective)
Send immediately upon accepting the investigation, only to the Detective. Match the current night by `phase_id`. On reconnect during that night, resend the same result after the private sync. Discard it at phase exit and ignore stale messages. Never send past results.
```json
{
  "type": "DETECTIVE_RESULT",
  "phase_id": 3,
  "round": 1,
  "target_id": "p3",
  "target_name": "Jordan",
  "is_mafia": true
}
```

### 3. `ERROR` (Sent to triggering client)
```json
{
  "type": "ERROR",
  "message": "You cannot vote for yourself."
}
```

## State additions for phones

* Add `avatar_id` to each roster entry and `activity_log` to each sync, ordered oldest first. Each public entry has `round`, `phase`, and `message`. Keep private investigations, action timing and save details out of this log.
* Add a monotonically increasing `phase_id` to each sync, including every new ballot. Echo it on ready, night action and vote requests. Reject stale submissions. The examples above omit these additions.
* Send `{"type":"REMOVED"}` to a kicked lobby player before closing their socket. Reject stale sessions with close code 4403. On either signal clear saved credentials, stop retrying and return home.
* During `INTRO`, use round 0 and the shared 30-second deadline. Reject votes and night actions. The server starts `NIGHT` with round 1.
* During `NIGHT`, include `night_lights` such as `{"MAFIA":true,"DOCTOR":false,"DETECTIVE":true}`. True means visibly lit. On reconnect use the same displayed values as everyone else. Broadcast delayed changes only while the originating phase is current. Omit this field outside night. A secret submission acknowledges only its sender and never triggers a public sync on its own.
