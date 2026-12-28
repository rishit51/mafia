(() => {
  "use strict";

  const STORAGE_KEYS = {
    ROOM_CODE: "mafia_room_code",
    PLAYER_ID: "mafia_player_id",
    PLAYER_NAME: "mafia_player_name",
    MUTED: "mafia_muted"
  };

  const BACKOFF_STEPS_MS = [1000, 2000, 4000, 8000, 10000];

  const ROLE_INFO = {
    MAFIA: {
      title: "Mafia",
      alignment: "Mafia Alignment",
      description: "Each night, choose one living Town player to eliminate without getting caught.",
      img: "/static/roles/MAFIA.svg"
    },
    DOCTOR: {
      title: "Doctor",
      alignment: "Town Alignment",
      description: "Each night, choose one living player (including yourself) to protect from elimination.",
      img: "/static/roles/DOCTOR.svg"
    },
    DETECTIVE: {
      title: "Detective",
      alignment: "Town Alignment",
      description: "Each night, investigate one other living player to learn whether they are Mafia.",
      img: "/static/roles/DETECTIVE.svg"
    },
    TOWN: {
      title: "Townsperson",
      alignment: "Town Alignment",
      description: "Listen closely on Teams and vote carefully each day to uncover the Mafia.",
      img: "/static/roles/TOWN.svg"
    }
  };

  const PHASE_LABELS = {
    LOBBY: "Lobby",
    ROLE_REVEAL: "Role Reveal",
    INTRO: "Opening",
    NIGHT: "Night",
    DAY_VOTE: "Day Vote",
    REVOTE: "Revote",
    GAME_OVER: "Game Over"
  };

  // =========================================================================
  // Synthesized Local Web Audio Engine (No external audio files)
  // =========================================================================
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.muted = localStorage.getItem(STORAGE_KEYS.MUTED) === "1";
      this._bindUnlock();
    }

    _bindUnlock() {
      const unlock = () => {
        if (!this.ctx) {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (AudioCtx) {
            this.ctx = new AudioCtx();
          }
        }
        if (this.ctx && this.ctx.state === "suspended") {
          this.ctx.resume().catch(() => {});
        }
      };
      window.addEventListener("pointerdown", unlock, { passive: true });
      window.addEventListener("keydown", unlock, { passive: true });
    }

    isMuted() {
      return this.muted;
    }

    toggleMute() {
      this.muted = !this.muted;
      localStorage.setItem(STORAGE_KEYS.MUTED, this.muted ? "1" : "0");
      return this.muted;
    }

    _ensureContext() {
      if (this.muted) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    _tone(freq, startOffset, duration, {
      type = "sine",
      gain = 0.08,
      endFreq = null,
      cutoff = 1800
    } = {}) {
      const ctx = this._ensureContext();
      if (!ctx) return;

      const now = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const amp = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== null) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
      }

      filter.type = "lowpass";
      filter.frequency.setValueAtTime(cutoff, now);

      amp.gain.setValueAtTime(0.0001, now);
      amp.gain.exponentialRampToValueAtTime(gain, now + 0.03);
      amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);

      osc.connect(filter);
      filter.connect(amp);
      amp.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + duration + 0.04);
    }

    playRoleReveal() {
      this._tone(146.83, 0, 0.9, { type: "triangle", gain: 0.07, cutoff: 900 });
      this._tone(220.0, 0.08, 0.85, { type: "sine", gain: 0.06, cutoff: 1400 });
      this._tone(329.63, 0.16, 0.95, { type: "sine", gain: 0.045, cutoff: 2000 });
    }

    playNightFalls() {
      this._tone(220.0, 0, 1.1, { type: "triangle", gain: 0.07, endFreq: 130.81, cutoff: 750 });
      this._tone(164.81, 0.18, 1.0, { type: "sine", gain: 0.06, endFreq: 110.0, cutoff: 650 });
    }

    playDawn(hadDeath) {
      if (hadDeath) {
        // Solemn low toll
        this._tone(130.81, 0, 1.25, { type: "triangle", gain: 0.09, cutoff: 800 });
        this._tone(185.0, 0.04, 1.1, { type: "sine", gain: 0.055, cutoff: 1000 });
        this._tone(123.47, 0.42, 1.35, { type: "triangle", gain: 0.075, cutoff: 700 });
      } else {
        // Clear morning chime
        this._tone(261.63, 0, 0.6, { type: "sine", gain: 0.065, cutoff: 1800 });
        this._tone(329.63, 0.12, 0.65, { type: "sine", gain: 0.06, cutoff: 2000 });
        this._tone(392.0, 0.24, 0.85, { type: "sine", gain: 0.055, cutoff: 2200 });
      }
    }

    playRevote() {
      this._tone(311.13, 0, 0.28, { type: "triangle", gain: 0.065, cutoff: 1200 });
      this._tone(293.66, 0.22, 0.45, { type: "triangle", gain: 0.07, cutoff: 1100 });
    }

    playGameOver(winner) {
      if (winner === "TOWN") {
        this._tone(261.63, 0, 0.9, { type: "triangle", gain: 0.07, cutoff: 1500 });
        this._tone(329.63, 0.12, 0.9, { type: "sine", gain: 0.065, cutoff: 1800 });
        this._tone(392.0, 0.24, 1.1, { type: "sine", gain: 0.065, cutoff: 2000 });
        this._tone(523.25, 0.36, 1.25, { type: "sine", gain: 0.05, cutoff: 2200 });
      } else {
        this._tone(146.83, 0, 1.2, { type: "sawtooth", gain: 0.05, cutoff: 650 });
        this._tone(174.61, 0.15, 1.2, { type: "triangle", gain: 0.065, cutoff: 800 });
        this._tone(207.65, 0.3, 1.35, { type: "sine", gain: 0.06, cutoff: 950 });
      }
    }

    playTapConfirm() {
      this._tone(440, 0, 0.12, { type: "sine", gain: 0.04, cutoff: 1500 });
    }

    playError() {
      this._tone(175, 0, 0.18, { type: "triangle", gain: 0.06, endFreq: 140, cutoff: 800 });
    }
  }

  const sound = new SoundEngine();

  // =========================================================================
  // Application Runtime State (Transient Detective Result Lives Here Only)
  // =========================================================================
  const runtime = {
    roomCode: null,
    playerId: null,
    ws: null,
    reconnectAttempt: 0,
    reconnectTimer: null,
    intentionalClose: false,
    reconnecting: false,
    resumingInitial: false,
    hasSyncedOnce: false,

    // Server synchronized state
    state: null,
    clockOffsetSec: 0,

    // Transient UI state (never persisted to storage)
    detectiveResult: null, // { phase_id, round, target_id, target_name, is_mafia }
    selectedNightTargetId: null,
    pendingNightSubmit: false,
    pendingReadySubmit: false,
    pendingVoteTargetId: null,

    // Home view mode
    inviteRoomCode: null,
    manualJoinMode: false,

    // Confirm modal callback
    confirmCallback: null,
    toastTimer: null,
    countdownTimer: null
  };

  // =========================================================================
  // DOM References
  // =========================================================================
  const dom = {
    topBar: document.getElementById("top-bar"),
    btnCopyRoom: document.getElementById("btn-copy-room"),
    topRoomCode: document.getElementById("top-room-code"),
    topPhaseLabel: document.getElementById("top-phase-label"),
    topTimer: document.getElementById("top-timer"),
    btnRolePeek: document.getElementById("btn-role-peek"),
    btnMuteTop: document.getElementById("btn-mute-top"),
    btnMuteHome: document.getElementById("btn-mute-home"),
    btnLeave: document.getElementById("btn-leave"),
    reconnectBanner: document.getElementById("reconnect-banner"),
    toast: document.getElementById("toast"),

    screens: {
      HOME: document.getElementById("screen-home"),
      LOBBY: document.getElementById("screen-lobby"),
      ROLE_REVEAL: document.getElementById("screen-role-reveal"),
      INTRO: document.getElementById("screen-intro"),
      NIGHT: document.getElementById("screen-night"),
      DAY: document.getElementById("screen-day"),
      GAME_OVER: document.getElementById("screen-game-over")
    },

    // Home
    homeResuming: document.getElementById("home-resuming"),
    resumingSubtitle: document.getElementById("resuming-subtitle"),
    btnCancelResume: document.getElementById("btn-cancel-resume"),
    homeConflict: document.getElementById("home-room-conflict"),
    conflictMessage: document.getElementById("conflict-message"),
    btnConflictSwitch: document.getElementById("btn-conflict-switch"),
    btnConflictResume: document.getElementById("btn-conflict-resume"),
    homeForm: document.getElementById("home-form"),
    inviteBanner: document.getElementById("invite-banner"),
    inviteRoomCode: document.getElementById("invite-room-code"),
    inputPlayerName: document.getElementById("input-player-name"),
    manualCodeWrap: document.getElementById("manual-code-wrap"),
    inputRoomCode: document.getElementById("input-room-code"),
    homeError: document.getElementById("home-error"),
    btnHomeSubmit: document.getElementById("btn-home-submit"),
    btnToggleManualJoin: document.getElementById("btn-toggle-manual-join"),
    btnSwitchToCreate: document.getElementById("btn-switch-to-create"),

    // Lobby
    lobbyRoomCode: document.getElementById("lobby-room-code"),
    lobbyOccupancy: document.getElementById("lobby-occupancy"),
    btnShareInvite: document.getElementById("btn-share-invite"),
    lobbyRoleSummary: document.getElementById("lobby-role-summary"),
    lobbyConnectedCount: document.getElementById("lobby-connected-count"),
    lobbyRoster: document.getElementById("lobby-roster"),
    lobbyHostControls: document.getElementById("lobby-host-controls"),
    btnStartGame: document.getElementById("btn-start-game"),
    lobbyStartHint: document.getElementById("lobby-start-hint"),
    lobbyGuestWait: document.getElementById("lobby-guest-wait"),

    // Role Reveal
    roleRevealCard: document.getElementById("role-reveal-card"),
    roleRevealImg: document.getElementById("role-reveal-img"),
    roleRevealAlignment: document.getElementById("role-reveal-alignment"),
    roleRevealName: document.getElementById("role-reveal-name"),
    roleRevealDesc: document.getElementById("role-reveal-desc"),
    btnReady: document.getElementById("btn-ready"),
    readyWaiting: document.getElementById("ready-waiting"),

    // Intro
    introScene: document.getElementById("intro-scene"),
    introCountdown: document.getElementById("intro-countdown"),
    introPlayerCount: document.getElementById("intro-player-count"),
    introPlayerGrid: document.getElementById("intro-player-grid"),

    // Night
    nightSpectatorBanner: document.getElementById("night-spectator-banner"),
    lightMafia: document.getElementById("light-MAFIA"),
    lightDoctor: document.getElementById("light-DOCTOR"),
    lightDetective: document.getElementById("light-DETECTIVE"),
    detectiveResultBanner: document.getElementById("detective-result-banner"),
    nightActionPanel: document.getElementById("night-action-panel"),
    nightRoleKicker: document.getElementById("night-role-kicker"),
    nightActionPrompt: document.getElementById("night-action-prompt"),
    nightTargetList: document.getElementById("night-target-list"),
    btnConfirmNight: document.getElementById("btn-confirm-night"),
    nightLockedBanner: document.getElementById("night-locked-banner"),
    nightWaitPanel: document.getElementById("night-wait-panel"),
    nightWaitTitle: document.getElementById("night-wait-title"),
    nightWaitMessage: document.getElementById("night-wait-message"),

    // Day / Revote
    daySpectatorBanner: document.getElementById("day-spectator-banner"),
    dayOutcomeBanner: document.getElementById("day-outcome-banner"),
    dayOutcomeKicker: document.getElementById("day-outcome-kicker"),
    dayOutcomeMessage: document.getElementById("day-outcome-message"),
    dayRevoteSubtext: document.getElementById("day-revote-subtext"),
    dayBallotTitle: document.getElementById("day-ballot-title"),
    dayVoteProgress: document.getElementById("day-vote-progress"),
    dayBallotHint: document.getElementById("day-ballot-hint"),
    dayCandidateList: document.getElementById("day-candidate-list"),
    dayOtherPlayersCard: document.getElementById("day-other-players-card"),
    dayOtherList: document.getElementById("day-other-list"),

    // Game Over
    gameoverBanner: document.getElementById("gameover-banner"),
    gameoverWinner: document.getElementById("gameover-winner"),
    gameoverReason: document.getElementById("gameover-reason"),
    gameoverRoster: document.getElementById("gameover-roster"),
    btnPlayAgain: document.getElementById("btn-play-again"),
    gameoverGuestWait: document.getElementById("gameover-guest-wait"),

    // Activity Log & Mounts
    logTemplate: document.getElementById("activity-log-template"),
    logMounts: {
      INTRO: document.getElementById("log-mount-intro"),
      NIGHT: document.getElementById("log-mount-night"),
      DAY: document.getElementById("log-mount-day"),
      GAME_OVER: document.getElementById("log-mount-gameover")
    },

    // Modals
    modalRolePeek: document.getElementById("modal-role-peek"),
    btnCloseRolePeek: document.getElementById("btn-close-role-peek"),
    btnHideRolePeek: document.getElementById("btn-hide-role-peek"),
    peekRoleCard: document.getElementById("peek-role-card"),
    peekRoleImg: document.getElementById("peek-role-img"),
    peekRoleAlignment: document.getElementById("peek-role-alignment"),
    peekRoleTitle: document.getElementById("peek-role-title"),
    peekRoleDesc: document.getElementById("peek-role-desc"),

    modalConfirm: document.getElementById("modal-confirm"),
    confirmTitle: document.getElementById("confirm-title"),
    confirmMessage: document.getElementById("confirm-message"),
    btnConfirmCancel: document.getElementById("btn-confirm-cancel"),
    btnConfirmOk: document.getElementById("btn-confirm-ok")
  };

  // Instantiate single reusable Activity Log element from template
  const logFragment = dom.logTemplate.content.cloneNode(true);
  const logNode = logFragment.getElementById("activity-log-details");
  const logCountEl = logFragment.getElementById("activity-log-count");
  const logLatestEl = logFragment.getElementById("activity-log-latest");
  const logListEl = logFragment.getElementById("activity-log-list");

  // =========================================================================
  // Helpers
  // =========================================================================
  function clampAvatarId(avatarId) {
    const num = Number(avatarId);
    if (!Number.isInteger(num) || num < 0 || num > 14) {
      return 0;
    }
    return num;
  }

  function avatarUrl(avatarId) {
    return `/static/avatars/${clampAvatarId(avatarId)}.svg`;
  }

  function normalizeRoomCode(raw) {
    return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  }

  function buildInviteUrl(roomCode) {
    return `${window.location.origin}/?room=${encodeURIComponent(roomCode)}`;
  }

  function updateBrowserUrlRoom(roomCode) {
    try {
      const nextUrl = roomCode ? `/?room=${encodeURIComponent(roomCode)}` : "/";
      window.history.replaceState(null, "", nextUrl);
    } catch (_) {
      // Ignore history API errors in restricted environments
    }
  }

  function saveCredentials(roomCode, playerId, playerName) {
    localStorage.setItem(STORAGE_KEYS.ROOM_CODE, roomCode);
    localStorage.setItem(STORAGE_KEYS.PLAYER_ID, playerId);
    if (playerName) {
      localStorage.setItem(STORAGE_KEYS.PLAYER_NAME, playerName);
    }
  }

  function clearCredentials() {
    localStorage.removeItem(STORAGE_KEYS.ROOM_CODE);
    localStorage.removeItem(STORAGE_KEYS.PLAYER_ID);
  }

  function showToast(message, isError = false) {
    if (!message) return;
    dom.toast.textContent = message;
    dom.toast.classList.toggle("toast-error", isError);
    dom.toast.classList.remove("hidden");
    clearTimeout(runtime.toastTimer);
    runtime.toastTimer = setTimeout(() => {
      dom.toast.classList.add("hidden");
    }, 3200);
  }

  function openConfirmModal(title, message, okLabel, onConfirm) {
    dom.confirmTitle.textContent = title;
    dom.confirmMessage.textContent = message;
    dom.btnConfirmOk.textContent = okLabel || "Confirm";
    runtime.confirmCallback = onConfirm;
    dom.modalConfirm.classList.remove("hidden");
  }

  function closeConfirmModal() {
    dom.modalConfirm.classList.add("hidden");
    runtime.confirmCallback = null;
  }

  function renderSoundButtons() {
    const muted = sound.isMuted();
    const svg = muted
      ? `<svg class="icon-md" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
           <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
           <line x1="23" y1="9" x2="17" y2="15"></line>
           <line x1="17" y1="9" x2="23" y2="15"></line>
         </svg>`
      : `<svg class="icon-md" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
           <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
           <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
           <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
         </svg>`;

    [dom.btnMuteTop, dom.btnMuteHome].forEach((btn) => {
      btn.setAttribute("aria-pressed", muted ? "true" : "false");
      btn.setAttribute("title", muted ? "Unmute sound effects" : "Mute sound effects");
      btn.setAttribute("aria-label", muted ? "Unmute sound effects" : "Mute sound effects");
      const slot = btn.querySelector(".sound-icon-slot");
      if (slot) slot.innerHTML = svg;
    });
  }

  function createAvatarElement(player) {
    const wrap = document.createElement("div");
    wrap.className = "avatar-wrap";

    const img = document.createElement("img");
    img.className = "avatar-img";
    img.src = avatarUrl(player.avatar_id);
    img.alt = "";
    wrap.appendChild(img);

    const dot = document.createElement("span");
    dot.className = `status-dot ${player.is_connected ? "online" : ""}`;
    dot.title = player.is_connected ? "Connected" : "Disconnected";
    wrap.appendChild(dot);

    return wrap;
  }

  function createBadge(text, className) {
    const span = document.createElement("span");
    span.className = `badge ${className}`;
    span.textContent = text;
    return span;
  }

  function formatSeconds(sec) {
    const safe = Math.max(0, Math.floor(sec));
    const mins = Math.floor(safe / 60);
    const rem = safe % 60;
    return `${mins}:${rem < 10 ? "0" : ""}${rem}`;
  }

  function getRemainingSeconds(state) {
    if (!state || state.phase_ends_at == null) return null;
    const nowServerSec = Date.now() / 1000 + runtime.clockOffsetSec;
    return Math.max(0, Math.ceil(state.phase_ends_at - nowServerSec));
  }

  // =========================================================================
  // Home Screen & Session Resolution
  // =========================================================================
  function showScreen(screenKey) {
    Object.entries(dom.screens).forEach(([key, el]) => {
      el.classList.toggle("hidden", key !== screenKey);
    });
    dom.topBar.classList.toggle("hidden", screenKey === "HOME");
  }

  function setHomeMode({ resuming = false, conflict = null } = {}) {
    showScreen("HOME");
    dom.homeError.classList.add("hidden");

    if (resuming) {
      dom.homeResuming.classList.remove("hidden");
      dom.homeConflict.classList.add("hidden");
      dom.homeForm.classList.add("hidden");
      dom.resumingSubtitle.textContent = `Reconnecting to room ${runtime.roomCode}…`;
      return;
    }

    if (conflict) {
      dom.homeResuming.classList.add("hidden");
      dom.homeConflict.classList.remove("hidden");
      dom.homeForm.classList.add("hidden");
      dom.conflictMessage.textContent =
        `You already have an active session in room ${conflict.storedRoom}. Leave ${conflict.storedRoom} to join ${conflict.inviteRoom}?`;
      return;
    }

    dom.homeResuming.classList.add("hidden");
    dom.homeConflict.classList.add("hidden");
    dom.homeForm.classList.remove("hidden");

    const savedName = localStorage.getItem(STORAGE_KEYS.PLAYER_NAME) || "";
    if (!dom.inputPlayerName.value && savedName) {
      dom.inputPlayerName.value = savedName;
    }

    if (runtime.inviteRoomCode) {
      dom.inviteBanner.classList.remove("hidden");
      dom.inviteRoomCode.textContent = runtime.inviteRoomCode;
      dom.manualCodeWrap.classList.add("hidden");
      dom.btnHomeSubmit.textContent = "Join Game";
      dom.btnToggleManualJoin.classList.add("hidden");
      dom.btnSwitchToCreate.classList.remove("hidden");
    } else if (runtime.manualJoinMode) {
      dom.inviteBanner.classList.add("hidden");
      dom.manualCodeWrap.classList.remove("hidden");
      dom.btnHomeSubmit.textContent = "Join Game";
      dom.btnToggleManualJoin.classList.add("hidden");
      dom.btnSwitchToCreate.classList.remove("hidden");
    } else {
      dom.inviteBanner.classList.add("hidden");
      dom.manualCodeWrap.classList.add("hidden");
      dom.btnHomeSubmit.textContent = "Create Game";
      dom.btnToggleManualJoin.classList.remove("hidden");
      dom.btnSwitchToCreate.classList.add("hidden");
    }
  }

  function setHomeError(message) {
    if (!message) {
      dom.homeError.classList.add("hidden");
      dom.homeError.textContent = "";
      return;
    }
    dom.homeError.textContent = message;
    dom.homeError.classList.remove("hidden");
  }

  function abandonPreviousSessionBestEffort(oldRoom, oldPlayer) {
    if (!oldRoom || !oldPlayer) return;
    try {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const tempWs = new WebSocket(
        `${proto}//${window.location.host}/ws/${encodeURIComponent(oldRoom)}/${encodeURIComponent(oldPlayer)}`
      );
      const cleanup = setTimeout(() => {
        try { tempWs.close(); } catch (_) {}
      }, 2500);
      tempWs.addEventListener("open", () => {
        try {
          tempWs.send(JSON.stringify({ type: "LEAVE_GAME" }));
        } catch (_) {}
        setTimeout(() => {
          clearTimeout(cleanup);
          try { tempWs.close(); } catch (_) {}
        }, 250);
      });
      tempWs.addEventListener("error", () => {
        clearTimeout(cleanup);
      });
    } catch (_) {
      // Best-effort cleanup; ignore transport errors
    }
  }

  // =========================================================================
  // WebSocket Lifecycle & Messaging
  // =========================================================================
  function clearReconnectTimer() {
    if (runtime.reconnectTimer) {
      clearTimeout(runtime.reconnectTimer);
      runtime.reconnectTimer = null;
    }
  }

  function closeSocketCleanly() {
    runtime.intentionalClose = true;
    clearReconnectTimer();
    if (runtime.ws) {
      try {
        runtime.ws.close(1000, "Client exit");
      } catch (_) {}
      runtime.ws = null;
    }
  }

  function sendWs(payload) {
    if (!runtime.ws || runtime.ws.readyState !== WebSocket.OPEN) {
      showToast("Reconnecting… please try again in a moment.", true);
      return false;
    }
    runtime.ws.send(JSON.stringify(payload));
    return true;
  }

  function connectWebSocket(isResume = false) {
    if (!runtime.roomCode || !runtime.playerId) return;

    clearReconnectTimer();
    if (runtime.ws && (runtime.ws.readyState === WebSocket.OPEN || runtime.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    runtime.intentionalClose = false;
    runtime.resumingInitial = isResume && !runtime.hasSyncedOnce;

    if (runtime.resumingInitial) {
      setHomeMode({ resuming: true });
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws/${encodeURIComponent(runtime.roomCode)}/${encodeURIComponent(runtime.playerId)}`;
    const ws = new WebSocket(url);
    runtime.ws = ws;

    ws.addEventListener("open", () => {
      if (runtime.ws !== ws) return;
      runtime.reconnecting = false;
      dom.reconnectBanner.classList.add("hidden");
    });

    ws.addEventListener("message", (event) => {
      if (runtime.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch (_) {
        return;
      }
      handleServerMessage(msg);
    });

    ws.addEventListener("close", (event) => {
      if (runtime.ws !== ws) return;
      runtime.ws = null;

      if (event.code === 4409) {
        // A newer tab owns this seat. Its credentials share our localStorage.
        resetSessionRuntime();
        setHomeMode();
        setHomeError("This game is open in another tab. Continue there.");
        return;
      }

      if (event.code === 4403) {
        handleSessionInvalidated("Your session expired or is no longer active.");
        return;
      }

      if (runtime.intentionalClose || !runtime.roomCode || !runtime.playerId) {
        return;
      }

      runtime.reconnecting = true;
      dom.reconnectBanner.classList.remove("hidden");

      const delay = BACKOFF_STEPS_MS[Math.min(runtime.reconnectAttempt, BACKOFF_STEPS_MS.length - 1)];
      runtime.reconnectAttempt += 1;
      runtime.reconnectTimer = setTimeout(() => {
        connectWebSocket(runtime.resumingInitial);
      }, delay);
    });

    ws.addEventListener("error", () => {
      // Close event triggers exponential backoff reconnect
    });
  }

  function handleSessionInvalidated(noticeText) {
    closeSocketCleanly();
    clearCredentials();
    resetSessionRuntime();
    updateBrowserUrlRoom(null);
    setHomeMode();
    if (noticeText) {
      setHomeError(noticeText);
    }
  }

  function resetSessionRuntime() {
    runtime.roomCode = null;
    runtime.playerId = null;
    runtime.state = null;
    runtime.hasSyncedOnce = false;
    runtime.resumingInitial = false;
    runtime.reconnecting = false;
    runtime.reconnectAttempt = 0;
    runtime.detectiveResult = null;
    renderDetectiveBanner();
    runtime.selectedNightTargetId = null;
    runtime.pendingNightSubmit = false;
    runtime.pendingReadySubmit = false;
    runtime.pendingVoteTargetId = null;
    dom.modalRolePeek.classList.add("hidden");
    dom.reconnectBanner.classList.add("hidden");
    closeConfirmModal();
  }

  // =========================================================================
  // Server Message Handling & Sound Transitions
  // =========================================================================
  function handleServerMessage(msg) {
    if (!msg || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "STATE_SYNC":
        handleStateSync(msg);
        break;

      case "DETECTIVE_RESULT":
        // Match current NIGHT by phase_id; store in transient memory only
        if (
          runtime.state &&
          runtime.state.phase === "NIGHT" &&
          msg.phase_id === runtime.state.phase_id
        ) {
          runtime.detectiveResult = {
            phase_id: msg.phase_id,
            round: msg.round,
            target_id: msg.target_id,
            target_name: msg.target_name,
            is_mafia: Boolean(msg.is_mafia)
          };
          renderDetectiveBanner();
        }
        break;

      case "ERROR":
        runtime.pendingNightSubmit = false;
        runtime.pendingReadySubmit = false;
        runtime.pendingVoteTargetId = null;
        sound.playError();
        showToast(msg.message || "Action could not be completed.", true);
        if (runtime.state) {
          renderCurrentScreen(runtime.state);
        }
        break;

      case "REMOVED":
        handleSessionInvalidated("You were removed from the lobby by the host.");
        break;
    }
  }

  function handleStateSync(nextState) {
    const prevState = runtime.state;
    const isFirstSync = !runtime.hasSyncedOnce;

    runtime.hasSyncedOnce = true;
    runtime.resumingInitial = false;
    runtime.reconnecting = false;
    runtime.reconnectAttempt = 0;
    dom.reconnectBanner.classList.add("hidden");

    if (typeof nextState.server_time === "number") {
      runtime.clockOffsetSec = nextState.server_time - Date.now() / 1000;
    }

    const phaseChanged = !prevState || prevState.phase !== nextState.phase;
    const phaseIdChanged = !prevState || prevState.phase_id !== nextState.phase_id;

    // Discard transient detective result whenever leaving NIGHT or advancing phase_id
    if (nextState.phase !== "NIGHT" || (runtime.detectiveResult && runtime.detectiveResult.phase_id !== nextState.phase_id)) {
      runtime.detectiveResult = null;
      renderDetectiveBanner();
    }

    // Clear per-phase transient selections on phase_id change
    if (phaseIdChanged) {
      runtime.selectedNightTargetId = null;
      runtime.pendingNightSubmit = false;
      runtime.pendingReadySubmit = false;
      runtime.pendingVoteTargetId = null;
    } else {
      if (nextState.me && nextState.me.has_submitted) {
        runtime.pendingNightSubmit = false;
        runtime.pendingReadySubmit = false;
      }
      runtime.pendingVoteTargetId = null;
    }

    runtime.state = nextState;
    updateBrowserUrlRoom(nextState.room_code);

    // Trigger transition audio cues only on live phase_id changes (not on reconnect)
    if (!isFirstSync && (phaseChanged || phaseIdChanged)) {
      playPhaseTransitionSound(prevState, nextState);
    }

    renderAll(nextState);
  }

  function playPhaseTransitionSound(prevState, nextState) {
    switch (nextState.phase) {
      case "ROLE_REVEAL":
        sound.playRoleReveal();
        break;
      case "NIGHT":
        sound.playNightFalls();
        break;
      case "DAY_VOTE": {
        const hadDeath = Boolean(nextState.last_event && nextState.last_event.eliminated_id);
        sound.playDawn(hadDeath);
        break;
      }
      case "REVOTE":
        sound.playRevote();
        break;
      case "GAME_OVER":
        sound.playGameOver(nextState.game_over ? nextState.game_over.winner : "TOWN");
        break;
      default:
        break;
    }
  }

  // =========================================================================
  // Rendering
  // =========================================================================
  function renderAll(state) {
    renderTopBar(state);
    renderCurrentScreen(state);
    updateCountdownUI();
  }

  function renderTopBar(state) {
    dom.topRoomCode.textContent = state.room_code || runtime.roomCode || "----";

    const phaseLabel = PHASE_LABELS[state.phase] || state.phase;
    if (state.phase === "LOBBY" || state.phase === "ROLE_REVEAL" || state.phase === "GAME_OVER") {
      dom.topPhaseLabel.textContent = phaseLabel;
    } else if (state.phase === "INTRO") {
      dom.topPhaseLabel.textContent = "Opening • Round 0";
    } else {
      dom.topPhaseLabel.textContent = `${phaseLabel} • Round ${state.round}`;
    }

    const showTimer = state.phase_ends_at != null && state.phase !== "LOBBY" && state.phase !== "GAME_OVER";
    dom.topTimer.classList.toggle("hidden", !showTimer);

    const canPeekRole = Boolean(
      state.me &&
      state.me.role &&
      ["INTRO", "NIGHT", "DAY_VOTE", "REVOTE"].includes(state.phase)
    );
    dom.btnRolePeek.classList.toggle("hidden", !canPeekRole);
    if (!canPeekRole) {
      dom.modalRolePeek.classList.add("hidden");
    }
  }

  function renderCurrentScreen(state) {
    switch (state.phase) {
      case "LOBBY":
        showScreen("LOBBY");
        renderLobby(state);
        break;
      case "ROLE_REVEAL":
        showScreen("ROLE_REVEAL");
        renderRoleReveal(state);
        break;
      case "INTRO":
        showScreen("INTRO");
        renderIntro(state);
        mountActivityLog("INTRO", state.activity_log);
        break;
      case "NIGHT":
        showScreen("NIGHT");
        renderNight(state);
        mountActivityLog("NIGHT", state.activity_log);
        break;
      case "DAY_VOTE":
      case "REVOTE":
        showScreen("DAY");
        renderDay(state);
        mountActivityLog("DAY", state.activity_log);
        break;
      case "GAME_OVER":
        showScreen("GAME_OVER");
        renderGameOver(state);
        mountActivityLog("GAME_OVER", state.activity_log);
        break;
      default:
        showScreen("LOBBY");
        renderLobby(state);
        break;
    }
  }

  function renderLobby(state) {
    const players = Array.isArray(state.players) ? state.players : [];
    const me = state.me || {};
    const connectedCount = players.filter((p) => p.is_connected).length;

    dom.lobbyRoomCode.textContent = state.room_code;
    dom.lobbyOccupancy.textContent = `${players.length} / 15 players`;
    dom.lobbyConnectedCount.textContent = `${connectedCount} online`;

    const townCount = Math.max(0, players.length - 3);
    const townText = players.length < 4 ? "1+ Town" : `${townCount} Town`;
    dom.lobbyRoleSummary.textContent = `1 Mafia • 1 Doctor • 1 Detective • ${townText}`;

    dom.lobbyRoster.innerHTML = "";
    players.forEach((p) => {
      const li = document.createElement("li");
      li.className = "player-row";

      const identity = document.createElement("div");
      identity.className = "player-identity";
      identity.appendChild(createAvatarElement(p));

      const nameBlock = document.createElement("div");
      nameBlock.className = "player-name-block";

      const nameLine = document.createElement("div");
      nameLine.className = "player-name-line";

      const nameEl = document.createElement("span");
      nameEl.className = "player-name";
      nameEl.textContent = p.name;
      nameLine.appendChild(nameEl);

      if (p.id === me.id) nameLine.appendChild(createBadge("You", "badge-you"));
      if (p.is_host) nameLine.appendChild(createBadge("Host", "badge-host"));

      nameBlock.appendChild(nameLine);
      identity.appendChild(nameBlock);
      li.appendChild(identity);

      if (me.is_host && p.id !== me.id) {
        const kickBtn = document.createElement("button");
        kickBtn.type = "button";
        kickBtn.className = "btn-kick";
        kickBtn.textContent = "Remove";
        kickBtn.addEventListener("click", () => {
          openConfirmModal(
            "Remove Player",
            `Remove ${p.name} from the lobby?`,
            "Remove",
            () => {
              sendWs({ type: "KICK_PLAYER", target_id: p.id });
            }
          );
        });
        li.appendChild(kickBtn);
      }

      dom.lobbyRoster.appendChild(li);
    });

    if (me.is_host) {
      dom.lobbyHostControls.classList.remove("hidden");
      dom.lobbyGuestWait.classList.add("hidden");
      const canStart = connectedCount >= 4;
      dom.btnStartGame.disabled = !canStart;
      dom.lobbyStartHint.textContent = canStart
        ? `${connectedCount} players ready to begin.`
        : "Need at least 4 players";
    } else {
      dom.lobbyHostControls.classList.add("hidden");
      dom.lobbyGuestWait.classList.remove("hidden");
    }
  }

  function applyRoleCardContent(roleKey, cardEl, imgEl, alignEl, titleEl, descEl) {
    const key = ROLE_INFO[roleKey] ? roleKey : "TOWN";
    const info = ROLE_INFO[key];

    cardEl.classList.remove("role-MAFIA", "role-DOCTOR", "role-DETECTIVE", "role-TOWN");
    cardEl.classList.add(`role-${key}`);
    imgEl.src = info.img;
    imgEl.alt = `${info.title} role illustration`;
    alignEl.textContent = info.alignment;
    titleEl.textContent = info.title;
    descEl.textContent = info.description;
  }

  function renderRoleReveal(state) {
    const me = state.me || {};
    applyRoleCardContent(
      me.role,
      dom.roleRevealCard,
      dom.roleRevealImg,
      dom.roleRevealAlignment,
      dom.roleRevealName,
      dom.roleRevealDesc
    );

    const submitted = Boolean(me.has_submitted || runtime.pendingReadySubmit);
    dom.btnReady.classList.toggle("hidden", submitted);
    dom.readyWaiting.classList.toggle("hidden", !submitted);
  }

  function renderIntro(state) {
    const players = Array.isArray(state.players) ? state.players : [];
    const me = state.me || {};
    dom.introPlayerCount.textContent = `${players.length} players`;

    dom.introPlayerGrid.innerHTML = "";
    players.forEach((p) => {
      const tile = document.createElement("div");
      tile.className = "intro-player-tile";
      tile.appendChild(createAvatarElement(p));

      const nameEl = document.createElement("span");
      nameEl.className = "intro-player-name";
      nameEl.textContent = p.id === me.id ? `${p.name} (You)` : p.name;
      tile.appendChild(nameEl);

      dom.introPlayerGrid.appendChild(tile);
    });
  }

  function renderNight(state) {
    const me = state.me || {};
    const players = Array.isArray(state.players) ? state.players : [];
    const lights = state.night_lights || {};

    dom.nightSpectatorBanner.classList.toggle("hidden", Boolean(me.is_alive));

    // Uppercase night_lights keys: MAFIA, DOCTOR, DETECTIVE
    dom.lightMafia.classList.toggle("is-lit", Boolean(lights.MAFIA));
    dom.lightDoctor.classList.toggle("is-lit", Boolean(lights.DOCTOR));
    dom.lightDetective.classList.toggle("is-lit", Boolean(lights.DETECTIVE));

    renderDetectiveBanner();

    const isActiveRole = Boolean(me.is_alive && ["MAFIA", "DOCTOR", "DETECTIVE"].includes(me.role));
    if (!isActiveRole) {
      dom.nightActionPanel.classList.add("hidden");
      dom.nightWaitPanel.classList.remove("hidden");

      if (!me.is_alive) {
        dom.nightWaitTitle.textContent = "Spectating Night";
        dom.nightWaitMessage.textContent = "You’re spectating. Please mute yourself on Teams.";
      } else {
        dom.nightWaitTitle.textContent = "Night Has Fallen";
        dom.nightWaitMessage.textContent = "Night has fallen. Waiting for actions…";
      }
      return;
    }

    dom.nightActionPanel.classList.remove("hidden");
    dom.nightWaitPanel.classList.add("hidden");

    const rolePrompts = {
      MAFIA: { kicker: "MAFIA ACTION", prompt: "Choose a player to eliminate" },
      DOCTOR: { kicker: "DOCTOR ACTION", prompt: "Choose a player to save" },
      DETECTIVE: { kicker: "DETECTIVE ACTION", prompt: "Choose a player to investigate" }
    };
    const copy = rolePrompts[me.role];
    dom.nightRoleKicker.textContent = copy.kicker;
    dom.nightActionPrompt.textContent = copy.prompt;

    const locked = Boolean(me.has_submitted || runtime.pendingNightSubmit);

    // Valid living targets
    const validTargets = players.filter((p) => {
      if (!p.is_alive) return false;
      if (me.role === "DOCTOR") return true;
      return p.id !== me.id;
    });

    // Clear stale local selection if target is no longer valid
    if (runtime.selectedNightTargetId && !validTargets.some((p) => p.id === runtime.selectedNightTargetId)) {
      runtime.selectedNightTargetId = null;
    }

    dom.nightTargetList.innerHTML = "";
    validTargets.forEach((p) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = runtime.selectedNightTargetId === p.id;
      btn.className = `target-row ${isSelected ? "is-selected" : ""}`;
      btn.disabled = locked;

      const identity = document.createElement("div");
      identity.className = "player-identity";
      identity.appendChild(createAvatarElement(p));

      const nameBlock = document.createElement("div");
      nameBlock.className = "player-name-block";
      const nameLine = document.createElement("div");
      nameLine.className = "player-name-line";

      const nameEl = document.createElement("span");
      nameEl.className = "player-name";
      nameEl.textContent = p.name;
      nameLine.appendChild(nameEl);

      if (p.id === me.id) {
        nameLine.appendChild(createBadge("You", "badge-you"));
      }
      nameBlock.appendChild(nameLine);
      identity.appendChild(nameBlock);
      btn.appendChild(identity);

      const radio = document.createElement("span");
      radio.className = "target-radio";
      radio.setAttribute("aria-hidden", "true");
      btn.appendChild(radio);

      btn.addEventListener("click", () => {
        if (locked) return;
        runtime.selectedNightTargetId = p.id;
        renderNight(runtime.state);
      });

      li.appendChild(btn);
      dom.nightTargetList.appendChild(li);
    });

    dom.btnConfirmNight.classList.toggle("hidden", locked);
    dom.btnConfirmNight.disabled = locked || !runtime.selectedNightTargetId;
    dom.nightLockedBanner.classList.toggle("hidden", !locked);
  }

  function renderDetectiveBanner() {
    const res = runtime.detectiveResult;
    const state = runtime.state;
    if (
      !res ||
      !state ||
      state.phase !== "NIGHT" ||
      res.phase_id !== state.phase_id
    ) {
      dom.detectiveResultBanner.classList.add("hidden");
      dom.detectiveResultBanner.textContent = "";
      return;
    }

    dom.detectiveResultBanner.classList.remove("hidden", "is-mafia", "is-innocent");
    dom.detectiveResultBanner.classList.add(res.is_mafia ? "is-mafia" : "is-innocent");
    dom.detectiveResultBanner.textContent = res.is_mafia
      ? `${res.target_name} is Mafia.`
      : `${res.target_name} is innocent.`;
  }

  function renderDay(state) {
    const me = state.me || {};
    const players = Array.isArray(state.players) ? state.players : [];
    const votes = state.day_votes || {};
    const isRevote = state.phase === "REVOTE";

    dom.daySpectatorBanner.classList.toggle("hidden", Boolean(me.is_alive));

    // Outcome / Revote Banner
    dom.dayOutcomeBanner.classList.remove("is-peaceful");
    if (isRevote) {
      dom.dayOutcomeKicker.textContent = "REVOTE REQUIRED";
      dom.dayRevoteSubtext.classList.remove("hidden");

      const candidateSet = new Set(state.revote_candidates || []);
      const candidateNames = players
        .filter((p) => candidateSet.has(p.id))
        .map((p) => p.name);

      if (state.revote_reason === "TIE" && candidateNames.length > 0) {
        dom.dayOutcomeMessage.textContent = `Tie! Revote between: ${candidateNames.join(", ")}`;
      } else if (state.revote_reason === "NO_VOTES") {
        dom.dayOutcomeMessage.textContent = "No votes were cast. Vote again.";
      } else {
        dom.dayOutcomeMessage.textContent = candidateNames.length > 0
          ? `Revote between: ${candidateNames.join(", ")}`
          : "Revote in progress.";
      }
    } else {
      dom.dayOutcomeKicker.textContent = `DAWN • ROUND ${state.round}`;
      dom.dayRevoteSubtext.classList.add("hidden");
      const msg = (state.last_event && state.last_event.message) || "Night has ended.";
      dom.dayOutcomeMessage.textContent = msg;
      if (!state.last_event || !state.last_event.eliminated_id) {
        dom.dayOutcomeBanner.classList.add("is-peaceful");
      }
    }

    // Build voter map: targetId -> [voterName, ...]
    const playerById = new Map(players.map((p) => [p.id, p]));
    const votersByTarget = new Map();
    let livingVotersCount = 0;
    let castCount = 0;

    players.forEach((p) => {
      if (p.is_alive) livingVotersCount += 1;
    });

    Object.entries(votes).forEach(([voterId, targetId]) => {
      if (!targetId) return;
      castCount += 1;
      if (!votersByTarget.has(targetId)) {
        votersByTarget.set(targetId, []);
      }
      const voter = playerById.get(voterId);
      votersByTarget.get(targetId).push(voter ? voter.name : "Player");
    });

    dom.dayVoteProgress.textContent = `${castCount} / ${livingVotersCount} voted`;
    dom.dayBallotTitle.textContent = isRevote ? "Revote Ballot" : "Day Vote Ballot";

    if (!me.is_alive) {
      dom.dayBallotHint.textContent = "Spectator mode — live public votes update automatically.";
    } else if (me.has_submitted || votes[me.id]) {
      const myTarget = playerById.get(votes[me.id]);
      dom.dayBallotHint.textContent = myTarget
        ? `Your vote: ${myTarget.name}. Tap another player to switch.`
        : "Tap another player to switch your vote.";
    } else {
      dom.dayBallotHint.textContent = "Tap a player to vote. No skipping.";
    }

    // Eligible candidates
    const revoteSet = new Set(state.revote_candidates || []);
    const candidates = players.filter((p) => {
      if (!p.is_alive) return false;
      if (isRevote && revoteSet.size > 0) {
        return revoteSet.has(p.id);
      }
      return true;
    });

    const candidateIds = new Set(candidates.map((c) => c.id));
    const otherPlayers = players.filter((p) => !candidateIds.has(p.id));

    dom.dayCandidateList.innerHTML = "";
    candidates.forEach((candidate) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";

      const isSelf = candidate.id === me.id;
      const isMyVote = votes[me.id] === candidate.id;
      const canVote = Boolean(me.is_alive && !isSelf);

      btn.className = `candidate-btn ${isMyVote ? "is-my-vote" : ""} ${isSelf ? "is-self" : ""}`;
      btn.disabled = !canVote;

      const topRow = document.createElement("div");
      topRow.className = "candidate-top";

      const identity = document.createElement("div");
      identity.className = "player-identity";
      identity.appendChild(createAvatarElement(candidate));

      const nameBlock = document.createElement("div");
      nameBlock.className = "player-name-block";

      const nameLine = document.createElement("div");
      nameLine.className = "player-name-line";

      const nameEl = document.createElement("span");
      nameEl.className = "player-name";
      nameEl.textContent = candidate.name;
      nameLine.appendChild(nameEl);

      if (isSelf) nameLine.appendChild(createBadge("You", "badge-you"));
      if (isMyVote) {
        const tag = document.createElement("span");
        tag.className = "my-vote-tag";
        tag.textContent = "Your Vote";
        nameLine.appendChild(tag);
      }

      nameBlock.appendChild(nameLine);
      if (isSelf && me.is_alive) {
        const selfHint = document.createElement("span");
        selfHint.className = "muted-text small";
        selfHint.textContent = "Cannot vote for yourself";
        nameBlock.appendChild(selfHint);
      }

      identity.appendChild(nameBlock);
      topRow.appendChild(identity);

      const voterNames = votersByTarget.get(candidate.id) || [];
      const countBadge = document.createElement("span");
      countBadge.className = "vote-count-badge";
      countBadge.textContent = String(voterNames.length);
      countBadge.setAttribute("aria-label", `${voterNames.length} votes`);
      topRow.appendChild(countBadge);

      btn.appendChild(topRow);

      if (voterNames.length > 0) {
        const chips = document.createElement("div");
        chips.className = "voter-chips";
        voterNames.forEach((vName) => {
          const chip = document.createElement("span");
          chip.className = "voter-chip";
          chip.textContent = vName;
          chips.appendChild(chip);
        });
        btn.appendChild(chips);
      }

      if (canVote) {
        btn.addEventListener("click", () => {
          if (votes[me.id] === candidate.id) return;
          runtime.pendingVoteTargetId = candidate.id;
          sound.playTapConfirm();
          sendWs({
            type: "CAST_VOTE",
            target_id: candidate.id,
            phase_id: state.phase_id
          });
        });
      }

      li.appendChild(btn);
      dom.dayCandidateList.appendChild(li);
    });

    // Render eliminated or non-candidate players
    if (otherPlayers.length > 0) {
      dom.dayOtherPlayersCard.classList.remove("hidden");
      dom.dayOtherList.innerHTML = "";
      otherPlayers.forEach((p) => {
        const li = document.createElement("li");
        li.className = `player-row ${p.is_alive ? "" : "is-dead"}`;

        const identity = document.createElement("div");
        identity.className = "player-identity";
        identity.appendChild(createAvatarElement(p));

        const nameBlock = document.createElement("div");
        nameBlock.className = "player-name-block";
        const nameLine = document.createElement("div");
        nameLine.className = "player-name-line";

        const nameEl = document.createElement("span");
        nameEl.className = "player-name";
        nameEl.textContent = p.name;
        nameLine.appendChild(nameEl);

        if (p.id === me.id) nameLine.appendChild(createBadge("You", "badge-you"));
        if (!p.is_alive) {
          nameLine.appendChild(createBadge("Eliminated", "badge-dead"));
          if (p.revealed_role && ROLE_INFO[p.revealed_role]) {
            nameLine.appendChild(createBadge(ROLE_INFO[p.revealed_role].title, `badge-role-${p.revealed_role}`));
          }
        }

        nameBlock.appendChild(nameLine);
        identity.appendChild(nameBlock);
        li.appendChild(identity);
        dom.dayOtherList.appendChild(li);
      });
    } else {
      dom.dayOtherPlayersCard.classList.add("hidden");
    }
  }

  function renderGameOver(state) {
    const me = state.me || {};
    const players = Array.isArray(state.players) ? state.players : [];
    const go = state.game_over || { winner: "TOWN", reason: "Game finished." };
    const winnerKey = go.winner === "MAFIA" ? "MAFIA" : "TOWN";

    dom.gameoverBanner.classList.remove("winner-TOWN", "winner-MAFIA");
    dom.gameoverBanner.classList.add(`winner-${winnerKey}`);
    dom.gameoverWinner.textContent = winnerKey === "MAFIA" ? "MAFIA WINS" : "TOWN WINS";
    dom.gameoverReason.textContent = go.reason || "";

    dom.gameoverRoster.innerHTML = "";
    players.forEach((p) => {
      const li = document.createElement("li");
      li.className = `player-row ${p.is_alive ? "" : "is-dead"}`;

      const identity = document.createElement("div");
      identity.className = "player-identity";
      identity.appendChild(createAvatarElement(p));

      const nameBlock = document.createElement("div");
      nameBlock.className = "player-name-block";

      const nameLine = document.createElement("div");
      nameLine.className = "player-name-line";

      const nameEl = document.createElement("span");
      nameEl.className = "player-name";
      nameEl.textContent = p.name;
      nameLine.appendChild(nameEl);

      if (p.id === me.id) nameLine.appendChild(createBadge("You", "badge-you"));
      nameLine.appendChild(createBadge(p.is_alive ? "Alive" : "Eliminated", p.is_alive ? "badge-you" : "badge-dead"));

      nameBlock.appendChild(nameLine);
      identity.appendChild(nameBlock);
      li.appendChild(identity);

      const roleKey = p.revealed_role && ROLE_INFO[p.revealed_role] ? p.revealed_role : "TOWN";
      li.appendChild(createBadge(ROLE_INFO[roleKey].title, `badge-role-${roleKey}`));

      dom.gameoverRoster.appendChild(li);
    });

    if (me.is_host) {
      dom.btnPlayAgain.classList.remove("hidden");
      dom.gameoverGuestWait.classList.add("hidden");
    } else {
      dom.btnPlayAgain.classList.add("hidden");
      dom.gameoverGuestWait.classList.remove("hidden");
    }
  }

  function mountActivityLog(mountKey, entries) {
    const mountEl = dom.logMounts[mountKey];
    if (!mountEl) return;

    if (logNode.parentElement !== mountEl) {
      mountEl.appendChild(logNode);
    }

    const list = Array.isArray(entries) ? entries : [];
    logCountEl.textContent = String(list.length);

    if (list.length === 0) {
      logLatestEl.textContent = "No events yet";
      logListEl.innerHTML = "";
      const empty = document.createElement("li");
      empty.className = "log-entry";
      const msg = document.createElement("span");
      msg.className = "muted-text small";
      msg.textContent = "Public events will appear here.";
      empty.appendChild(msg);
      logListEl.appendChild(empty);
      return;
    }

    const latest = list[list.length - 1];
    logLatestEl.textContent = latest.message || "";

    logListEl.innerHTML = "";
    list.forEach((entry) => {
      const li = document.createElement("li");
      li.className = "log-entry";

      const meta = document.createElement("span");
      meta.className = "log-meta";
      const phaseName = PHASE_LABELS[entry.phase] || entry.phase || "";
      meta.textContent = entry.round != null ? `Round ${entry.round} • ${phaseName}` : phaseName;
      li.appendChild(meta);

      const msg = document.createElement("span");
      msg.className = "log-msg";
      msg.textContent = entry.message || "";
      li.appendChild(msg);

      logListEl.appendChild(li);
    });
  }

  // =========================================================================
  // Synchronized Countdown & Intro Dusk Sequence
  // =========================================================================
  function updateCountdownUI() {
    const state = runtime.state;
    if (!state || state.phase_ends_at == null) return;

    const remaining = getRemainingSeconds(state);
    if (remaining == null) return;

    dom.topTimer.textContent = formatSeconds(remaining);
    const isUrgent = remaining <= 10 && ["ROLE_REVEAL", "INTRO", "NIGHT", "DAY_VOTE", "REVOTE"].includes(state.phase);
    dom.topTimer.classList.toggle("urgent", isUrgent);

    if (state.phase === "INTRO") {
      dom.introCountdown.textContent = `${remaining}s`;
      dom.introScene.classList.toggle("is-dusk-falling", remaining <= 5);
    } else {
      dom.introScene.classList.remove("is-dusk-falling");
    }
  }

  // =========================================================================
  // HTTP API Actions (Create / Join)
  // =========================================================================
  async function extractErrorMessage(response, fallback) {
    try {
      const data = await response.json();
      if (data && typeof data.detail === "string") return data.detail;
      if (data && typeof data.message === "string") return data.message;
    } catch (_) {}
    return fallback;
  }

  async function handleHomeSubmit(event) {
    event.preventDefault();
    setHomeError(null);

    const playerName = dom.inputPlayerName.value.trim();
    if (!playerName) {
      setHomeError("Please enter your name.");
      dom.inputPlayerName.focus();
      return;
    }
    if (playerName.length > 20) {
      setHomeError("Name must be 20 characters or fewer.");
      dom.inputPlayerName.focus();
      return;
    }

    const targetRoom = runtime.inviteRoomCode || (runtime.manualJoinMode ? normalizeRoomCode(dom.inputRoomCode.value) : null);
    if (runtime.manualJoinMode && (!targetRoom || targetRoom.length !== 4)) {
      setHomeError("Enter a 4-character room code.");
      dom.inputRoomCode.focus();
      return;
    }

    dom.btnHomeSubmit.disabled = true;
    const originalBtnText = dom.btnHomeSubmit.textContent;
    dom.btnHomeSubmit.textContent = targetRoom ? "Joining…" : "Creating…";

    try {
      const endpoint = targetRoom
        ? `/api/rooms/${encodeURIComponent(targetRoom)}/join`
        : "/api/rooms";

      const resp = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player_name: playerName })
      });

      if (!resp.ok) {
        const msg = await extractErrorMessage(
          resp,
          resp.status === 404 ? "Room not found." : "Unable to enter room."
        );
        sound.playError();
        setHomeError(msg);
        return;
      }

      const data = await resp.json();
      runtime.roomCode = data.room_code;
      runtime.playerId = data.player_id;
      runtime.inviteRoomCode = null;
      runtime.manualJoinMode = false;

      saveCredentials(data.room_code, data.player_id, playerName);
      updateBrowserUrlRoom(data.room_code);
      sound.playTapConfirm();
      connectWebSocket(false);
    } catch (_) {
      sound.playError();
      setHomeError("Network error. Please check your connection and try again.");
    } finally {
      dom.btnHomeSubmit.disabled = false;
      dom.btnHomeSubmit.textContent = originalBtnText;
    }
  }

  // =========================================================================
  // Event Bindings
  // =========================================================================
  function bindEvents() {
    dom.homeForm.addEventListener("submit", handleHomeSubmit);

    dom.btnToggleManualJoin.addEventListener("click", () => {
      runtime.manualJoinMode = true;
      runtime.inviteRoomCode = null;
      setHomeMode();
      dom.inputRoomCode.focus();
    });

    dom.btnSwitchToCreate.addEventListener("click", () => {
      runtime.inviteRoomCode = null;
      runtime.manualJoinMode = false;
      updateBrowserUrlRoom(null);
      setHomeMode();
    });

    dom.inputRoomCode.addEventListener("input", () => {
      dom.inputRoomCode.value = normalizeRoomCode(dom.inputRoomCode.value);
    });

    dom.btnCancelResume.addEventListener("click", () => {
      closeSocketCleanly();
      clearCredentials();
      resetSessionRuntime();
      setHomeMode();
    });

    // Mute toggles
    [dom.btnMuteTop, dom.btnMuteHome].forEach((btn) => {
      btn.addEventListener("click", () => {
        const muted = sound.toggleMute();
        renderSoundButtons();
        if (!muted) sound.playTapConfirm();
      });
    });

    // Copy / Share Invite Link
    async function copyInviteLink() {
      if (!runtime.roomCode) return;
      const url = buildInviteUrl(runtime.roomCode);
      try {
        await navigator.clipboard.writeText(url);
        showToast("Invite link copied!");
      } catch (_) {
        showToast(`Share code: ${runtime.roomCode}`);
      }
    }

    dom.btnCopyRoom.addEventListener("click", copyInviteLink);

    dom.btnShareInvite.addEventListener("click", async () => {
      if (!runtime.roomCode) return;
      const url = buildInviteUrl(runtime.roomCode);
      if (navigator.share) {
        try {
          await navigator.share({
            title: "Join Mafia",
            text: `Join my Mafia room (${runtime.roomCode})`,
            url
          });
          return;
        } catch (err) {
          if (err && err.name === "AbortError") return;
        }
      }
      await copyInviteLink();
    });

    // Leave Game
    dom.btnLeave.addEventListener("click", () => {
      const state = runtime.state;
      const inProgress = state && state.phase !== "LOBBY" && state.phase !== "GAME_OVER";
      const warning = inProgress
        ? "Leaving during an active game will eliminate you and may end the round."
        : "Leave this room and return to the home screen?";

      openConfirmModal(`Leave Room ${runtime.roomCode || ""}?`, warning, "Leave Game", () => {
        if (runtime.ws && runtime.ws.readyState === WebSocket.OPEN) {
          try {
            runtime.ws.send(JSON.stringify({ type: "LEAVE_GAME" }));
          } catch (_) {}
        }
        closeSocketCleanly();
        clearCredentials();
        resetSessionRuntime();
        updateBrowserUrlRoom(null);
        setHomeMode();
      });
    });

    // Lobby Start Game
    dom.btnStartGame.addEventListener("click", () => {
      sound.playTapConfirm();
      sendWs({ type: "START_GAME" });
    });

    // Role Reveal Ready
    dom.btnReady.addEventListener("click", () => {
      if (!runtime.state) return;
      runtime.pendingReadySubmit = true;
      sound.playTapConfirm();
      renderRoleReveal(runtime.state);
      sendWs({
        type: "PLAYER_READY",
        phase_id: runtime.state.phase_id
      });
    });

    // Night Confirm Action (NO sound played on secret action!)
    dom.btnConfirmNight.addEventListener("click", () => {
      if (!runtime.state || !runtime.selectedNightTargetId) return;
      runtime.pendingNightSubmit = true;
      renderNight(runtime.state);
      sendWs({
        type: "NIGHT_ACTION",
        target_id: runtime.selectedNightTargetId,
        phase_id: runtime.state.phase_id
      });
    });

    // Game Over Play Again
    dom.btnPlayAgain.addEventListener("click", () => {
      sound.playTapConfirm();
      sendWs({ type: "PLAY_AGAIN" });
    });

    // Private Role Peek Modal
    function openRolePeek() {
      const state = runtime.state;
      if (!state || !state.me || !state.me.role) return;
      applyRoleCardContent(
        state.me.role,
        dom.peekRoleCard,
        dom.peekRoleImg,
        dom.peekRoleAlignment,
        dom.peekRoleTitle,
        dom.peekRoleDesc
      );
      dom.modalRolePeek.classList.remove("hidden");
    }

    function closeRolePeek() {
      dom.modalRolePeek.classList.add("hidden");
    }

    dom.btnRolePeek.addEventListener("click", openRolePeek);
    dom.btnCloseRolePeek.addEventListener("click", closeRolePeek);
    dom.btnHideRolePeek.addEventListener("click", closeRolePeek);
    dom.modalRolePeek.addEventListener("click", (e) => {
      if (e.target === dom.modalRolePeek) closeRolePeek();
    });

    // Confirm Modal
    dom.btnConfirmCancel.addEventListener("click", closeConfirmModal);
    dom.btnConfirmOk.addEventListener("click", () => {
      const cb = runtime.confirmCallback;
      closeConfirmModal();
      if (cb) cb();
    });
    dom.modalConfirm.addEventListener("click", (e) => {
      if (e.target === dom.modalConfirm) closeConfirmModal();
    });

    // Mobile wake/reconnect resilience
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && runtime.roomCode && runtime.playerId && !runtime.intentionalClose) {
        if (!runtime.ws || runtime.ws.readyState === WebSocket.CLOSED) {
          runtime.reconnectAttempt = 0;
          connectWebSocket(false);
        }
      }
    });

    window.addEventListener("online", () => {
      if (runtime.roomCode && runtime.playerId && !runtime.intentionalClose) {
        if (!runtime.ws || runtime.ws.readyState === WebSocket.CLOSED) {
          runtime.reconnectAttempt = 0;
          connectWebSocket(false);
        }
      }
    });
  }

  // =========================================================================
  // Initialization
  // =========================================================================
  function init() {
    renderSoundButtons();
    bindEvents();

    runtime.countdownTimer = setInterval(updateCountdownUI, 250);

    const params = new URLSearchParams(window.location.search);
    const urlRoom = normalizeRoomCode(params.get("room"));
    const storedRoom = normalizeRoomCode(localStorage.getItem(STORAGE_KEYS.ROOM_CODE));
    const storedPlayerId = localStorage.getItem(STORAGE_KEYS.PLAYER_ID);

    if (storedRoom && storedPlayerId) {
      if (urlRoom && urlRoom.length === 4 && urlRoom !== storedRoom) {
        // Confirm leaving a different active room before switching
        setHomeMode({
          conflict: { storedRoom, inviteRoom: urlRoom }
        });

        dom.btnConflictResume.addEventListener("click", () => {
          runtime.roomCode = storedRoom;
          runtime.playerId = storedPlayerId;
          runtime.inviteRoomCode = null;
          updateBrowserUrlRoom(storedRoom);
          connectWebSocket(true);
        }, { once: true });

        dom.btnConflictSwitch.addEventListener("click", () => {
          abandonPreviousSessionBestEffort(storedRoom, storedPlayerId);
          clearCredentials();
          runtime.inviteRoomCode = urlRoom;
          setHomeMode();
          dom.inputPlayerName.focus();
        }, { once: true });
        return;
      }

      // Same room or no ?room param -> auto-resume first
      runtime.roomCode = storedRoom;
      runtime.playerId = storedPlayerId;
      connectWebSocket(true);
      return;
    }

    if (urlRoom && urlRoom.length === 4) {
      runtime.inviteRoomCode = urlRoom;
    }
    setHomeMode();
  }

  init();
})();
