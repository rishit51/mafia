# Mafia

An automated moderator for 4–15 friends on a voice call. The host plays too. Each player needs their own browser session. Keep your role private and mute yourself on the call when eliminated.

## Deploy on a VM with Docker Compose

Install Docker Engine with the Compose plugin. Copy this project to the VM, or extract the deployment archive with `tar -xzf mafia-vm.tar.gz` and enter the extracted `mafia` directory. Run from the directory containing `compose.yaml`.

```sh
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:8000/ >/dev/null
```

By default only the VM can reach port 8000. For public play, run the HTTPS reverse proxy described below on the VM host. Allow inbound TCP ports 80 and 443 for Caddy and point your domain at the VM. Open the game using the public HTTPS address before creating an invite.

For direct access over a trusted private network, create a file named `.env` alongside `compose.yaml`. Replace the example address with the VM's own private interface address and choose an available host port.

```dotenv
MAFIA_BIND=192.168.1.50
MAFIA_PORT=8000
```

Run the same Compose command after changing settings. Open `http://192.168.1.50:8000` using your chosen address and port. Limit firewall access to the trusted network. If using a reverse proxy, keep the default loopback binding and match the proxy upstream port to `MAFIA_PORT`.

Run one container with one worker. There are no volumes or external services to configure. The container restarts automatically after a reboot unless manually stopped. Restarts and updates clear active rooms. To update, replace the project files between games and rerun the startup command.

```sh
docker compose logs --tail=100 -f mafia
docker compose down
```

## Run locally

Use Python 3.11 or newer. From this directory run

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port 8000 --workers 1
```

Open [the local game](http://127.0.0.1:8000/), enter a name and create a room. Use separate browser profiles to test several seats on one computer. A loopback invite works only on the same computer.

## Play on phones

For a trusted local network, bind to the computer’s LAN address and open that address on the host phone before sharing. For remote play, use a public HTTPS hostname on the VPS. Forward both HTTP and WebSocket connections to the single worker on loopback. For example, with Caddy and a domain pointing at the VPS, replace the example hostname in this site block.

```caddy
mafia.example.org {
    reverse_proxy 127.0.0.1:8000
}
```

Open the HTTPS address and use **Share Invite**. Wait for at least four connected players before starting. Keep the game tab open during the call. A disconnected player has 90 seconds to reconnect on the same browser. The game keeps running. One server process owns all rooms in memory, so restarting it clears them.

## Scope

This version assumes a trusted group. Player IDs appear in the roster and double as reconnect credentials. Someone with access to those IDs could impersonate another player. Keep the service and link within the group. There is no account system, database, or Teams integration.

## Tests

```sh
.venv/bin/python -m pip install -r requirements-dev.txt
.venv/bin/python -m pytest -q
```

The integration suite uses FastAPI's test client and independent WebSocket sessions. No external server is required.

### 14-player disconnect tests

Use a dedicated local instance. These checks create real rooms and use normal game timers. With development dependencies installed and Node 20+ available, run from the project directory.

```sh
export MAFIA_PORT=18371
docker compose -p mafia-test up -d --build --wait
.venv/bin/python tests/stress_14.py "$MAFIA_PORT"
npm install --prefix .venv/js-tests jsdom@24 ws@8
NODE_PATH="$PWD/.venv/js-tests/node_modules" node tests/reconnect_14.cjs "$MAFIA_PORT"
docker compose -p mafia-test down
unset MAFIA_PORT
```

The Python check runs two independent 14-player rooms for about two minutes. It verifies reconnection after locked actions, votes and role recovery, revoting, host transfer, rematch, Mafia timeout and expired session rejection. The JavaScript check runs the app in 14 separate simulated DOMs, drops every socket twice and checks automatic reconnection. Local timings exclude mobile network delays and OS background suspension.
