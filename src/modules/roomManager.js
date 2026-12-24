import { initializeApp } from 'firebase/app';
import {
  getDatabase,
  ref,
  set,
  get,
  update,
  push,
  remove,
  onValue,
  onChildAdded,
  onDisconnect,
  runTransaction,
  serverTimestamp,
  query,
  orderByChild,
  startAt
} from 'firebase/database';
import { firebaseConfig, isFirebaseConfigured } from '../config/firebaseConfig.js';

const DEMO_PREFIX = 'ar_fps_demo_room_';
const SESSION_PLAYER_PREFIX = 'ar_fps_player_';
const ACTIVE_SESSION_KEY = 'ar_fps_active_session';
const HOST_OFFLINE_GRACE_MS = 10000;
const HEARTBEAT_MS = 5000;

function genId(prefix = 'p') {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`;
}

function genRoomCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function safeParse(str, fallback = null) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Production dual-backend realtime room manager:
 * - Firebase RTDB with runTransaction, serverTimeOffset, onDisconnect, Host Migration.
 * - Demo Mode fallback (localStorage + BroadcastChannel) with identical atomic semantics.
 */
export class RoomManager {
  constructor() {
    this.useFirebase = isFirebaseConfigured();
    this.db = null;
    this.serverTimeOffset = 0;

    if (this.useFirebase) {
      const app = initializeApp(firebaseConfig);
      this.db = getDatabase(app);
      onValue(ref(this.db, '.info/serverTimeOffset'), (snap) => {
        this.serverTimeOffset = Number(snap.val() || 0);
      });
    }

    this.roomCode = null;
    this.playerId = null;
    this.joinedAt = 0;
    this.channel = null;
    this.unsubscribers = [];
    this.seenEvents = new Set();
    this.roomListeners = new Set();
    this.eventListeners = new Set();
    this.latestRoom = null;
    this.heartbeatTimer = null;
    this.hostMonitorTimer = null;
    this.disconnectRef = null;
  }

  getModeLabel() {
    return this.useFirebase ? 'firebase' : 'demo';
  }

  /** Current clock synchronized with Firebase server time. */
  getServerNow() {
    return Date.now() + this.serverTimeOffset;
  }

  getActiveSession() {
    return safeParse(sessionStorage.getItem(ACTIVE_SESSION_KEY), null);
  }

  _saveActiveSession(code, playerId) {
    sessionStorage.setItem(`${SESSION_PLAYER_PREFIX}${code}`, playerId);
    sessionStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify({ roomCode: code, playerId }));
  }

  _getSavedPlayerId(code) {
    return sessionStorage.getItem(`${SESSION_PLAYER_PREFIX}${code}`);
  }

  _clearSession(code) {
    if (code) sessionStorage.removeItem(`${SESSION_PLAYER_PREFIX}${code}`);
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
  }

  /* ---- Demo storage helpers ---- */
  _demoRead(code) {
    return safeParse(localStorage.getItem(`${DEMO_PREFIX}${code}`), null);
  }

  _demoWrite(code, room) {
    localStorage.setItem(`${DEMO_PREFIX}${code}`, JSON.stringify(room));
    if (this.channel) {
      this.channel.postMessage({ type: 'room_update', roomCode: code, room });
    }
    this._emitRoom(room);
  }

  _demoEmitEvent(code, event) {
    if (this.channel) {
      this.channel.postMessage({ type: 'hit_event', roomCode: code, event });
    }
    this._emitEvent(event);
  }

  /* ---- Presence & Host Migration ---- */
  _startPresence(code, pid) {
    this._stopPresence();
    if (this.useFirebase) {
      const pRef = ref(this.db, `rooms/${code}/players/${pid}`);
      this.disconnectRef = onDisconnect(pRef);
      this.disconnectRef.update({
        online: false,
        lastSeen: serverTimestamp()
      }).catch(() => {});

      const beat = () => {
        if (this.roomCode !== code || this.playerId !== pid) return;
        update(pRef, { online: true, lastSeen: serverTimestamp() }).catch(() => {});
      };
      beat();
      this.heartbeatTimer = setInterval(beat, HEARTBEAT_MS);
    } else {
      const beat = () => {
        if (this.roomCode !== code || this.playerId !== pid) return;
        const room = this._demoRead(code);
        if (!room || !room.players?.[pid]) return;
        room.players[pid].online = true;
        room.players[pid].lastSeen = Date.now();
        this._demoWrite(code, room);
      };
      beat();
      this.heartbeatTimer = setInterval(beat, HEARTBEAT_MS);
    }

    this.hostMonitorTimer = setInterval(() => this._checkHostMigration(), 3000);
  }

  _stopPresence() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.hostMonitorTimer) {
      clearInterval(this.hostMonitorTimer);
      this.hostMonitorTimer = null;
    }
    if (this.disconnectRef) {
      this.disconnectRef.cancel().catch(() => {});
      this.disconnectRef = null;
    }
  }

  async _checkHostMigration() {
    if (!this.roomCode || !this.latestRoom) return;
    const room = this.latestRoom;
    const players = Object.values(room.players || {});
    if (players.length === 0) return;

    const currentHost = room.players?.[room.hostId];
    const now = this.getServerNow();
    const hostOffline =
      !currentHost ||
      (currentHost.online === false && now - (currentHost.lastSeen || 0) > HOST_OFFLINE_GRACE_MS) ||
      now - (currentHost.lastSeen || 0) > HOST_OFFLINE_GRACE_MS * 2.5;

    if (!hostOffline) return;

    const onlineCandidates = players
      .filter((p) => p.id !== room.hostId && p.online !== false)
      .sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0));

    if (onlineCandidates.length === 0) return;
    const nextHost = onlineCandidates[0];
    // Only the elected next host performs the atomic swap to avoid contention
    if (nextHost.id !== this.playerId) return;

    if (this.useFirebase) {
      await runTransaction(ref(this.db, `rooms/${this.roomCode}`), (curr) => {
        if (!curr || !curr.players) return curr;
        const h = curr.players[curr.hostId];
        const stillOffline =
          !h ||
          (h.online === false && now - (h.lastSeen || 0) > HOST_OFFLINE_GRACE_MS) ||
          now - (h.lastSeen || 0) > HOST_OFFLINE_GRACE_MS * 2.5;
        if (!stillOffline) return;
        const oldHostId = curr.hostId;
        if (curr.players[oldHostId]) curr.players[oldHostId].isHost = false;
        curr.hostId = nextHost.id;
        if (curr.players[nextHost.id]) curr.players[nextHost.id].isHost = true;
        return curr;
      }).catch(() => {});
    } else {
      const fresh = this._demoRead(this.roomCode);
      if (!fresh || !fresh.players?.[nextHost.id]) return;
      if (fresh.players[fresh.hostId]) fresh.players[fresh.hostId].isHost = false;
      fresh.hostId = nextHost.id;
      fresh.players[nextHost.id].isHost = true;
      this._demoWrite(this.roomCode, fresh);
    }
  }

  /* ---- Public API ---- */
  async createRoom(hostInfo, settings = {}) {
    const cleanSettings = {
      maxPlayers: Math.min(10, Math.max(2, Number(settings.maxPlayers) || 6)),
      durationSec: Math.min(900, Math.max(30, Number(settings.durationSec) || 180)),
      maxHp: Math.min(2000, Math.max(100, Number(settings.maxHp) || 500)),
      killLimit: Math.min(50, Math.max(0, Number(settings.killLimit ?? 5)))
    };

    let code = genRoomCode();
    if (this.useFirebase) {
      for (let i = 0; i < 6; i++) {
        const snap = await get(ref(this.db, `rooms/${code}`));
        if (!snap.exists()) break;
        code = genRoomCode();
      }
    } else {
      for (let i = 0; i < 6; i++) {
        if (!this._demoRead(code)) break;
        code = genRoomCode();
      }
    }

    const playerId = genId('p');
    const now = this.getServerNow();
    const player = {
      id: playerId,
      nickname: String(hostInfo.nickname || 'Player').slice(0, 20),
      team: hostInfo.team || 'ffa',
      shirtColor: hostInfo.shirtColor || 'red',
      weapon: hostInfo.weapon || 'carbine',
      hp: cleanSettings.maxHp,
      maxHp: cleanSettings.maxHp,
      kills: 0,
      deaths: 0,
      damageDealt: 0,
      alive: true,
      online: true,
      isHost: true,
      joinedAt: now,
      lastSeen: now,
      spawnProtectedUntil: 0,
      shieldUntil: 0
    };

    const room = {
      code,
      hostId: playerId,
      status: 'lobby',
      countdownStart: null,
      startTime: null,
      settings: cleanSettings,
      players: { [playerId]: player },
      createdAt: now
    };

    this.roomCode = code;
    this.playerId = playerId;
    this.joinedAt = now;
    this._saveActiveSession(code, playerId);

    if (this.useFirebase) {
      await set(ref(this.db, `rooms/${code}`), room);
    } else {
      this._demoWrite(code, room);
    }

    this._subscribe(code);
    this._startPresence(code, playerId);
    return { roomCode: code, playerId, room, reconnected: false };
  }

  async joinRoom(rawCode, playerInfo = {}) {
    const code = String(rawCode || '').trim();
    if (!/^\d{4}$/.test(code)) {
      throw new Error('Mã phòng phải gồm đúng 4 chữ số.');
    }

    const room = this.useFirebase
      ? (await get(ref(this.db, `rooms/${code}`))).val()
      : this._demoRead(code);

    if (!room) {
      throw new Error(`Không tìm thấy phòng ${code}.`);
    }

    const savedId = this._getSavedPlayerId(code);
    const existingPlayers = room.players || {};
    const now = this.getServerNow();
    let playerId = null;
    let reconnected = false;

    if (savedId && existingPlayers[savedId]) {
      // Seamless reconnect preserving HP, kills, deaths, damageDealt
      playerId = savedId;
      reconnected = true;
      const patch = {
        online: true,
        lastSeen: this.useFirebase ? serverTimestamp() : now
      };
      if (playerInfo.nickname) patch.nickname = String(playerInfo.nickname).slice(0, 20);
      if (playerInfo.team) patch.team = playerInfo.team;
      if (playerInfo.shirtColor) patch.shirtColor = playerInfo.shirtColor;
      if (playerInfo.weapon) patch.weapon = playerInfo.weapon;

      if (this.useFirebase) {
        await update(ref(this.db, `rooms/${code}/players/${playerId}`), patch);
      } else {
        room.players[playerId] = { ...existingPlayers[savedId], ...patch, lastSeen: now };
        this._demoWrite(code, room);
      }
    } else {
      if (!playerInfo.nickname) {
        throw new Error('Vui lòng nhập Nickname trước khi vào phòng.');
      }
      const count = Object.keys(existingPlayers).length;
      if (count >= (room.settings?.maxPlayers || 6)) {
        throw new Error('Phòng đã đầy.');
      }

      playerId = genId('p');
      const maxHp = room.settings?.maxHp || 500;
      const newPlayer = {
        id: playerId,
        nickname: String(playerInfo.nickname).slice(0, 20),
        team: playerInfo.team || 'ffa',
        shirtColor: playerInfo.shirtColor || 'blue',
        weapon: playerInfo.weapon || 'carbine',
        hp: maxHp,
        maxHp,
        kills: 0,
        deaths: 0,
        damageDealt: 0,
        alive: true,
        online: true,
        isHost: false,
        joinedAt: now,
        lastSeen: now,
        spawnProtectedUntil: 0,
        shieldUntil: 0
      };

      if (this.useFirebase) {
        await set(ref(this.db, `rooms/${code}/players/${playerId}`), newPlayer);
      } else {
        room.players = { ...existingPlayers, [playerId]: newPlayer };
        this._demoWrite(code, room);
      }
    }

    this.roomCode = code;
    this.playerId = playerId;
    this.joinedAt = now;
    this._saveActiveSession(code, playerId);
    this._subscribe(code);
    this._startPresence(code, playerId);

    const freshRoom = this.useFirebase
      ? (await get(ref(this.db, `rooms/${code}`))).val()
      : this._demoRead(code);

    this.latestRoom = freshRoom;
    return { roomCode: code, playerId, room: freshRoom, reconnected };
  }

  async updateSettings(settings) {
    if (!this.roomCode) return;
    const clean = {
      maxPlayers: Math.min(10, Math.max(2, Number(settings.maxPlayers) || 6)),
      durationSec: Math.min(900, Math.max(30, Number(settings.durationSec) || 180)),
      maxHp: Math.min(2000, Math.max(100, Number(settings.maxHp) || 500)),
      killLimit: Math.min(50, Math.max(0, Number(settings.killLimit ?? this.latestRoom?.settings?.killLimit ?? 5)))
    };

    if (this.useFirebase) {
      const updates = { [`rooms/${this.roomCode}/settings`]: clean };
      const players = this.latestRoom?.players || {};
      Object.keys(players).forEach((pid) => {
        updates[`rooms/${this.roomCode}/players/${pid}/hp`] = clean.maxHp;
        updates[`rooms/${this.roomCode}/players/${pid}/maxHp`] = clean.maxHp;
      });
      await update(ref(this.db), updates);
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room) return;
      room.settings = clean;
      Object.keys(room.players || {}).forEach((pid) => {
        room.players[pid].hp = clean.maxHp;
        room.players[pid].maxHp = clean.maxHp;
      });
      this._demoWrite(this.roomCode, room);
    }
  }

  async startMatch() {
    if (!this.roomCode || !this.latestRoom) return;
    const maxHp = this.latestRoom.settings?.maxHp || 500;
    const now = this.getServerNow();

    if (this.useFirebase) {
      const updates = {
        [`rooms/${this.roomCode}/status`]: 'countdown',
        [`rooms/${this.roomCode}/countdownStart`]: serverTimestamp(),
        [`rooms/${this.roomCode}/startTime`]: null,
        [`rooms/${this.roomCode}/winnerId`]: null,
        [`rooms/${this.roomCode}/winnerName`]: null
      };
      Object.keys(this.latestRoom.players || {}).forEach((pid) => {
        updates[`rooms/${this.roomCode}/players/${pid}/hp`] = maxHp;
        updates[`rooms/${this.roomCode}/players/${pid}/maxHp`] = maxHp;
        updates[`rooms/${this.roomCode}/players/${pid}/kills`] = 0;
        updates[`rooms/${this.roomCode}/players/${pid}/deaths`] = 0;
        updates[`rooms/${this.roomCode}/players/${pid}/damageDealt`] = 0;
        updates[`rooms/${this.roomCode}/players/${pid}/alive`] = true;
        updates[`rooms/${this.roomCode}/players/${pid}/spawnProtectedUntil`] = 0;
        updates[`rooms/${this.roomCode}/players/${pid}/shieldUntil`] = 0;
      });
      await update(ref(this.db), updates);
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room) return;
      room.status = 'countdown';
      room.countdownStart = now;
      room.startTime = null;
      Object.keys(room.players || {}).forEach((pid) => {
        room.players[pid].hp = maxHp;
        room.players[pid].maxHp = maxHp;
        room.players[pid].kills = 0;
        room.players[pid].deaths = 0;
        room.players[pid].damageDealt = 0;
        room.players[pid].alive = true;
        room.players[pid].spawnProtectedUntil = 0;
        room.players[pid].shieldUntil = 0;
      });
      this._demoWrite(this.roomCode, room);
    }
  }

  async beginPlaying() {
    if (!this.roomCode) return;
    if (this.useFirebase) {
      await runTransaction(ref(this.db, `rooms/${this.roomCode}`), (curr) => {
        if (!curr || curr.status !== 'countdown') return curr;
        curr.status = 'playing';
        curr.startTime = serverTimestamp();
        return curr;
      }).catch(() => {});
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room || room.status !== 'countdown') return;
      room.status = 'playing';
      room.startTime = Date.now();
      this._demoWrite(this.roomCode, room);
    }
  }

  async setRoomStatus(status) {
    if (!this.roomCode) return;
    if (this.useFirebase) {
      await update(ref(this.db, `rooms/${this.roomCode}`), { status });
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room) return;
      room.status = status;
      this._demoWrite(this.roomCode, room);
    }
  }

  async updatePlayerState(patch, targetPlayerId = this.playerId) {
    if (!this.roomCode || !targetPlayerId) return;
    if (this.useFirebase) {
      await update(ref(this.db, `rooms/${this.roomCode}/players/${targetPlayerId}`), patch);
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room || !room.players?.[targetPlayerId]) return;
      room.players[targetPlayerId] = { ...room.players[targetPlayerId], ...patch };
      this._demoWrite(this.roomCode, room);
    }
  }

  async updateGeo(geoSnapshot) {
    if (!this.roomCode || !this.playerId || !geoSnapshot) return;
    if (geoSnapshot.lat == null && geoSnapshot.heading == null) return;
    const geo = {
      lat: geoSnapshot.lat ?? 0,
      lng: geoSnapshot.lng ?? 0,
      accuracy: Math.min(5000, Math.max(0, Math.round(geoSnapshot.accuracy ?? 0))),
      heading: Math.min(360, Math.max(0, Math.round(geoSnapshot.heading ?? 0))),
      updatedAt: this.getServerNow()
    };
    if (this.useFirebase) {
      await update(ref(this.db, `rooms/${this.roomCode}/players/${this.playerId}`), { geo }).catch(() => {});
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room || !room.players?.[this.playerId]) return;
      room.players[this.playerId].geo = geo;
      this._demoWrite(this.roomCode, room);
    }
  }

  /**
   * Strict, fair target resolution (no more random HP loss in 3+ player fights!):
   * 1) 1v1: guaranteed exact opponent (100% accurate).
   * 2) 3+ players:
   *    a. Manual target lock (if player tapped a target chip in-game).
   *    b. GPS (accuracy <= 25m) + Compass bearing inside ±35° forward aim cone.
   *       If compass + good GPS are active and nobody is in cone -> `out_of_cone`!
   *    c. Unique shirt color match (only when 1 alive opponent matches that color).
   *    Otherwise returns `ambiguous_target` instead of randomly deducting HP!
   */
  resolveTarget(detectedShirtColor = null, geoTracker = null, lockedTargetId = null) {
    if (!this.latestRoom) return { targetId: null, targetName: null, reason: 'no_room', method: 'none' };
    const me = this.latestRoom.players?.[this.playerId];
    if (!me) return { targetId: null, targetName: null, reason: 'no_player', method: 'none' };

    const everyoneElse = Object.values(this.latestRoom.players || {}).filter(
      (p) => p.id !== this.playerId
    );
    if (everyoneElse.length === 0) {
      return { targetId: null, targetName: null, reason: 'solo', method: 'none' };
    }

    const allOpponents = everyoneElse.filter((p) => me.team === 'ffa' || p.team !== me.team);
    if (allOpponents.length === 0) {
      return { targetId: null, targetName: null, reason: 'same_team', method: 'none' };
    }

    if (allOpponents.length === 1) {
      const opp = allOpponents[0];
      if (!opp.alive) {
        return { targetId: null, targetName: opp.nickname, reason: 'target_dead', method: '1v1' };
      }
      const metrics = geoTracker?.getTargetMetrics(opp.geo);
      return {
        targetId: opp.id,
        targetName: opp.nickname,
        reason: null,
        method: '1v1',
        distance: metrics?.distance ?? null,
        absAngle: metrics?.absAngle ?? null
      };
    }

    const aliveOnline = allOpponents.filter((p) => p.alive && p.online !== false);
    const pool = aliveOnline.length > 0 ? aliveOnline : allOpponents.filter((p) => p.alive);
    if (pool.length === 0) {
      return { targetId: null, targetName: null, reason: 'all_dead', method: 'none' };
    }

    // Priority A: Explicit manual target lock chosen by player (indoor 3+ player reliability)
    if (lockedTargetId) {
      const locked = pool.find((p) => p.id === lockedTargetId);
      if (locked) {
        const metrics = geoTracker?.getTargetMetrics(locked.geo);
        return {
          targetId: locked.id,
          targetName: locked.nickname,
          reason: null,
          method: 'manual',
          distance: metrics?.distance ?? null,
          absAngle: metrics?.absAngle ?? null
        };
      }
    }

    // Priority B: Good outdoor GPS (<= 25m) + Compass bearing inside strict ±35° forward cone
    const snap = geoTracker?.getSnapshot();
    const goodOutdoorGps =
      geoTracker?.hasGps() &&
      geoTracker?.hasCompass() &&
      snap?.accuracy != null &&
      snap.accuracy <= 25;

    if (goodOutdoorGps) {
      const scored = pool
        .map((p) => ({ p, metrics: geoTracker.getTargetMetrics(p.geo) }))
        .filter((x) => x.metrics != null && x.metrics.absAngle <= 35)
        .sort((a, b) => a.metrics.absAngle - b.metrics.absAngle || a.metrics.distance - b.metrics.distance);

      if (scored.length > 0) {
        const best = scored[0];
        return {
          targetId: best.p.id,
          targetName: best.p.nickname,
          reason: null,
          method: 'compass',
          distance: best.metrics.distance,
          absAngle: best.metrics.absAngle
        };
      }
      return { targetId: null, targetName: null, reason: 'out_of_cone', method: 'compass' };
    }

    // Priority C: Unique shirt color match (never pick randomly when 2+ share a color!)
    if (detectedShirtColor) {
      const colorMatches = pool.filter((p) => p.shirtColor === detectedShirtColor);
      if (colorMatches.length === 1) {
        return {
          targetId: colorMatches[0].id,
          targetName: colorMatches[0].nickname,
          reason: null,
          method: 'color'
        };
      }
    }

    // Never randomly hurt an innocent opponent behind you in 3+ player matches
    return { targetId: null, targetName: null, reason: 'ambiguous_target', method: 'none' };
  }

  resolveTargetId(detectedShirtColor = null, geoTracker = null, lockedTargetId = null) {
    return this.resolveTarget(detectedShirtColor, geoTracker, lockedTargetId).targetId;
  }

  /**
   * Applies combat damage atomically via Firebase runTransaction so simultaneous hits
   * never overwrite HP or double-count kills. Also enforces killLimit win condition!
   */
  async sendHitEvent({
    targetId = null,
    detectedShirtColor = null,
    geoTracker = null,
    lockedTargetId = null,
    damage,
    isHeadshot,
    attackerName
  }) {
    if (!this.roomCode || !this.latestRoom) return { applied: false, reason: 'no_room' };
    const me = this.latestRoom.players?.[this.playerId];
    if (!me || !me.alive) return { applied: false, reason: 'attacker_dead' };

    const safeDamage = Math.min(100, Math.max(1, Math.round(Number(damage) || 0)));
    const resolved = targetId
      ? {
          targetId,
          targetName: this.latestRoom.players?.[targetId]?.nickname || 'Đối thủ',
          reason: null,
          method: 'direct'
        }
      : this.resolveTarget(detectedShirtColor, geoTracker, lockedTargetId);

    if (!resolved.targetId) {
      return { applied: false, reason: resolved.reason || 'no_target', method: resolved.method };
    }
    const resolvedTargetId = resolved.targetId;

    const now = this.getServerNow();
    const killLimit = Number(this.latestRoom.settings?.killLimit ?? 5);
    let outcome = {
      applied: false,
      killed: false,
      protected: false,
      shielded: false,
      matchWon: false,
      attackerKills: me.kills || 0,
      finalDamage: safeDamage,
      targetId: resolvedTargetId,
      targetName: resolved.targetName || 'Đối thủ',
      method: resolved.method,
      reason: null
    };

    if (this.useFirebase) {
      try {
        const txResult = await runTransaction(ref(this.db, `rooms/${this.roomCode}/players`), (players) => {
          if (!players || !players[resolvedTargetId]) return;
          const target = players[resolvedTargetId];
          if (!target.alive) {
            outcome.applied = false;
            outcome.reason = 'target_dead';
            return;
          }
          if ((target.spawnProtectedUntil || 0) > now) {
            outcome.protected = true;
            outcome.reason = 'protected';
            return;
          }

          const isShielded = (target.shieldUntil || 0) > now;
          const finalDamage = isShielded ? Math.max(1, Math.round(safeDamage * 0.4)) : safeDamage;
          outcome.shielded = isShielded;
          outcome.finalDamage = finalDamage;

          const nextHp = Math.max(0, (target.hp ?? target.maxHp ?? 500) - finalDamage);
          target.hp = nextHp;
          outcome.applied = true;
          outcome.targetName = target.nickname || outcome.targetName;

          if (players[this.playerId]) {
            players[this.playerId].damageDealt = (players[this.playerId].damageDealt || 0) + finalDamage;
          }

          if (nextHp <= 0) {
            target.alive = false;
            target.deaths = (target.deaths || 0) + 1;
            outcome.killed = true;
            if (players[this.playerId]) {
              const nextKills = (players[this.playerId].kills || 0) + 1;
              players[this.playerId].kills = nextKills;
              outcome.attackerKills = nextKills;
              if (killLimit > 0 && nextKills >= killLimit) {
                outcome.matchWon = true;
              }
            }
          }
          return players;
        });

        if (!txResult.committed || !outcome.applied) {
          if (!outcome.reason) outcome.reason = 'tx_aborted';
          return outcome;
        }
      } catch (err) {
        return { ...outcome, applied: false, reason: 'tx_error', error: err?.message || 'Lỗi Firebase' };
      }
    } else {
      const room = this._demoRead(this.roomCode);
      const target = room?.players?.[resolvedTargetId];
      if (!target || !target.alive) {
        return { ...outcome, reason: 'target_dead' };
      }
      if ((target.spawnProtectedUntil || 0) > now) {
        return { ...outcome, protected: true, reason: 'protected' };
      }
      const isShielded = (target.shieldUntil || 0) > now;
      const finalDamage = isShielded ? Math.max(1, Math.round(safeDamage * 0.4)) : safeDamage;
      outcome.shielded = isShielded;
      outcome.finalDamage = finalDamage;

      const nextHp = Math.max(0, (target.hp ?? target.maxHp ?? 500) - finalDamage);
      target.hp = nextHp;
      outcome.applied = true;
      outcome.targetName = target.nickname || outcome.targetName;
      if (room.players[this.playerId]) {
        room.players[this.playerId].damageDealt = (room.players[this.playerId].damageDealt || 0) + finalDamage;
      }
      if (nextHp <= 0) {
        target.alive = false;
        target.deaths = (target.deaths || 0) + 1;
        outcome.killed = true;
        if (room.players[this.playerId]) {
          const nextKills = (room.players[this.playerId].kills || 0) + 1;
          room.players[this.playerId].kills = nextKills;
          outcome.attackerKills = nextKills;
          if (killLimit > 0 && nextKills >= killLimit) {
            outcome.matchWon = true;
            room.status = 'ended';
            room.winnerId = this.playerId;
            room.winnerName = attackerName || me.nickname;
          }
        }
      }
      this._demoWrite(this.roomCode, room);
    }

    const event = {
      id: genId('ev'),
      type: outcome.killed ? 'kill' : 'hit',
      attackerId: this.playerId,
      attackerName: attackerName || me.nickname,
      targetId: resolvedTargetId,
      targetName: outcome.targetName,
      damage: outcome.finalDamage,
      isHeadshot: !!isHeadshot,
      shielded: outcome.shielded,
      createdAt: now
    };

    if (this.useFirebase) {
      await push(ref(this.db, `rooms/${this.roomCode}/events`), event).catch(() => {});
      if (outcome.matchWon) {
        await update(ref(this.db, `rooms/${this.roomCode}`), {
          status: 'ended',
          winnerId: this.playerId,
          winnerName: attackerName || me.nickname
        }).catch(() => {});
      }
    } else {
      this._demoEmitEvent(this.roomCode, event);
    }

    return { ...outcome, event };
  }

  /**
   * Activates Energy Shield (60% incoming damage reduction) for durationMs.
   */
  async activateShield(durationMs = 5000) {
    if (!this.roomCode || !this.playerId) return null;
    const shieldUntil = this.getServerNow() + durationMs;
    await this.updatePlayerState({ shieldUntil });
    return shieldUntil;
  }

  /**
   * Throws a tactical EMP/Frag grenade hitting up to 2 alive online opponents atomically.
   */
  async sendGrenadeEvent({ damage = 52, attackerName } = {}) {
    if (!this.roomCode || !this.latestRoom) return { hits: [] };
    const me = this.latestRoom.players?.[this.playerId];
    if (!me || !me.alive) return { hits: [] };

    const safeDamage = Math.min(100, Math.max(1, Math.round(Number(damage) || 52)));
    const now = this.getServerNow();

    const opponents = Object.values(this.latestRoom.players || {}).filter((p) => {
      if (p.id === this.playerId || !p.alive) return false;
      if (me.team !== 'ffa' && p.team === me.team) return false;
      return true;
    });
    const targets = (opponents.filter((p) => p.online !== false).length > 0
      ? opponents.filter((p) => p.online !== false)
      : opponents
    ).slice(0, 2);

    if (targets.length === 0) return { hits: [] };
    const targetIds = targets.map((t) => t.id);
    const hits = [];

    const applyToPlayers = (players) => {
      if (!players) return;
      targetIds.forEach((tid) => {
        const target = players[tid];
        if (!target || !target.alive) return;
        if ((target.spawnProtectedUntil || 0) > now) return;
        const shielded = (target.shieldUntil || 0) > now;
        const finalDamage = shielded ? Math.max(1, Math.round(safeDamage * 0.4)) : safeDamage;
        const nextHp = Math.max(0, (target.hp ?? target.maxHp ?? 500) - finalDamage);
        target.hp = nextHp;
        let killed = false;
        if (players[this.playerId]) {
          players[this.playerId].damageDealt = (players[this.playerId].damageDealt || 0) + finalDamage;
        }
        if (nextHp <= 0) {
          target.alive = false;
          target.deaths = (target.deaths || 0) + 1;
          killed = true;
          if (players[this.playerId]) {
            players[this.playerId].kills = (players[this.playerId].kills || 0) + 1;
          }
        }
        hits.push({
          targetId: tid,
          targetName: target.nickname || 'Đối thủ',
          damage: finalDamage,
          shielded,
          killed
        });
      });
      return players;
    };

    if (this.useFirebase) {
      await runTransaction(ref(this.db, `rooms/${this.roomCode}/players`), applyToPlayers);
    } else {
      const room = this._demoRead(this.roomCode);
      if (room && room.players) {
        applyToPlayers(room.players);
        this._demoWrite(this.roomCode, room);
      }
    }

    for (const h of hits) {
      const ev = {
        id: genId('ev'),
        type: h.killed ? 'kill' : 'grenade',
        attackerId: this.playerId,
        attackerName: attackerName || me.nickname,
        targetId: h.targetId,
        targetName: h.targetName,
        damage: h.damage,
        isHeadshot: false,
        shielded: h.shielded,
        isGrenade: true,
        createdAt: now
      };
      if (this.useFirebase) {
        await push(ref(this.db, `rooms/${this.roomCode}/events`), ev).catch(() => {});
      } else {
        this._demoEmitEvent(this.roomCode, ev);
      }
    }

    return { hits };
  }

  /**
   * Atomic heal via runTransaction so heal never conflicts with simultaneous incoming shots.
   */
  async applyHeal(amount) {
    if (!this.roomCode || !this.playerId) return null;
    if (this.useFirebase) {
      let newHp = null;
      await runTransaction(ref(this.db, `rooms/${this.roomCode}/players/${this.playerId}`), (p) => {
        if (!p || !p.alive) return;
        const maxHp = p.maxHp || 500;
        p.hp = Math.min(maxHp, (p.hp || 0) + amount);
        newHp = p.hp;
        return p;
      });
      return newHp;
    }
    const room = this._demoRead(this.roomCode);
    const p = room?.players?.[this.playerId];
    if (!p || !p.alive) return null;
    p.hp = Math.min(p.maxHp || 500, (p.hp || 0) + amount);
    this._demoWrite(this.roomCode, room);
    return p.hp;
  }

  async respawnPlayer(protectionMs = 3000) {
    if (!this.roomCode || !this.playerId) return;
    const maxHp = this.latestRoom?.settings?.maxHp || 500;
    const protectUntil = this.getServerNow() + protectionMs;
    await this.updatePlayerState({
      hp: maxHp,
      alive: true,
      spawnProtectedUntil: protectUntil,
      shieldUntil: 0
    });
    return { hp: maxHp, spawnProtectedUntil: protectUntil };
  }

  async returnToLobby() {
    if (!this.roomCode) return;
    const maxHp = this.latestRoom?.settings?.maxHp || 500;
    if (this.useFirebase) {
      const updates = {
        [`rooms/${this.roomCode}/status`]: 'lobby',
        [`rooms/${this.roomCode}/countdownStart`]: null,
        [`rooms/${this.roomCode}/startTime`]: null
      };
      Object.keys(this.latestRoom?.players || {}).forEach((pid) => {
        updates[`rooms/${this.roomCode}/players/${pid}/hp`] = maxHp;
        updates[`rooms/${this.roomCode}/players/${pid}/alive`] = true;
        updates[`rooms/${this.roomCode}/players/${pid}/spawnProtectedUntil`] = 0;
        updates[`rooms/${this.roomCode}/players/${pid}/shieldUntil`] = 0;
      });
      await update(ref(this.db), updates);
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room) return;
      room.status = 'lobby';
      room.countdownStart = null;
      room.startTime = null;
      Object.keys(room.players || {}).forEach((pid) => {
        room.players[pid].hp = maxHp;
        room.players[pid].alive = true;
        room.players[pid].spawnProtectedUntil = 0;
        room.players[pid].shieldUntil = 0;
      });
      this._demoWrite(this.roomCode, room);
    }
  }

  async leaveRoom() {
    const code = this.roomCode;
    const pid = this.playerId;
    this._stopPresence();
    this._unsubscribe();
    this.roomCode = null;
    this.playerId = null;
    this.latestRoom = null;
    this._clearSession(code);

    if (!code || !pid) return;

    if (this.useFirebase) {
      await remove(ref(this.db, `rooms/${code}/players/${pid}`)).catch(() => {});
    } else {
      const room = this._demoRead(code);
      if (room && room.players) {
        delete room.players[pid];
        const remainingIds = Object.keys(room.players);
        if (remainingIds.length === 0) {
          localStorage.removeItem(`${DEMO_PREFIX}${code}`);
        } else {
          if (room.hostId === pid) {
            const nextHost = remainingIds[0];
            room.hostId = nextHost;
            room.players[nextHost].isHost = true;
          }
          this._demoWrite(code, room);
        }
      }
    }
  }

  onRoomChange(cb) {
    this.roomListeners.add(cb);
    return () => this.roomListeners.delete(cb);
  }

  onHitEvent(cb) {
    this.eventListeners.add(cb);
    return () => this.eventListeners.delete(cb);
  }

  _emitRoom(room) {
    this.latestRoom = room;
    this.roomListeners.forEach((cb) => cb(room));
  }

  _emitEvent(event) {
    if (!event || !event.id || this.seenEvents.has(event.id)) return;
    if ((event.createdAt || 0) < this.joinedAt - 1000) return;
    this.seenEvents.add(event.id);
    if (this.seenEvents.size > 250) {
      const first = this.seenEvents.values().next().value;
      this.seenEvents.delete(first);
    }
    this.eventListeners.forEach((cb) => cb(event));
  }

  _unsubscribe() {
    this.unsubscribers.forEach((fn) => fn());
    this.unsubscribers = [];
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
  }

  _subscribe(code) {
    this._unsubscribe();
    this.seenEvents.clear();
    const listenFrom = this.joinedAt;

    if (this.useFirebase) {
      const unsubRoom = onValue(ref(this.db, `rooms/${code}`), (snap) => {
        if (snap.exists()) this._emitRoom(snap.val());
      });
      const eventsQuery = query(
        ref(this.db, `rooms/${code}/events`),
        orderByChild('createdAt'),
        startAt(listenFrom)
      );
      const unsubEvents = onChildAdded(eventsQuery, (snap) => {
        const ev = snap.val();
        if (ev) this._emitEvent(ev);
      });
      this.unsubscribers.push(unsubRoom, unsubEvents);
    } else {
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(`ar_fps_${code}`);
        this.channel.onmessage = (e) => {
          const msg = e.data;
          if (!msg || msg.roomCode !== code) return;
          if (msg.type === 'room_update' && msg.room) {
            this._emitRoom(msg.room);
          } else if (msg.type === 'hit_event' && msg.event) {
            this._emitEvent(msg.event);
          }
        };
      }
      const onStorage = (e) => {
        if (e.key === `${DEMO_PREFIX}${code}` && e.newValue) {
          const parsed = safeParse(e.newValue);
          if (parsed) this._emitRoom(parsed);
        }
      };
      window.addEventListener('storage', onStorage);
      this.unsubscribers.push(() => window.removeEventListener('storage', onStorage));
    }
  }
}
