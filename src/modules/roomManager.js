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
  onChildAdded
} from 'firebase/database';
import { firebaseConfig, isFirebaseConfigured } from '../config/firebaseConfig.js';

const DEMO_PREFIX = 'ar_fps_demo_room_';
const SESSION_PLAYER_PREFIX = 'ar_fps_player_';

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
 * Dual-backend realtime room manager:
 * - Uses Firebase Realtime Database when firebaseConfig is configured.
 * - Falls back seamlessly to localStorage + BroadcastChannel (Demo Mode).
 */
export class RoomManager {
  constructor() {
    this.useFirebase = isFirebaseConfigured();
    this.db = null;
    if (this.useFirebase) {
      const app = initializeApp(firebaseConfig);
      this.db = getDatabase(app);
    }

    this.roomCode = null;
    this.playerId = null;
    this.channel = null;
    this.unsubscribers = [];
    this.seenEvents = new Set();
    this.roomListeners = new Set();
    this.eventListeners = new Set();
    this.latestRoom = null;
  }

  getModeLabel() {
    return this.useFirebase ? 'firebase' : 'demo';
  }

  _sessionKey(code) {
    return `${SESSION_PLAYER_PREFIX}${code}`;
  }

  _getSavedPlayerId(code) {
    return sessionStorage.getItem(this._sessionKey(code));
  }

  _savePlayerId(code, id) {
    sessionStorage.setItem(this._sessionKey(code), id);
  }

  _clearPlayerId(code) {
    sessionStorage.removeItem(this._sessionKey(code));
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

  /* ---- Public API ---- */
  async createRoom(hostInfo, settings = {}) {
    const cleanSettings = {
      maxPlayers: Number(settings.maxPlayers) || 6,
      durationSec: Number(settings.durationSec) || 180,
      maxHp: Number(settings.maxHp) || 500
    };

    let code = genRoomCode();
    if (this.useFirebase) {
      for (let i = 0; i < 5; i++) {
        const snap = await get(ref(this.db, `rooms/${code}`));
        if (!snap.exists()) break;
        code = genRoomCode();
      }
    } else {
      for (let i = 0; i < 5; i++) {
        if (!this._demoRead(code)) break;
        code = genRoomCode();
      }
    }

    const playerId = genId('p');
    const now = Date.now();
    const player = {
      id: playerId,
      nickname: hostInfo.nickname,
      team: hostInfo.team || 'ffa',
      hp: cleanSettings.maxHp,
      maxHp: cleanSettings.maxHp,
      kills: 0,
      deaths: 0,
      alive: true,
      isHost: true,
      joinedAt: now
    };

    const room = {
      code,
      hostId: playerId,
      status: 'lobby', // lobby | countdown | playing | ended
      countdownStart: null,
      matchEndAt: null,
      settings: cleanSettings,
      players: { [playerId]: player },
      createdAt: now
    };

    this.roomCode = code;
    this.playerId = playerId;
    this._savePlayerId(code, playerId);

    if (this.useFirebase) {
      await set(ref(this.db, `rooms/${code}`), room);
    } else {
      this._demoWrite(code, room);
    }

    this._subscribe(code);
    return { roomCode: code, playerId, room, reconnected: false };
  }

  async joinRoom(rawCode, playerInfo) {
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
    let playerId = null;
    let reconnected = false;

    if (savedId && existingPlayers[savedId]) {
      // Auto-reconnect preserving HP, kills, deaths
      playerId = savedId;
      reconnected = true;
      const patch = {
        nickname: playerInfo.nickname || existingPlayers[savedId].nickname,
        team: playerInfo.team || existingPlayers[savedId].team
      };
      if (this.useFirebase) {
        await update(ref(this.db, `rooms/${code}/players/${playerId}`), patch);
      } else {
        room.players[playerId] = { ...existingPlayers[savedId], ...patch };
        this._demoWrite(code, room);
      }
    } else {
      const count = Object.keys(existingPlayers).length;
      if (count >= (room.settings?.maxPlayers || 6)) {
        throw new Error('Phòng đã đầy.');
      }

      playerId = genId('p');
      const maxHp = room.settings?.maxHp || 500;
      const newPlayer = {
        id: playerId,
        nickname: playerInfo.nickname,
        team: playerInfo.team || 'ffa',
        hp: maxHp,
        maxHp,
        kills: 0,
        deaths: 0,
        alive: true,
        isHost: false,
        joinedAt: Date.now()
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
    this._savePlayerId(code, playerId);
    this._subscribe(code);

    const freshRoom = this.useFirebase
      ? (await get(ref(this.db, `rooms/${code}`))).val()
      : this._demoRead(code);

    this.latestRoom = freshRoom;
    return { roomCode: code, playerId, room: freshRoom, reconnected };
  }

  async updateSettings(settings) {
    if (!this.roomCode) return;
    const clean = {
      maxPlayers: Number(settings.maxPlayers) || 6,
      durationSec: Number(settings.durationSec) || 180,
      maxHp: Number(settings.maxHp) || 500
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
    const now = Date.now();
    const countdownMs = 3200;
    const durationMs = (this.latestRoom.settings?.durationSec || 180) * 1000;
    const maxHp = this.latestRoom.settings?.maxHp || 500;
    const matchEndAt = now + countdownMs + durationMs;

    if (this.useFirebase) {
      const updates = {
        [`rooms/${this.roomCode}/status`]: 'countdown',
        [`rooms/${this.roomCode}/countdownStart`]: now,
        [`rooms/${this.roomCode}/matchEndAt`]: matchEndAt
      };
      Object.keys(this.latestRoom.players || {}).forEach((pid) => {
        updates[`rooms/${this.roomCode}/players/${pid}/hp`] = maxHp;
        updates[`rooms/${this.roomCode}/players/${pid}/maxHp`] = maxHp;
        updates[`rooms/${this.roomCode}/players/${pid}/kills`] = 0;
        updates[`rooms/${this.roomCode}/players/${pid}/deaths`] = 0;
        updates[`rooms/${this.roomCode}/players/${pid}/alive`] = true;
      });
      await update(ref(this.db), updates);
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room) return;
      room.status = 'countdown';
      room.countdownStart = now;
      room.matchEndAt = matchEndAt;
      Object.keys(room.players || {}).forEach((pid) => {
        room.players[pid].hp = maxHp;
        room.players[pid].maxHp = maxHp;
        room.players[pid].kills = 0;
        room.players[pid].deaths = 0;
        room.players[pid].alive = true;
      });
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

  /**
   * Sends a hit event. When targetId is omitted, selects an alive opponent
   * (respecting team mode) so real-world AR shots without QR tags still sync cleanly.
   */
  async sendHitEvent({ targetId = null, damage, isHeadshot, attackerName }) {
    if (!this.roomCode || !this.latestRoom) return null;
    const me = this.latestRoom.players?.[this.playerId];
    if (!me) return null;

    let resolvedTargetId = targetId;
    if (!resolvedTargetId) {
      const candidates = Object.values(this.latestRoom.players || {}).filter((p) => {
        if (p.id === this.playerId || !p.alive) return false;
        if (me.team !== 'ffa' && p.team === me.team) return false;
        return true;
      });
      if (candidates.length === 0) return null;
      // Pick opponent with lowest HP or random
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      resolvedTargetId = pick.id;
    }

    const event = {
      id: genId('ev'),
      type: 'hit',
      attackerId: this.playerId,
      attackerName: attackerName || me.nickname,
      targetId: resolvedTargetId,
      damage,
      isHeadshot: !!isHeadshot,
      createdAt: Date.now()
    };

    if (this.useFirebase) {
      await push(ref(this.db, `rooms/${this.roomCode}/events`), event);
    } else {
      this._demoEmitEvent(this.roomCode, event);
    }
    return event;
  }

  async returnToLobby() {
    if (!this.roomCode) return;
    const maxHp = this.latestRoom?.settings?.maxHp || 500;
    if (this.useFirebase) {
      const updates = {
        [`rooms/${this.roomCode}/status`]: 'lobby',
        [`rooms/${this.roomCode}/countdownStart`]: null,
        [`rooms/${this.roomCode}/matchEndAt`]: null
      };
      Object.keys(this.latestRoom?.players || {}).forEach((pid) => {
        updates[`rooms/${this.roomCode}/players/${pid}/hp`] = maxHp;
        updates[`rooms/${this.roomCode}/players/${pid}/alive`] = true;
      });
      await update(ref(this.db), updates);
    } else {
      const room = this._demoRead(this.roomCode);
      if (!room) return;
      room.status = 'lobby';
      room.countdownStart = null;
      room.matchEndAt = null;
      Object.keys(room.players || {}).forEach((pid) => {
        room.players[pid].hp = maxHp;
        room.players[pid].alive = true;
      });
      this._demoWrite(this.roomCode, room);
    }
  }

  async leaveRoom() {
    const code = this.roomCode;
    const pid = this.playerId;
    this._unsubscribe();
    this.roomCode = null;
    this.playerId = null;
    this.latestRoom = null;

    if (!code || !pid) return;
    this._clearPlayerId(code);

    if (this.useFirebase) {
      await remove(ref(this.db, `rooms/${code}/players/${pid}`)).catch(() => {});
    } else {
      const room = this._demoRead(code);
      if (room && room.players) {
        delete room.players[pid];
        if (Object.keys(room.players).length === 0) {
          localStorage.removeItem(`${DEMO_PREFIX}${code}`);
        } else {
          if (room.hostId === pid) {
            const nextHost = Object.keys(room.players)[0];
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
    this.seenEvents.add(event.id);
    if (this.seenEvents.size > 200) {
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
    const joinCutoff = Date.now() - 2500;

    if (this.useFirebase) {
      const unsubRoom = onValue(ref(this.db, `rooms/${code}`), (snap) => {
        if (snap.exists()) this._emitRoom(snap.val());
      });
      const unsubEvents = onChildAdded(ref(this.db, `rooms/${code}/events`), (snap) => {
        const ev = snap.val();
        if (ev && (ev.createdAt || 0) >= joinCutoff) {
          this._emitEvent(ev);
        }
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
