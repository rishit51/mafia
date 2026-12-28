"""Black-box protocol checks. Run with python -m pytest from the project root."""
from contextlib import ExitStack
from pathlib import Path
from xml.etree import ElementTree

from fastapi.testclient import TestClient

from main import app


def test_assets():
    paths = ["town", *[f"avatars/{i}" for i in range(15)],
             *[f"roles/{r}" for r in ("MAFIA", "DOCTOR", "DETECTIVE", "TOWN")]]
    for asset in paths:
        ElementTree.parse(Path("static", asset + ".svg"))
    with TestClient(app) as client:
        for path in ["/", "/static/app.js", "/static/style.css", "/static/town.svg"]:
            assert client.get(path).status_code == 200


def join(client, name, room=None):
    path = f"/api/rooms/{room}/join" if room else "/api/rooms"
    return client.post(path, json={"player_name": name})


def receive(ws, phase=None, kind="STATE_SYNC", until=lambda m: True):
    while True:
        data = ws.receive_json()
        if data["type"] in ("ERROR", "DETECTIVE_RESULT"):
            assert data["type"] == kind, data
        if data["type"] == kind and (phase is None or data["phase"] == phase) and until(data):
            return data


def test_lobby():
    with TestClient(app) as client, ExitStack() as stack:
        assert join(client, "  ").is_error
        host = join(client, "Ada").json()
        code = host["room_code"]
        assert len(code) == 4
        assert join(client, "Ada", code).is_error
        def connect(player):
            return stack.enter_context(client.websocket_connect(f"/ws/{code}/{player['player_id']}"))
        owner = connect(host)
        guest = connect(join(client, "Ben", code).json())
        state = receive(guest, "LOBBY")
        guest.send_json({"type": "START_GAME", "phase_id": state["phase_id"]})
        receive(guest, kind="ERROR")
        owner.send_json({"type": "KICK_PLAYER", "target_id": state["me"]["id"],
                         "phase_id": state["phase_id"]})
        receive(guest, kind="REMOVED")
        receive(owner, "LOBBY", until=lambda m: len(m["players"]) == 1)


def test_full_game(monkeypatch):
    monkeypatch.setattr("game_manager.INTRO_SECONDS", 0.2)
    monkeypatch.setattr("game_manager.NIGHT_MIN_EARLY_SECONDS", 1)
    monkeypatch.setattr("game_manager.DETECTIVE_READ_SECONDS", 0.3)
    with TestClient(app) as client, ExitStack() as stack:
        host = join(client, "Ada").json()
        code = host["room_code"]
        ids = [host["player_id"]] + [join(client, name, code).json()["player_id"]
                                      for name in ["Ben", "Cole", "Di"]]
        def connect(pid):
            return stack.enter_context(client.websocket_connect(f"/ws/{code}/{pid}"))
        sockets = {pid: connect(pid) for pid in ids}
        def all_states(phase):
            return {pid: receive(ws, phase) for pid, ws in sockets.items()}
        def send(pid, action, target=None):
            msg = {"type": action, "phase_id": states[pid]["phase_id"]}
            if target:
                msg["target_id"] = target
            sockets[pid].send_json(msg)

        states = all_states("LOBBY")
        def ready_to_start(state):
            return sum(p["is_connected"] for p in state["players"]) == 4

        if not ready_to_start(states[ids[0]]):
            receive(sockets[ids[0]], "LOBBY", until=ready_to_start)
        send(ids[0], "START_GAME")
        states = all_states("ROLE_REVEAL")
        assert join(client, "Late", code).is_error
        roles = {state["me"]["role"]: pid for pid, state in states.items()}
        mafia, doctor, detective, town = [roles[r] for r in ("MAFIA", "DOCTOR", "DETECTIVE", "TOWN")]
        for pid, state in states.items():
            assert all(p["revealed_role"] is None for p in state["players"])
            send(pid, "PLAYER_READY")
        all_states("INTRO")
        states = all_states("NIGHT")
        send(detective, "NIGHT_ACTION", mafia)
        result = receive(sockets[detective], kind="DETECTIVE_RESULT")
        assert result["is_mafia"] and result["target_id"] == mafia
        sockets[detective].close()
        sockets[detective] = connect(detective)
        assert receive(sockets[detective], "NIGHT")["me"]["has_submitted"]
        assert receive(sockets[detective], kind="DETECTIVE_RESULT") == result
        send(doctor, "NIGHT_ACTION", doctor)
        send(mafia, "NIGHT_ACTION", doctor)
        states = all_states("DAY_VOTE")
        assert all(p["is_alive"] for p in states[town]["players"])
        send(town, "CAST_VOTE", town)
        receive(sockets[town], kind="ERROR")
        for pid in ids:
            send(pid, "CAST_VOTE", mafia if pid in (town, doctor) else town)
        states = all_states("REVOTE")
        assert set(states[town]["revote_candidates"]) == {mafia, town}
        for pid in ids:
            send(pid, "CAST_VOTE", town if pid == mafia else mafia)
        states = all_states("GAME_OVER")
        for state in states.values():
            assert state["game_over"]["winner"] == "TOWN"
            assert all(p["revealed_role"] for p in state["players"])
        send(ids[0], "PLAY_AGAIN")
        for state in all_states("LOBBY").values():
            assert len(state["players"]) == 4
            assert all(p["is_alive"] and not p["revealed_role"] for p in state["players"])


def test_capacity_and_host_transfer(caplog):
    with TestClient(app) as client, ExitStack() as stack:
        host = join(client, "Host").json()
        code = host["room_code"]
        def seat(player):
            return stack.enter_context(client.websocket_connect(f"/ws/{code}/{player['player_id']}"))
        owner = seat(host)
        second = seat(join(client, "Second", code).json())
        for i in range(13):
            assert join(client, f"Guest {i}", code).is_success
        assert join(client, "Overflow", code).is_error
        full = receive(second, "LOBBY", until=lambda s: len(s["players"]) == 15)
        assert len({p["avatar_id"] for p in full["players"]}) == 15
        owner.send_json({"type": "LEAVE_GAME"})
        receive(second, "LOBBY", until=lambda s: s["me"]["is_host"])
    assert "Unexpected WebSocket error" not in caplog.text


def test_empty_ballots_and_departures(monkeypatch):
    for name in ["ROLE_REVEAL", "INTRO", "NIGHT", "DAY_VOTE", "REVOTE"]:
        monkeypatch.setattr(f"game_manager.{name}_SECONDS", 0.35)
    with TestClient(app) as client, ExitStack() as stack:
        host = join(client, "Host").json()
        code = host["room_code"]
        ids = [host["player_id"]] + [join(client, str(i), code).json()["player_id"] for i in range(3)]
        sockets = {pid: stack.enter_context(client.websocket_connect(f"/ws/{code}/{pid}")) for pid in ids}
        owner = sockets[ids[0]]
        receive(owner, "LOBBY", until=lambda m: sum(p["is_connected"] for p in m["players"]) == 4)
        owner.send_json({"type": "START_GAME"})
        roles = {receive(ws, "ROLE_REVEAL")["me"]["role"]: ws for ws in sockets.values()}
        observer = roles["DOCTOR"]
        first = receive(observer, "REVOTE")
        assert first["revote_reason"] == "NO_VOTES"
        second = receive(observer, "REVOTE", until=lambda s: s["phase_id"] > first["phase_id"])
        assert set(second["revote_candidates"]) == set(ids)
        observer.send_json({"type": "CAST_VOTE", "phase_id": first["phase_id"], "target_id": ids[0]})
        receive(observer, kind="ERROR")
        roles["TOWN"].send_json({"type": "LEAVE_GAME"})
        restarted = receive(observer, "DAY_VOTE")
        assert restarted["round"] == 1 and not restarted["day_votes"]
        roles["MAFIA"].send_json({"type": "LEAVE_GAME"})
        assert receive(observer, "GAME_OVER")["game_over"]["winner"] == "TOWN"


def test_night_kill_spectator_and_mafia_win(monkeypatch):
    monkeypatch.setattr("game_manager.ROLE_REVEAL_SECONDS", 0.4)
    monkeypatch.setattr("game_manager.INTRO_SECONDS", 0.2)
    monkeypatch.setattr("game_manager.NIGHT_SECONDS", 0.6)
    monkeypatch.setattr("game_manager.DAY_VOTE_SECONDS", 0.6)
    with TestClient(app) as client, ExitStack() as stack:
        host = join(client, "Host").json()
        code = host["room_code"]
        ids = [host["player_id"]] + [join(client, str(i), code).json()["player_id"] for i in range(3)]
        sockets = {pid: stack.enter_context(client.websocket_connect(f"/ws/{code}/{pid}")) for pid in ids}
        owner = sockets[ids[0]]
        receive(owner, "LOBBY", until=lambda s: sum(p["is_connected"] for p in s["players"]) == 4)
        owner.send_json({"type": "START_GAME"})
        roles = {receive(ws, "ROLE_REVEAL")["me"]["role"]: pid for pid, ws in sockets.items()}
        mafia = sockets[roles["MAFIA"]]
        victim = sockets[roles["DETECTIVE"]]
        night = receive(mafia, "NIGHT")
        action = {"type": "NIGHT_ACTION", "phase_id": night["phase_id"], "target_id": roles["DETECTIVE"]}
        mafia.send_json(action)
        mafia.send_json(action)
        receive(mafia, kind="ERROR")
        day = receive(victim, "DAY_VOTE")
        assert not day["me"]["is_alive"]
        vote = {"type": "CAST_VOTE", "phase_id": day["phase_id"], "target_id": roles["DOCTOR"]}
        victim.send_json(vote)
        receive(victim, kind="ERROR")
        mafia.send_json(vote)
        assert receive(victim, "DAY_VOTE", until=lambda s: bool(s["day_votes"]))["day_votes"] == {
            roles["MAFIA"]: roles["DOCTOR"]
        }
        assert receive(victim, "GAME_OVER")["game_over"]["winner"] == "MAFIA"
