import QRCode from 'qrcode';
import { audioManager } from './modules/audioManager.js';
import { RoomManager } from './modules/roomManager.js';
import { CameraAI } from './modules/cameraAI.js';
import { CombatHud } from './modules/combatHud.js';
import { GeoTracker } from './modules/geoTracker.js';

const NICKNAME_KEY = 'ar_fps_nickname';
const TEAM_KEY = 'ar_fps_team';
const SHIRT_KEY = 'ar_fps_shirt_color';
const WEAPON_KEY = 'ar_fps_weapon';
const PERF_KEY = 'ar_fps_perf_mode';

const TEAM_LABELS = {
  ffa: 'FFA',
  red: 'Đỏ',
  blue: 'Xanh',
  green: 'Lục'
};

const SHIRT_LABELS = {
  red: 'Đỏ',
  blue: 'Xanh',
  green: 'Lục',
  yellow: 'Vàng',
  white: 'Trắng',
  black: 'Đen'
};

const roomManager = new RoomManager();
const geoTracker = new GeoTracker({
  onUpdate: (snap) => {
    if (roomManager.roomCode) {
      roomManager.updateGeo(snap).catch(() => {});
    }
  }
});
const cameraAI = new CameraAI(
  document.getElementById('camera-feed'),
  document.getElementById('ar-overlay'),
  (state, text) => {
    const badge = document.getElementById('hud-ai-badge');
    badge.className = `ai-badge ${state}`;
    badge.textContent = text;
  }
);
const combatHud = new CombatHud({
  cameraAI,
  roomManager,
  geoTracker,
  onStatsUpdate: () => renderScoreboard()
});

const screens = {
  entry: document.getElementById('screen-entry'),
  lobby: document.getElementById('screen-lobby'),
  game: document.getElementById('screen-game')
};

const el = {
  backendBadge: document.getElementById('backend-badge'),
  nickname: document.getElementById('input-nickname'),
  roomCodeInput: document.getElementById('input-room-code'),
  entryError: document.getElementById('entry-error'),
  teamChips: Array.from(document.querySelectorAll('.team-chip')),
  shirtChips: Array.from(document.querySelectorAll('.shirt-chip')),
  weaponChips: Array.from(document.querySelectorAll('.weapon-chip')),
  btnCreate: document.getElementById('btn-create-room'),
  btnJoin: document.getElementById('btn-join-room'),
  lobbyCode: document.getElementById('lobby-room-code'),
  qrCanvas: document.getElementById('qr-canvas'),
  btnCopyLink: document.getElementById('btn-copy-link'),
  copyFeedback: document.getElementById('copy-feedback'),
  playerList: document.getElementById('lobby-player-list'),
  playerCount: document.getElementById('lobby-player-count'),
  maxCount: document.getElementById('lobby-max-count'),
  settingMaxPlayers: document.getElementById('setting-max-players'),
  settingDuration: document.getElementById('setting-duration'),
  settingMaxHp: document.getElementById('setting-max-hp'),
  settingKillLimit: document.getElementById('setting-kill-limit'),
  hostWaitNote: document.getElementById('host-wait-note'),
  btnStart: document.getElementById('btn-start-match'),
  btnLeave: document.getElementById('btn-leave-room'),
  hudTimer: document.getElementById('hud-timer'),
  btnPause: document.getElementById('btn-pause'),
  btnResume: document.getElementById('btn-resume'),
  btnToggleBoxes: document.getElementById('btn-toggle-boxes'),
  btnToggleWeapon: document.getElementById('btn-toggle-weapon'),
  btnTogglePerf: document.getElementById('btn-toggle-perf'),
  weaponRig: document.getElementById('weapon-rig'),
  btnExitMatch: document.getElementById('btn-exit-match'),
  pauseModal: document.getElementById('pause-modal'),
  btnFire: document.getElementById('btn-fire'),
  btnAim: document.getElementById('btn-aim'),
  btnHeal: document.getElementById('btn-heal'),
  btnShield: document.getElementById('btn-shield'),
  btnGrenade: document.getElementById('btn-grenade'),
  btnSwitchWeapon: document.getElementById('btn-switch-weapon'),
  btnReload: document.getElementById('btn-reload'),
  countdownOverlay: document.getElementById('countdown-overlay'),
  countdownNumber: document.getElementById('countdown-number'),
  cameraErrorModal: document.getElementById('camera-error-modal'),
  cameraErrorMsg: document.getElementById('camera-error-msg'),
  btnRetryCam: document.getElementById('btn-retry-camera'),
  btnContinueNoCam: document.getElementById('btn-continue-nocam'),
  btnHudScoreboard: document.getElementById('btn-hud-scoreboard'),
  scoreboardModal: document.getElementById('scoreboard-modal'),
  scoreboardTitle: document.getElementById('scoreboard-title'),
  scoreboardBody: document.getElementById('scoreboard-body'),
  btnCloseScoreboard: document.getElementById('btn-close-scoreboard'),
  btnBackLobby: document.getElementById('btn-back-lobby'),
  toast: document.getElementById('toast'),
  btnDismissRotate: document.getElementById('btn-dismiss-rotate')
};

let selectedTeam = localStorage.getItem(TEAM_KEY) || 'ffa';
let selectedShirt = localStorage.getItem(SHIRT_KEY) || 'red';
let selectedWeapon = localStorage.getItem(WEAPON_KEY) || 'carbine';
let activeScreen = 'entry';
let countdownInterval = null;
let matchTimerInterval = null;
let radarInterval = null;
let toastTimeout = null;
let cameraReady = false;
let currentStatus = 'lobby';
let boxesVisible = true;
let showWeapon = true;
let perfMode = localStorage.getItem(PERF_KEY) || 'auto';

function applyPerfMode(mode) {
  perfMode = mode;
  localStorage.setItem(PERF_KEY, mode);
  const isLow = cameraAI.setPerformanceMode(mode);
  document.body.classList.toggle('perf-low', isLow);
  if (el.btnTogglePerf) {
    const label = mode === 'low' ? 'MƯỢT (MÁY YẾU)' : mode === 'high' ? 'CAO' : `TỰ ĐỘNG (${isLow ? 'MƯỢT' : 'CAO'})`;
    el.btnTogglePerf.textContent = `Chế độ mượt: ${label}`;
  }
}
let wakeLockSentinel = null;
let aiPreloadStarted = false;

function showScreen(name) {
  activeScreen = name;
  Object.entries(screens).forEach(([key, sec]) => {
    sec.classList.toggle('active', key === name);
  });
  document.body.classList.toggle('require-landscape', name === 'game');
  updateOrientationOverlay();
}

function updateOrientationOverlay() {
  const isPortrait = window.innerHeight > window.innerWidth;
  document.body.classList.toggle('is-portrait', isPortrait);
}

function showToast(msg, duration = 2600) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => el.toast.classList.add('hidden'), duration);
}

function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function getValidatedProfile() {
  const nickname = el.nickname.value.trim().slice(0, 20);
  if (!nickname) {
    el.entryError.textContent = 'Vui lòng nhập Nickname trước khi vào phòng.';
    el.entryError.classList.remove('hidden');
    el.nickname.focus();
    return null;
  }
  el.entryError.classList.add('hidden');
  localStorage.setItem(NICKNAME_KEY, nickname);
  localStorage.setItem(TEAM_KEY, selectedTeam);
  localStorage.setItem(SHIRT_KEY, selectedShirt);
  localStorage.setItem(WEAPON_KEY, selectedWeapon);
  return { nickname, team: selectedTeam, shirtColor: selectedShirt, weapon: selectedWeapon };
}

async function lockLandscape() {
  try {
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen().catch(() => {});
    }
  } catch {
    // Unsupported fullscreen on some iOS Safari views
  }
  try {
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
      await screen.orientation.lock('landscape').catch(() => {});
    }
  } catch {
    // iOS Safari does not support orientation lock
  }
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
    }
  } catch {
    // Ignored when battery saver blocks wakeLock
  }
}

function releaseWakeLock() {
  if (wakeLockSentinel) {
    wakeLockSentinel.release().catch(() => {});
    wakeLockSentinel = null;
  }
}

function preloadAIInBackground() {
  if (aiPreloadStarted) return;
  aiPreloadStarted = true;
  cameraAI.loadModel().catch(() => {});
}

async function renderInviteQR(code) {
  const url = `${window.location.origin}${window.location.pathname}?room=${code}`;
  try {
    await QRCode.toCanvas(el.qrCanvas, url, {
      width: 160,
      margin: 1,
      color: { dark: '#090d16', light: '#ffffff' }
    });
  } catch {
    // Ignore QR error
  }
  return url;
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[ch]);
}

function renderLobby(room) {
  if (!room) return;
  const players = Object.values(room.players || {}).sort(
    (a, b) => (a.joinedAt || 0) - (b.joinedAt || 0)
  );
  const isHost = room.hostId === roomManager.playerId;

  el.lobbyCode.textContent = room.code;
  el.playerCount.textContent = String(players.length);
  el.maxCount.textContent = String(room.settings?.maxPlayers || 6);

  el.settingMaxPlayers.value = String(room.settings?.maxPlayers || 6);
  el.settingDuration.value = String(room.settings?.durationSec || 180);
  el.settingMaxHp.value = String(room.settings?.maxHp || 500);
  if (el.settingKillLimit) {
    el.settingKillLimit.value = String(room.settings?.killLimit ?? 5);
  }

  el.settingMaxPlayers.disabled = !isHost;
  el.settingDuration.disabled = !isHost;
  el.settingMaxHp.disabled = !isHost;
  if (el.settingKillLimit) el.settingKillLimit.disabled = !isHost;
  el.btnStart.classList.toggle('hidden', !isHost);
  el.hostWaitNote.classList.toggle('hidden', isHost);

  el.playerList.innerHTML = '';
  players.forEach((p) => {
    const li = document.createElement('li');
    const geoLabel = p.geo?.lat != null ? ` · GPS ±${p.geo.accuracy || 0}m` : '';
    li.className = `player-item${p.online === false ? ' offline' : ''}`;
    li.innerHTML = `
      <span class="player-meta">
        <span class="swatch sw-${p.shirtColor || 'red'}" title="Áo ${SHIRT_LABELS[p.shirtColor] || 'Đỏ'}"></span>
        <span>${escapeHtml(p.nickname)}</span>
        ${p.id === roomManager.playerId ? '<span class="badge-you">BẠN</span>' : ''}
        ${p.online === false ? '<span class="badge-offline">OFFLINE</span>' : ''}
      </span>
      <span class="player-meta">
        ${p.isHost ? '<span class="badge-host">HOST</span>' : ''}
        <small style="color:var(--text-muted)">${TEAM_LABELS[p.team] || 'FFA'} · Áo ${SHIRT_LABELS[p.shirtColor] || 'Đỏ'}${geoLabel}</small>
      </span>
    `;
    el.playerList.appendChild(li);
  });
}

function renderScoreboard(titleOverride = null, showBackLobby = false) {
  const room = roomManager.latestRoom;
  if (!room) return;
  if (titleOverride) el.scoreboardTitle.textContent = titleOverride;
  el.btnBackLobby.classList.toggle('hidden', !showBackLobby);

  const players = Object.values(room.players || {}).sort(
    (a, b) =>
      (b.kills || 0) - (a.kills || 0) ||
      (b.damageDealt || 0) - (a.damageDealt || 0) ||
      (a.deaths || 0) - (b.deaths || 0)
  );
  el.scoreboardBody.innerHTML = '';
  players.forEach((p, idx) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td style="text-align:left;font-weight:700">${escapeHtml(p.nickname)}${
        p.id === roomManager.playerId ? ' <small style="color:var(--accent-cyan)">(Bạn)</small>' : ''
      }</td>
      <td><span class="swatch sw-${p.shirtColor || 'red'}"></span> ${TEAM_LABELS[p.team] || 'FFA'}</td>
      <td style="color:#4ade80;font-weight:800">${p.kills || 0}</td>
      <td style="color:#fb7185;font-weight:800">${p.deaths || 0}</td>
      <td style="color:var(--accent-gold);font-weight:700">${p.damageDealt || 0}</td>
      <td>${p.hp ?? 0}</td>
    `;
    el.scoreboardBody.appendChild(tr);
  });
}

async function initGameCameraAndAI() {
  if (cameraReady) {
    cameraAI.startDetectionLoop();
    return;
  }
  try {
    await cameraAI.startCamera();
    el.cameraErrorModal.classList.add('hidden');
    cameraReady = true;
    cameraAI.startDetectionLoop();
    cameraAI.loadModel().catch(() => {});
  } catch (err) {
    // Automatically enable Mock Camera if device has no camera hardware
    if (/Không tìm thấy camera/i.test(err.message)) {
      cameraAI.enablePracticeMode();
      cameraAI.startDetectionLoop();
      cameraReady = true;
      showToast('Không có camera — Đã bật Chế độ luyện tập (Mock Camera)');
      return;
    }
    el.cameraErrorMsg.textContent = err.message;
    el.cameraErrorModal.classList.remove('hidden');
  }
}

function stopMatchTimers() {
  if (countdownInterval) {
    clearInterval(countdownInterval);
    countdownInterval = null;
  }
  if (matchTimerInterval) {
    clearInterval(matchTimerInterval);
    matchTimerInterval = null;
  }
  if (radarInterval) {
    clearInterval(radarInterval);
    radarInterval = null;
  }
}

function startRadarLoop() {
  if (radarInterval) clearInterval(radarInterval);
  combatHud.renderRadarAndLock();
  const intervalMs = cameraAI.lowEndMode ? 480 : 280;
  radarInterval = setInterval(() => {
    if (activeScreen === 'game') {
      combatHud.renderRadarAndLock();
    }
  }, intervalMs);
}

function enterCountdownAndPlay(room) {
  stopMatchTimers();
  showScreen('game');
  lockLandscape();
  requestWakeLock();
  el.scoreboardModal.classList.add('hidden');
  el.pauseModal.classList.add('hidden');

  const maxHp = room.settings?.maxHp || 500;
  combatHud.resetForMatch(maxHp, selectedWeapon);
  combatHud.setEnabled(false);
  geoTracker.start();
  startRadarLoop();
  initGameCameraAndAI();

  let lastCount = -1;
  el.countdownOverlay.classList.remove('hidden');

  countdownInterval = setInterval(() => {
    const startMs = room.countdownStart || roomManager.getServerNow();
    const elapsed = roomManager.getServerNow() - startMs;
    const remSec = Math.ceil((3000 - elapsed) / 1000);

    if (remSec > 0) {
      if (remSec !== lastCount) {
        lastCount = remSec;
        el.countdownNumber.textContent = String(remSec);
        el.countdownNumber.style.animation = 'none';
        void el.countdownNumber.offsetWidth;
        el.countdownNumber.style.animation = '';
        audioManager.playCountdown(false);
      }
    } else {
      clearInterval(countdownInterval);
      countdownInterval = null;
      el.countdownNumber.textContent = 'GO!';
      audioManager.playCountdown(true);
      setTimeout(() => {
        el.countdownOverlay.classList.add('hidden');
        combatHud.setEnabled(true);
      }, 420);

      if (room.hostId === roomManager.playerId && room.status === 'countdown') {
        roomManager.beginPlaying();
      }
      startMatchClock(room);
    }
  }, 120);
}

/**
 * Synchronized match timer based on serverTimestamp `startTime` + `serverTimeOffset`.
 */
function startMatchClock(room) {
  if (matchTimerInterval) clearInterval(matchTimerInterval);
  const updateClock = () => {
    const latest = roomManager.latestRoom || room;
    const durationSec = latest.settings?.durationSec || 180;
    const startTime = latest.startTime || roomManager.getServerNow();
    const remaining = Math.max(
      0,
      Math.ceil(durationSec - (roomManager.getServerNow() - startTime) / 1000)
    );
    el.hudTimer.textContent = formatClock(remaining);
    el.hudTimer.classList.toggle('urgent', remaining <= 20);
    if (remaining <= 0) {
      clearInterval(matchTimerInterval);
      matchTimerInterval = null;
      combatHud.setEnabled(false);
      if (latest.hostId === roomManager.playerId && latest.status === 'playing') {
        roomManager.setRoomStatus('ended');
      }
      renderScoreboard('HẾT GIỜ — KẾT QUẢ TRẬN ĐẤU', true);
      el.scoreboardModal.classList.remove('hidden');
    }
  };
  updateClock();
  matchTimerInterval = setInterval(updateClock, 500);
}

function handleRoomUpdate(room) {
  if (!room) return;
  const prevStatus = currentStatus;
  currentStatus = room.status;

  if (room.status === 'lobby') {
    stopMatchTimers();
    combatHud.setEnabled(false);
    combatHud.clearTimers();
    cameraAI.stopCamera();
    cameraReady = false;
    releaseWakeLock();
    el.scoreboardModal.classList.add('hidden');
    el.pauseModal.classList.add('hidden');
    el.countdownOverlay.classList.add('hidden');
    renderLobby(room);
    preloadAIInBackground();
    geoTracker.start();
    if (activeScreen !== 'lobby') {
      showScreen('lobby');
      renderInviteQR(room.code);
    }
  } else if (room.status === 'countdown' && prevStatus !== 'countdown') {
    enterCountdownAndPlay(room);
  } else if (room.status === 'playing') {
    const me = room.players?.[roomManager.playerId];
    if (activeScreen !== 'game') {
      // Seamless reconnect into ongoing match
      showScreen('game');
      lockLandscape();
      requestWakeLock();
      geoTracker.start();
      startRadarLoop();
      combatHud.resetForMatch(room.settings?.maxHp || 500, me?.weapon || selectedWeapon);
      if (me) combatHud.syncLocalPlayer(me);
      combatHud.setEnabled(true);
      initGameCameraAndAI();
      startMatchClock(room);
    } else {
      if (me) combatHud.syncLocalPlayer(me);
      if (prevStatus !== 'playing') startMatchClock(room);
    }
  } else if (room.status === 'ended') {
    stopMatchTimers();
    combatHud.setEnabled(false);
    releaseWakeLock();
    const endTitle = room.winnerName
      ? `CHIẾN THẮNG: ${room.winnerName.toUpperCase()}!`
      : 'HẾT GIỜ — KẾT QUẢ TRẬN ĐẤU';
    renderScoreboard(endTitle, true);
    el.scoreboardModal.classList.remove('hidden');
  }
}

function handleHitEvent(event) {
  if (event.type !== 'hit' && event.type !== 'kill' && event.type !== 'grenade') return;
  if (event.targetId === roomManager.playerId) {
    combatHud.handleIncomingHit(event);
  } else if (event.type === 'kill') {
    const tag = event.isGrenade ? ' (EMP)' : event.isHeadshot ? ' (HEADSHOT)' : '';
    combatHud.addKillFeed(`${event.attackerName} hạ ${event.targetName || 'đối thủ'}${tag}`);
  } else if (event.attackerId === roomManager.playerId) {
    const tag = event.isGrenade ? ' [EMP]' : event.isHeadshot ? ' CRIT!' : '';
    combatHud.addKillFeed(
      `Trúng ${event.targetName || 'đối thủ'} -${event.damage}${tag}`
    );
  }
}

function bindEvents() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  // Unlock AudioContext on first user interaction (iOS Safari requirement)
  const unlockOnce = () => audioManager.unlock();
  ['touchstart', 'pointerdown', 'click'].forEach((evt) => {
    document.addEventListener(evt, unlockOnce, { once: true, passive: true });
  });

  // Pause AI inference when tab hidden / screen locked; re-acquire WakeLock on return
  document.addEventListener('visibilitychange', () => {
    const hidden = document.hidden;
    cameraAI.setTabHidden(hidden);
    if (!hidden && activeScreen === 'game') {
      requestWakeLock();
    }
  });

  window.addEventListener('resize', updateOrientationOverlay);
  window.addEventListener('orientationchange', updateOrientationOverlay);

  // Team selector
  el.teamChips.forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.team === selectedTeam);
    chip.addEventListener('click', () => {
      selectedTeam = chip.dataset.team;
      el.teamChips.forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  // Shirt color selector
  el.shirtChips.forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.shirt === selectedShirt);
    chip.addEventListener('click', () => {
      selectedShirt = chip.dataset.shirt;
      el.shirtChips.forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  // Weapon selector
  el.weaponChips.forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.weapon === selectedWeapon);
    chip.addEventListener('click', () => {
      selectedWeapon = chip.dataset.weapon;
      localStorage.setItem(WEAPON_KEY, selectedWeapon);
      el.weaponChips.forEach((c) => c.classList.toggle('active', c === chip));
    });
  });

  // Create room
  el.btnCreate.addEventListener('click', async () => {
    const profile = getValidatedProfile();
    if (!profile) return;
    el.btnCreate.disabled = true;
    try {
      const { room } = await roomManager.createRoom(profile, {
        maxPlayers: Number(el.settingMaxPlayers.value),
        durationSec: Number(el.settingDuration.value),
        maxHp: Number(el.settingMaxHp.value)
      });
      renderLobby(room);
      showScreen('lobby');
      preloadAIInBackground();
      await renderInviteQR(room.code);
      showToast(`Đã tạo phòng ${room.code}`);
    } catch (err) {
      el.entryError.textContent = err.message;
      el.entryError.classList.remove('hidden');
    } finally {
      el.btnCreate.disabled = false;
    }
  });

  // Join room
  const doJoin = async () => {
    const profile = getValidatedProfile();
    if (!profile) return;
    const code = el.roomCodeInput.value.trim();
    el.btnJoin.disabled = true;
    try {
      const { room, reconnected } = await roomManager.joinRoom(code, profile);
      currentStatus = '';
      handleRoomUpdate(room);
      if (room.status === 'lobby') {
        await renderInviteQR(room.code);
      }
      showToast(reconnected ? 'Đã kết nối lại phòng cũ!' : `Đã vào phòng ${room.code}`);
    } catch (err) {
      el.entryError.textContent = err.message;
      el.entryError.classList.remove('hidden');
    } finally {
      el.btnJoin.disabled = false;
    }
  };
  el.btnJoin.addEventListener('click', doJoin);
  el.roomCodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doJoin();
  });

  // Copy invite link
  el.btnCopyLink.addEventListener('click', async () => {
    if (!roomManager.roomCode) return;
    const url = `${window.location.origin}${window.location.pathname}?room=${roomManager.roomCode}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const temp = document.createElement('input');
      temp.value = url;
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      temp.remove();
    }
    el.copyFeedback.classList.remove('hidden');
    setTimeout(() => el.copyFeedback.classList.add('hidden'), 2000);
  });

  // Host settings
  const pushSettings = () => {
    roomManager.updateSettings({
      maxPlayers: Number(el.settingMaxPlayers.value),
      durationSec: Number(el.settingDuration.value),
      maxHp: Number(el.settingMaxHp.value),
      killLimit: Number(el.settingKillLimit?.value ?? 5)
    });
  };
  el.settingMaxPlayers.addEventListener('change', pushSettings);
  el.settingDuration.addEventListener('change', pushSettings);
  el.settingMaxHp.addEventListener('change', pushSettings);
  el.settingKillLimit?.addEventListener('change', pushSettings);

  // Start match (also requests iOS 13+ compass permission inside user gesture)
  el.btnStart.addEventListener('click', async () => {
    audioManager.unlock();
    await geoTracker.requestCompassPermission();
    geoTracker.start();
    roomManager.startMatch();
  });

  // Leave room
  el.btnLeave.addEventListener('click', async () => {
    geoTracker.stop();
    await roomManager.leaveRoom();
    releaseWakeLock();
    currentStatus = 'lobby';
    showScreen('entry');
  });

  // In-game controls
  el.btnFire.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    combatHud.fire();
  });
  el.btnAim.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    combatHud.toggleAim();
  });
  el.btnHeal.addEventListener('click', () => combatHud.triggerHeal());
  el.btnShield?.addEventListener('click', () => combatHud.triggerShield());
  el.btnGrenade?.addEventListener('click', () => combatHud.triggerGrenade());
  el.btnSwitchWeapon?.addEventListener('click', () => {
    combatHud.cycleWeapon();
    selectedWeapon = combatHud.weaponId;
    localStorage.setItem(WEAPON_KEY, selectedWeapon);
  });
  el.btnReload.addEventListener('click', () => combatHud.triggerReload());

  // Pause modal
  el.btnPause.addEventListener('click', () => el.pauseModal.classList.remove('hidden'));
  el.btnResume.addEventListener('click', () => el.pauseModal.classList.add('hidden'));
  el.btnToggleBoxes.addEventListener('click', () => {
    boxesVisible = !boxesVisible;
    cameraAI.setShowBoxes(boxesVisible);
    el.btnToggleBoxes.textContent = `Debug Hitbox: ${boxesVisible ? 'BẬT' : 'TẮT'}`;
  });
  if (el.btnToggleWeapon && el.weaponRig) {
    el.btnToggleWeapon.addEventListener('click', () => {
      showWeapon = !showWeapon;
      el.weaponRig.classList.toggle('hidden-weapon', !showWeapon);
      el.btnToggleWeapon.textContent = `Hiển thị súng: ${showWeapon ? 'BẬT' : 'TẮT'}`;
    });
  }
  if (el.btnTogglePerf) {
    el.btnTogglePerf.addEventListener('click', () => {
      const order = ['auto', 'low', 'high'];
      const next = order[(order.indexOf(perfMode) + 1) % order.length];
      applyPerfMode(next);
      if (activeScreen === 'game') startRadarLoop();
      showToast(el.btnTogglePerf.textContent);
    });
  }
  el.btnExitMatch.addEventListener('click', async () => {
    stopMatchTimers();
    geoTracker.stop();
    combatHud.setEnabled(false);
    combatHud.clearTimers();
    cameraAI.stopCamera();
    cameraReady = false;
    releaseWakeLock();
    el.pauseModal.classList.add('hidden');
    await roomManager.leaveRoom();
    currentStatus = 'lobby';
    showScreen('entry');
  });

  // Camera error fallbacks
  el.btnRetryCam.addEventListener('click', () => initGameCameraAndAI());
  el.btnContinueNoCam.addEventListener('click', () => {
    el.cameraErrorModal.classList.add('hidden');
    cameraAI.enablePracticeMode();
    cameraAI.startDetectionLoop();
    cameraReady = true;
  });

  // Scoreboard
  el.btnHudScoreboard.addEventListener('click', () => {
    renderScoreboard('BẢNG ĐIỂM TRỰC TIẾP', false);
    el.scoreboardModal.classList.remove('hidden');
  });
  el.btnCloseScoreboard.addEventListener('click', () => el.scoreboardModal.classList.add('hidden'));
  el.btnBackLobby.addEventListener('click', () => roomManager.returnToLobby());

  // Dismiss rotate overlay
  el.btnDismissRotate.addEventListener('click', () => {
    document.body.classList.add('rotate-dismissed');
  });

  roomManager.onRoomChange(handleRoomUpdate);
  roomManager.onHitEvent(handleHitEvent);
}

async function bootstrap() {
  const savedNick = localStorage.getItem(NICKNAME_KEY);
  if (savedNick) el.nickname.value = savedNick;

  if (roomManager.getModeLabel() === 'demo') {
    el.backendBadge.classList.remove('hidden');
  }

  bindEvents();
  applyPerfMode(perfMode);
  updateOrientationOverlay();

  // Auto-reconnect if player refreshed (F5) during an active room/match
  const params = new URLSearchParams(window.location.search);
  const invitedCode = params.get('room');
  const savedSession = roomManager.getActiveSession();

  if (savedSession?.roomCode && (!invitedCode || invitedCode === savedSession.roomCode)) {
    try {
      const { room } = await roomManager.joinRoom(savedSession.roomCode, {
        nickname: savedNick || undefined,
        team: selectedTeam,
        shirtColor: selectedShirt
      });
      currentStatus = '';
      handleRoomUpdate(room);
      if (room.status === 'lobby') await renderInviteQR(room.code);
      showToast(`Đã khôi phục kết nối phòng ${room.code}`);
      return;
    } catch {
      // Room no longer exists; fall through to Entry screen
    }
  }

  if (invitedCode && /^\d{4}$/.test(invitedCode)) {
    el.roomCodeInput.value = invitedCode;
    showToast(`Đã điền mã phòng mời: ${invitedCode}`);
  }
}

bootstrap();
