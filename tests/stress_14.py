"""Run against an isolated local server: python tests/stress_14.py 18371.

Uses real timers and two independent 14-seat rooms. Takes about 135 seconds.
"""
import asyncio
import json
import sys
import time
from contextlib import AsyncExitStack

import httpx
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed

START = time.monotonic()


async def game(port, timeout_game):
    base = f"127.0.0.1:{port}"
    async with AsyncExitStack() as stack:
        http = await stack.enter_async_context(httpx.AsyncClient(base_url=f"http://{base}"))
        async def join(i, path):
            response = await http.post(path, json={"player_name": f"Seat {i}"})
            return response.raise_for_status().json()

        host = await join(0, "/api/rooms")
        code = host["room_code"]
        def log(message):
            print(f"{time.monotonic()-START:6.2f}s {code} {message}", flush=True)

        others = await asyncio.gather(*(join(i, f"/api/rooms/{code}/join") for i in range(1, 14)))
        ids = [p["player_id"] for p in [host, *others]]
        sockets = {}
        roles = {}
        def url(pid):
            return f"ws://{base}/ws/{code}/{pid}"

        async def open_seat(pid):
            sockets[pid] = await stack.enter_async_context(connect(url(pid), max_queue=256))

        async def receive(pid, phase=None, check=lambda s: True, kind="STATE_SYNC"):
            while True:
                s = json.loads(await sockets[pid].recv())
                if s["type"] != "STATE_SYNC":
                    assert kind == s["type"], (kind, s)
                    if kind == "DETECTIVE_RESULT":
                        assert roles[pid] == "DETECTIVE"
                    return s
                assert s["room_code"] == code and s["me"]["id"] == pid
                if s["phase"] != "GAME_OVER":
                    assert all(not p["revealed_role"] for p in s["players"] if p["is_alive"])
                if kind == "STATE_SYNC" and (phase is None or phase == s["phase"]) and check(s):
                    return s

        async def phase_all(phase, seats=None):
            seats = ids if seats is None else seats
            states = await asyncio.gather(*(receive(p, phase) for p in seats))
            assert len({s["phase_id"] for s in states}) == 1
            log(f'{phase} synchronized on {len(seats)} clients')
            return states

        async def send(pid, action, state, target=None):
            msg = {"type": action, "phase_id": state["phase_id"]}
            if target:
                msg["target_id"] = target
            await sockets[pid].send(json.dumps(msg))

        async def drop(group, observer, phase):
            for pid in group:
                sockets[pid].transport.abort()
            await receive(observer, phase, lambda s: {
                p["id"] for p in s["players"] if not p["is_connected"]
            } == set(group))
            log(f"{len(group)} abrupt drops recorded in {phase}")

        async def recover(group, phase):
            await asyncio.sleep(1)
            await asyncio.gather(*(open_seat(p) for p in group))
            states = await phase_all(phase, group)
            for pid, state in zip(group, states):
                assert state["me"]["role"] == roles[pid]
            return states

        await asyncio.gather(*(open_seat(pid) for pid in ids))
        lobby = await receive(ids[0], "LOBBY", lambda s: sum(p["is_connected"] for p in s["players"]) == 14)
        assert len({p["avatar_id"] for p in lobby["players"]}) == 14
        await send(ids[0], "START_GAME", lobby)
        reveal = await phase_all("ROLE_REVEAL")
        roles.update({pid: s["me"]["role"] for pid, s in zip(ids, reveal)})
        assert list(roles.values()).count("TOWN") == 11
        mafia, doc, det = [next(p for p in ids if roles[p] == r) for r in ("MAFIA", "DOCTOR", "DETECTIVE")]
        town = [p for p in ids if roles[p] == "TOWN" and p != ids[0]]
        await asyncio.gather(*(send(p, "PLAYER_READY", reveal[0]) for p in ids))
        await phase_all("INTRO")
        night = (await phase_all("NIGHT"))[0]
        if timeout_game:
            started = time.monotonic()
            await drop([mafia], town[0], "NIGHT")
            survivors = [p for p in ids if p != mafia]
            day = await phase_all("DAY_VOTE", survivors)
            assert all(p["is_alive"] for p in day[0]["players"])
            end = await phase_all("GAME_OVER", survivors)
            elapsed = time.monotonic() - started
            assert 89 <= elapsed < 95
            assert all(s["game_over"]["winner"] == "TOWN" for s in end)
            async with connect(url(mafia)) as stale:
                try:
                    await stale.recv()
                except ConnectionClosed as exc:
                    assert exc.rcvd.code == 4403
                else:
                    raise AssertionError("Expired seat accepted")
            log(f"Mafia timeout after {elapsed:.2f}s, expired seat rejected")
            return

        actors = [det, doc, mafia]
        await asyncio.gather(*(send(p, "NIGHT_ACTION", night, t)
                               for p, t in zip(actors, [mafia, doc, doc])))
        result = await receive(det, kind="DETECTIVE_RESULT")
        assert result["is_mafia"]
        for p in [doc, mafia]:
            await receive(p, "NIGHT", lambda s: s["me"]["has_submitted"])
        await drop(actors, town[0], "NIGHT")
        assert all(s["me"]["has_submitted"] for s in await recover(actors, "NIGHT"))
        assert await receive(det, kind="DETECTIVE_RESULT") == result
        day = (await phase_all("DAY_VOTE"))[0]
        assert all(p["is_alive"] for p in day["players"])
        votes = {p: mafia if p in [town[0], *[i for i in ids if i not in (mafia, town[0])][:6]]
                 else town[0] for p in ids}
        group = town[1:6]
        await asyncio.gather(*(send(p, "CAST_VOTE", day, votes[p]) for p in group))
        await receive(det, "DAY_VOTE", lambda s: len(s["day_votes"]) == 5)
        await drop(group, det, "DAY_VOTE")
        for s in await recover(group, "DAY_VOTE"):
            assert s["day_votes"] == {p: votes[p] for p in group}
            assert s["phase_ends_at"] == day["phase_ends_at"]
        await asyncio.gather(*(send(p, "CAST_VOTE", day, votes[p]) for p in ids if p not in group))
        revote = (await phase_all("REVOTE"))[0]
        assert set(revote["revote_candidates"]) == {mafia, town[0]}
        await drop([ids[0]], town[1], "REVOTE")
        assert (await recover([ids[0]], "REVOTE"))[0]["me"]["is_host"]
        await send(det, "CAST_VOTE", day, mafia)
        await receive(det, kind="ERROR")
        await asyncio.gather(*(send(p, "CAST_VOTE", revote, town[0] if p == mafia else mafia) for p in ids))
        end = await phase_all("GAME_OVER")
        assert all(s["game_over"]["winner"] == "TOWN" for s in end)
        await send(ids[0], "PLAY_AGAIN", end[0])
        reset = await phase_all("LOBBY")
        assert all(len(s["players"]) == 14 and not s["me"]["role"] for s in reset)
        await send(ids[0], "LEAVE_GAME", reset[0])
        new = await receive(town[0], "LOBBY", lambda s: len(s["players"]) == 13)
        assert sum(p["is_host"] for p in new["players"]) == 1
        log("Rematch and host transfer passed")


async def main(port):
    async with asyncio.timeout(165):
        await asyncio.gather(game(port, True), game(port, False))


if __name__ == "__main__":
    asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else 8000))
