# Mafia rules and state machine

## Player & Role Configuration
* **Minimum Players to Start:** 4 (1 Mafia, 1 Doctor, 1 Detective, 1+ Townspeople).
* **Maximum Players:** 15, including the host. The host plays and can receive any role.
* **Fixed settings:** No host controls for roles or timers. Discussion and voting share three minutes. There is no overall game deadline.
* **Role Distribution (Randomly Assigned on Start):**
  * **1 Mafia**
  * **1 Doctor**
  * **1 Detective**
  * **Remaining Players:** Townspeople (`TOWN`)

## Role Abilities & Constraints
| Role | Alignment | Night Action | Rules & Constraints |
| :--- | :--- | :--- | :--- |
| `MAFIA` | Mafia | Pick 1 living non-Mafia player to eliminate. | Choice is locked once submitted. |
| `DOCTOR` | Town | Pick 1 living player to save. | **Can** save themselves. **Can** save the same player on consecutive nights. Choice is locked once submitted. |
| `DETECTIVE` | Town | Pick 1 living other player to investigate. | Receives a private `{ target_id, is_mafia: bool }` result immediately on submission. The result expires when night ends. No investigation history. Cannot change pick once submitted. |
| `TOWN` | Town | None. | Sees a waiting screen during Night. |

## Morning elimination rule

Every morning that reaches voting must end with a voted elimination before another night can begin. A night kill does not count toward this requirement. If a win condition ends the game, stop immediately. A tie or an empty ballot starts a fresh 60-second revote. There is no skip, random elimination, or automatic return to night on timeout.

## State Machine & Auto-Timers

```text
LOBBY → ROLE_REVEAL (15s) → INTRO (30s, once) → NIGHT (60s)
NIGHT → resolve actions → GAME_OVER or DAY_VOTE (180s)
DAY_VOTE or REVOTE
  ├─ No votes → REVOTE (60s) with the same eligible candidates
  ├─ Tie for first → REVOTE (60s) with only the tied candidates
  └─ Sole leader → eliminate and reveal → GAME_OVER or NIGHT (next round)
Any permanent departure during play → check for GAME_OVER
```

### Phase Details

1. **`LOBBY`**
   * Players join through a shared invitation link containing a 4-character uppercase `room_code` (excluding ambiguous chars like `O`, `0`, `I`, `1`).
   * The creator is the host and may remove other players only in the lobby. Removal invalidates the old session and frees the seat. No new joins after start.
   * Host clicks **Start Game** (enabled when `connected_players >= 4`).

2. **`ROLE_REVEAL` (Timer: 15 seconds)**
   * Randomly assign roles once to the starting roster. Keep assigned roles unchanged on reconnect.
   * Each player sees their private role card and taps **Ready**.
   * Advances to `INTRO` when all living players tap **Ready** OR the 15s timer expires.

3. **`INTRO` (30 seconds, once per game)**
   * Players introduce themselves on Teams as the town fades into night. There are no votes or role actions. The animation runs inside the timer.
   * At expiry start Round 1 with a normal night, including a possible kill. Subsequent rounds go straight to night.

4. **`NIGHT` (Timer: 60 seconds)**
   * Active living roles (`MAFIA`, `DOCTOR`, `DETECTIVE`) submit their secret targets.
   * **Simultaneous actions:** Lock each choice on submission. Tell the Detective their result immediately. Resolve the kill and protection together once all living special roles have acted and at least 10 seconds have elapsed. Allow the Detective 3 seconds to read a submitted result before early resolution. The 60-second deadline takes priority. A player targeted for elimination still acts that night.
   * **Public feedback:** Never identify who acted or publish exact submission times or real-time counts. Start one light per living special role. Eliminated roles stay dark. On each accepted action the server independently draws a 3–8 second delay before extinguishing that role’s light for everyone. Lights never delay resolution. Cancel remaining light timers on phase exit.
   * **Timeout Behavior:** Any unsubmitted night action is skipped (e.g., if Mafia times out, no kill occurs; if Doctor times out, no save occurs).
   * **Night Resolution:**
     * If `mafia_target` is set AND `mafia_target != doctor_target`: mark `mafia_target` as `is_alive = False`, record `night_result = { eliminated_id, eliminated_name, eliminated_role }`.
     * Otherwise: no one dies (`night_result = { eliminated_id: None }`).
     * Publish only the victim and revealed role or “No one died last night.” Neither the Doctor nor the Mafia receives confirmation of a save. Clear the private investigation result. Run **Win Condition Check**. If no winner, transition to `DAY_VOTE`.

5. **`DAY_VOTE` (Timer: 180 seconds)**
   * Displays the morning announcement (who died and their revealed role, OR "No one died last night").
   * **Public Voting:** Every living player can vote for any *other* living player (no self-voting, no "Skip" option). Players may change their vote until the phase ends.
   * Everyone sees live updates of **who voted for whom**.
   * **Phase End:** Resolves when all living players have cast a vote OR the 180s timer expires.
   * **Tally Logic:**
     * If **0 votes** were cast when the timer expires: start `REVOTE` with all living players as candidates.
     * If **1 player** has the strict highest vote count: eliminate them, set `is_alive = False`, announce their revealed role, run **Win Condition Check**. If no winner, transition to `NIGHT` (Round `N + 1`).
     * If **2+ players tie** for the highest vote count: transition to `REVOTE` with `revote_candidates = [tied_player_ids]`.

6. **`REVOTE` (Timer: 60 seconds)**
   * Identical to `DAY_VOTE`, except living players can **only** vote for players in `revote_candidates` (still no self-voting if a candidate is voting).
   * Resolves when all living players have voted OR the 60s timer expires.
   * Apply the same tally as the first ballot. A sole leader is eliminated even if some players abstained by timing out. A tie narrows the next ballot to the tied leaders. Zero votes keep the current candidate pool.
   * On every revote, clear all votes, start a new 60-second deadline, and keep the same round number. All living players remain voters, including those outside the candidate pool. Only a voted elimination advances the round.

7. **`GAME_OVER`**
   * Displays winning team (`TOWN` or `MAFIA`), win reason (e.g., *"Mafia was voted out"*, *"Mafia left the game"*, *"Mafia outnumbered the Town"*), and reveals **every player's role**.
   * The host can click **Play Again** to reset the room to `LOBBY` while keeping all connected players, their avatars, the host and the same invite link. Restore everyone to alive, clear all prior game state and timers, and shuffle roles on the next start.

## Win Conditions & Mid-Game Leavers
Run this check after **every** elimination (Night kill, Day vote, or permanent Leave/Disconnect timeout):

* **Town Wins (`winner = "TOWN"`):** `living_mafia_count == 0`
  * *Explicit Rule:* If the Mafia player clicks **Leave Game** or exceeds the 90s disconnect timeout, immediately mark them dead, reveal they were the Mafia, and transition to `GAME_OVER` with `winner = "TOWN"` (`reason = "The Mafia left the game"`).
* **Mafia Wins (`winner = "MAFIA"`):** `living_mafia_count >= living_town_count` (with 1 Mafia, this triggers when 2 or fewer living players remain).
* **Spectators:** Eliminated players see public activity and live votes, with no access to hidden roles or actions. A connected eliminated host retains host controls.
* **Permanent departures:** A temporary disconnect never resets voting. After an explicit leave or 90 seconds offline, reveal the departing living player’s role and check for a winner first. If play continues and a candidate leaves during a revote, discard the ballot and restart `DAY_VOTE` for 180 seconds with all remaining living players in the same round. Otherwise remove votes by or for the departing player and recheck completion. During night, discard actions by or targeting permanent leavers and skip invalidated locked choices. Spectator departures do not change play.
* **Host Leaves:** Automatically reassign `is_host = True` to the longest-standing connected player.
