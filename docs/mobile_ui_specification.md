# Mafia phone interface

## Design Principles
* **Phone portrait layout:** Single-column layout (`max-width: 480px`, centered), dark mode palette (`#0f172a` background, `#1e293b` cards, high-contrast buttons with min `48px` tap height).
* **Persistent Top Bar:** Displays `Room Code` (tap to copy invitation link), current `Phase + Round`, live countdown timer, and a subtle **Leave** button (with confirmation prompt).
* **Connection Status:** Show a small green dot (connected) or gray dot (disconnected) beside each player's name. If the local WebSocket drops, display a non-blocking banner: *"Reconnecting..."*.

## Screen-by-Screen Layout

1. **Home Screen**
   * Name input field (required, max 20 chars).
   * Primary button: **Create Game**.
   * An invitation link preselects the room and shows **Join Game** with the name field. No manual code entry required.
   * *Auto-Resume:* If `localStorage` has an active room/player ID, attempt reconnect automatically before showing Home.

2. **Lobby Screen**
   * Show the room code and **Share Invite**. Use the phone share sheet with a copy-link fallback.
   * Live roster with illustrated avatars, host badge and occupancy out of 15. Only the host sees **Remove** beside other names. Confirm removal.
   * Role breakdown summary (`1 Mafia • 1 Doctor • 1 Detective • X Town`).
   * **Host only:** **Start Game** button (disabled with helper text *"Need at least 4 players"* if `< 4`).
   * **Non-host:** *"Waiting for Host to start..."*

3. **Role Reveal Screen**
   * Large illustrated card showing the player's role name, icon/color accent (Red = Mafia, Blue = Detective, Green = Doctor, Slate = Town), and a 1-sentence summary of their ability.
   * **I'm Ready** button (switches to *"Waiting for others..."* once tapped) + 15s countdown.

4. **Opening discussion (30 seconds)**
   * After role reveal, show the town at dusk with the prompt “Introduce yourself on Teams. Who do you trust?” and a visible countdown to Night 1. Show the players’ avatars and names without role information.
   * During the final five seconds, streetlights flicker out along the skyline and the title “Night 1” fades in. Use a still dusk scene for reduced motion. Rejoining players see the current countdown without restarting the sequence.

5. **Night Phase Screen**
   * **If Living Mafia / Doctor / Detective:** Action prompt (*"Choose a player to eliminate / save / investigate"*), vertical list of valid living targets, and a **Confirm** button.
     * *Detective:* Immediately show a private banner such as “Jordan is Mafia” or “Jordan is innocent.” Keep it visible beside the waiting message until night ends. Clear it on phase change. Never save it in local storage or a history view.
     * Once confirmed, buttons lock and show *"Waiting for night to end..."*
   * **If Townsperson or Eliminated:** Calm night screen (*"Night has fallen. Waiting for actions..."* or *"You’re spectating. Please mute yourself on Teams."*).

6. **Day Vote & Revote Screen**
   * **Morning / Revote Banner:** Highlights who died last night + their revealed role during the first ballot. For a tie, show *"Tie! Revote between: [Names]"*. For an empty ballot, show *"No votes were cast. Vote again."*
   * **Fresh ballot:** Reset vote badges, voter chips and selection on every revote. Show the new 60-second countdown and only the eligible candidates. Keep the round number unchanged. Explain that voting continues until one player is eliminated.
   * **Voting List:** Each eligible candidate row shows:
     * Candidate name + vote count badge.
     * Chips/tags underneath listing the names of everyone currently voting for them (public votes).
     * Tapping a candidate casts/moves the player's vote (living players only; disabled for self).
   * **Eliminated Players:** View the same live voting board in read-only spectator mode.

7. **Game Over Screen**
   * Prominent banner: **TOWN WINS** or **MAFIA WINS** + win reason.
   * Full table of all players with their final status (Alive/Eliminated) and revealed roles.
   * **Host only:** **Play Again** button (returns all connected players to `LOBBY`).

## Art, sound and shared controls

* Title the game **Mafia**. Use charcoal surfaces, crimson primary controls, dramatic display type and readable high-contrast body text. Automatically assign a distinct illustrated avatar on entry and retain it on reconnect. Avatars are independent of roles.
* Use subtle motion for the private role reveal, sunrise, sunset and elimination. Respect reduced motion. Keep controls responsive and timers running during transitions.
* Sound effects default to on. Enable playback on the first user gesture and provide a persistent mute toggle. Pair sounds with visual cues. Never play a public cue for a secret action.
* Show the Teams mute reminder immediately upon elimination in any phase. Keep a collapsible public activity log for everyone, showing round, dawn outcomes, ties, empty ballots, departures, eliminations, revealed roles and the winner. Keep votes live on the board.
* Show three labeled lights for Mafia (red), Doctor (green) and Detective (blue). Dim each on the server’s delayed update. Never pair lights with avatars or play a sound when a role submits. Keep any shared animation identical for spectators and living players. Only the acting player sees their own confirmation.
