import { audioManager } from './audioManager.js';

const MAX_AMMO = 21;
const RELOAD_MS = 1400;
const FIRE_COOLDOWN_MS = 160;
const HEAL_AMOUNT = 150;
const HEAL_COOLDOWN_SEC = 15;
const RESPAWN_SEC = 5;
const SPAWN_PROTECT_MS = 3000;

function randInt(min, max) {
  return Math.floor(min + Math.random() * (max - min + 1));
}

function safeVibrate(pattern) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignored on iOS Safari / unsupported browsers
  }
}

/**
 * Handles in-game HUD, strict client fireRate/reload/dead locks, AIM zoom,
 * Heal skill (atomic), 3s Spawn Protection, floating damage, hitmarker, kill feed.
 */
export class CombatHud {
  constructor({ cameraAI, roomManager, onStatsUpdate }) {
    this.cameraAI = cameraAI;
    this.roomManager = roomManager;
    this.onStatsUpdate = onStatsUpdate || (() => {});

    this.el = {
      stage: document.getElementById('camera-stage'),
      vignette: document.getElementById('damage-vignette'),
      shieldVignette: document.getElementById('shield-vignette'),
      shieldBadge: document.getElementById('spawn-protect-badge'),
      hpFill: document.getElementById('hud-hp-fill'),
      hpText: document.getElementById('hud-hp-text'),
      ammoCur: document.getElementById('hud-ammo-cur'),
      ammoMax: document.getElementById('hud-ammo-max'),
      ammoFill: document.getElementById('hud-ammo-fill'),
      reloadBanner: document.getElementById('reload-banner'),
      crosshair: document.getElementById('crosshair'),
      hitmarker: document.getElementById('hitmarker'),
      floatLayer: document.getElementById('floating-damage-layer'),
      weaponRig: document.getElementById('weapon-rig'),
      muzzleFlash: document.getElementById('muzzle-flash'),
      btnFire: document.getElementById('btn-fire'),
      btnAim: document.getElementById('btn-aim'),
      btnHeal: document.getElementById('btn-heal'),
      healBadge: document.getElementById('heal-cooldown'),
      respawnOverlay: document.getElementById('respawn-overlay'),
      respawnKiller: document.getElementById('respawn-killer'),
      respawnTimer: document.getElementById('respawn-timer'),
      killFeed: document.getElementById('kill-feed'),
      kills: document.getElementById('hud-kills'),
      deaths: document.getElementById('hud-deaths')
    };

    this.ammo = MAX_AMMO;
    this.reloading = false;
    this.aiming = false;
    this.lastFireAt = 0;
    this.hp = 500;
    this.maxHp = 500;
    this.kills = 0;
    this.deaths = 0;
    this.alive = true;
    this.spawnProtectedUntil = 0;
    this.healRemaining = 0;
    this.healInterval = null;
    this.respawnInterval = null;
    this.reloadTimeout = null;
    this.shieldTimeout = null;
    this.enabled = false;
  }

  resetForMatch(maxHp = 500) {
    this.maxHp = maxHp;
    this.hp = maxHp;
    this.ammo = MAX_AMMO;
    this.kills = 0;
    this.deaths = 0;
    this.alive = true;
    this.reloading = false;
    this.aiming = false;
    this.spawnProtectedUntil = 0;
    this.healRemaining = 0;
    this.clearTimers();

    this.el.stage.classList.remove('zoomed', 'dead');
    this.el.crosshair.classList.remove('aiming', 'bloom');
    this.el.weaponRig.classList.remove('aiming', 'reloading', 'recoil');
    this.el.btnAim.classList.remove('active');
    this.el.btnHeal.disabled = false;
    this.el.healBadge.classList.add('hidden');
    this.el.reloadBanner.classList.add('hidden');
    this.el.respawnOverlay.classList.add('hidden');
    this.el.shieldVignette.classList.remove('active');
    this.el.shieldBadge.classList.add('hidden');
    this.el.killFeed.innerHTML = '';

    this.cameraAI.setInferencePaused(false);
    this.renderHp();
    this.renderAmmo();
    this.renderKD();
    this._syncFireButtonState();
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this._syncFireButtonState();
  }

  _syncFireButtonState() {
    if (!this.el.btnFire) return;
    this.el.btnFire.disabled = !this.enabled || !this.alive || this.reloading;
  }

  syncLocalPlayer(player) {
    if (!player) return;
    this.maxHp = player.maxHp || this.maxHp;
    this.hp = Math.max(0, Math.min(this.maxHp, player.hp ?? this.hp));
    this.kills = player.kills ?? this.kills;
    this.deaths = player.deaths ?? this.deaths;
    const nextAlive = player.alive ?? this.hp > 0;
    const wasAlive = this.alive;
    this.alive = nextAlive;
    this.spawnProtectedUntil = player.spawnProtectedUntil || this.spawnProtectedUntil;

    this.renderHp();
    this.renderKD();
    this.el.stage.classList.toggle('dead', !this.alive);
    this.cameraAI.setInferencePaused(!this.alive);
    this._syncFireButtonState();
    this._updateShieldVisual();

    if (wasAlive && !nextAlive && !this.respawnInterval) {
      this._startRespawn('Đối thủ');
    }
  }

  _updateShieldVisual() {
    const remaining = this.spawnProtectedUntil - this.roomManager.getServerNow();
    if (remaining > 0 && this.alive) {
      this.el.shieldVignette.classList.add('active');
      this.el.shieldBadge.classList.remove('hidden');
      clearTimeout(this.shieldTimeout);
      this.shieldTimeout = setTimeout(() => {
        this.el.shieldVignette.classList.remove('active');
        this.el.shieldBadge.classList.add('hidden');
      }, remaining);
    } else {
      this.el.shieldVignette.classList.remove('active');
      this.el.shieldBadge.classList.add('hidden');
    }
  }

  clearTimers() {
    if (this.healInterval) {
      clearInterval(this.healInterval);
      this.healInterval = null;
    }
    if (this.respawnInterval) {
      clearInterval(this.respawnInterval);
      this.respawnInterval = null;
    }
    if (this.reloadTimeout) {
      clearTimeout(this.reloadTimeout);
      this.reloadTimeout = null;
    }
    if (this.shieldTimeout) {
      clearTimeout(this.shieldTimeout);
      this.shieldTimeout = null;
    }
  }

  renderHp() {
    const pct = Math.max(0, Math.min(100, (this.hp / Math.max(1, this.maxHp)) * 100));
    this.el.hpFill.style.height = `${pct}%`;
    this.el.hpFill.classList.toggle('mid', pct <= 55 && pct > 25);
    this.el.hpFill.classList.toggle('low', pct <= 25);
    this.el.hpText.textContent = String(Math.round(this.hp));
  }

  renderAmmo() {
    this.el.ammoCur.textContent = String(this.ammo);
    this.el.ammoMax.textContent = String(MAX_AMMO);
    this.el.ammoFill.style.height = `${(this.ammo / MAX_AMMO) * 100}%`;
  }

  renderKD() {
    this.el.kills.textContent = String(this.kills);
    this.el.deaths.textContent = String(this.deaths);
  }

  toggleAim() {
    this.aiming = !this.aiming;
    this.el.stage.classList.toggle('zoomed', this.aiming);
    this.el.crosshair.classList.toggle('aiming', this.aiming);
    this.el.weaponRig.classList.toggle('aiming', this.aiming);
    this.el.btnAim.classList.toggle('active', this.aiming);
  }

  triggerReload() {
    if (!this.enabled || !this.alive || this.reloading || this.ammo >= MAX_AMMO) return;
    this.reloading = true;
    this.el.reloadBanner.classList.remove('hidden');
    this.el.weaponRig.classList.add('reloading');
    this._syncFireButtonState();
    audioManager.playReload();

    this.reloadTimeout = setTimeout(() => {
      this.ammo = MAX_AMMO;
      this.reloading = false;
      this.el.reloadBanner.classList.add('hidden');
      this.el.weaponRig.classList.remove('reloading');
      this.renderAmmo();
      this._syncFireButtonState();
    }, RELOAD_MS);
  }

  async triggerHeal() {
    if (!this.enabled || !this.alive || this.healRemaining > 0) return;
    if (this.hp >= this.maxHp) return;

    audioManager.playHeal();
    const updatedHp = await this.roomManager.applyHeal(HEAL_AMOUNT);
    if (updatedHp !== null) {
      this.hp = updatedHp;
      this.renderHp();
    }
    this.spawnFloatingText(
      `+${HEAL_AMOUNT} HP`,
      window.innerWidth * 0.16,
      window.innerHeight * 0.65,
      false,
      '#4ade80'
    );

    this.healRemaining = HEAL_COOLDOWN_SEC;
    this.el.btnHeal.disabled = true;
    this.el.healBadge.textContent = String(this.healRemaining);
    this.el.healBadge.classList.remove('hidden');

    this.healInterval = setInterval(() => {
      this.healRemaining -= 1;
      if (this.healRemaining <= 0) {
        clearInterval(this.healInterval);
        this.healInterval = null;
        this.el.btnHeal.disabled = false;
        this.el.healBadge.classList.add('hidden');
      } else {
        this.el.healBadge.textContent = String(this.healRemaining);
      }
    }, 1000);
  }

  async fire() {
    if (!this.enabled || !this.alive || this.reloading) return;
    const now = performance.now();
    if (now - this.lastFireAt < FIRE_COOLDOWN_MS) return;
    if (this.ammo <= 0) {
      this.triggerReload();
      return;
    }

    this.lastFireAt = now;
    this.ammo -= 1;
    this.renderAmmo();

    audioManager.playShoot();
    this._pulseClass(this.el.weaponRig, 'recoil');
    this._pulseClass(this.el.muzzleFlash, 'fire');
    this._pulseClass(this.el.crosshair, 'bloom', 110);

    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const zoomScale = this.aiming ? 1.38 : 1;
    const result = this.cameraAI.checkCrosshairHit(cx, cy, zoomScale);

    if (result.hit) {
      const damage = result.isHeadshot ? randInt(60, 80) : randInt(25, 35);
      const outcome = await this.roomManager.sendHitEvent({
        detectedShirtColor: result.shirtColor,
        damage,
        isHeadshot: result.isHeadshot
      });

      if (outcome?.protected) {
        this.spawnFloatingText('MIỄN ST (BẤT TỬ)', cx, cy - 18, false, '#38bdf8');
      } else {
        if (result.isHeadshot) audioManager.playHeadshot();
        else audioManager.playHit();

        this._showHitmarker(result.isHeadshot);
        const label = result.isHeadshot ? `-${damage} CRIT!` : `-${damage}`;
        this.spawnFloatingText(label, cx, cy - 18, result.isHeadshot);
        safeVibrate(result.isHeadshot ? 45 : 22);
      }
    } else if (this.cameraAI.noCameraMode) {
      this.spawnFloatingText('TRƯỢT', cx, cy - 22, false, null, true);
    }

    if (this.ammo <= 0) {
      this.triggerReload();
    }
  }

  /**
   * Feedback when this player receives a transaction-confirmed hit event.
   * Actual HP/alive/death numbers are already written atomically by RoomManager.
   */
  handleIncomingHit(event) {
    if (!this.enabled) return;
    audioManager.playDamage();
    this._pulseClass(this.el.vignette, 'flash', 260);
    safeVibrate(100);

    if (event.type === 'kill') {
      this.alive = false;
      this.el.stage.classList.add('dead');
      this.cameraAI.setInferencePaused(true);
      this._syncFireButtonState();
      this.addKillFeed(`${event.attackerName} hạ bạn${event.isHeadshot ? ' (HEADSHOT)' : ''}`);
      this._startRespawn(event.attackerName);
    }
    this.onStatsUpdate();
  }

  _startRespawn(killerName) {
    if (this.respawnInterval) return;
    let left = RESPAWN_SEC;
    this.el.respawnKiller.textContent = `Hạ bởi ${killerName} · Hồi sinh sau...`;
    this.el.respawnTimer.textContent = String(left);
    this.el.respawnOverlay.classList.remove('hidden');

    this.respawnInterval = setInterval(async () => {
      left -= 1;
      if (left <= 0) {
        clearInterval(this.respawnInterval);
        this.respawnInterval = null;
        this.el.respawnOverlay.classList.add('hidden');
        this.el.stage.classList.remove('dead');
        this.ammo = MAX_AMMO;
        this.alive = true;
        const res = await this.roomManager.respawnPlayer(SPAWN_PROTECT_MS);
        if (res) {
          this.hp = res.hp;
          this.spawnProtectedUntil = res.spawnProtectedUntil;
        } else {
          this.hp = this.maxHp;
        }
        this.cameraAI.setInferencePaused(false);
        this.renderHp();
        this.renderAmmo();
        this._syncFireButtonState();
        this._updateShieldVisual();
      } else {
        this.el.respawnTimer.textContent = String(left);
      }
    }, 1000);
  }

  addKillFeed(text) {
    const item = document.createElement('div');
    item.className = 'kill-msg';
    item.textContent = text;
    this.el.killFeed.prepend(item);
    while (this.el.killFeed.children.length > 3) {
      this.el.killFeed.lastElementChild.remove();
    }
    setTimeout(() => item.remove(), 3000);
  }

  spawnFloatingText(text, x, y, isCrit = false, customColor = null, isMiss = false) {
    const node = document.createElement('div');
    node.className = `dmg-float${isCrit ? ' crit' : ''}${isMiss ? ' miss' : ''}`;
    node.textContent = text;
    const jitterX = (Math.random() - 0.5) * 26;
    node.style.left = `${x + jitterX}px`;
    node.style.top = `${y}px`;
    if (customColor) node.style.color = customColor;
    this.el.floatLayer.appendChild(node);
    setTimeout(() => node.remove(), 860);
  }

  _showHitmarker(isCrit) {
    this.el.hitmarker.classList.remove('show', 'crit');
    void this.el.hitmarker.offsetWidth;
    if (isCrit) this.el.hitmarker.classList.add('crit');
    this.el.hitmarker.classList.add('show');
    setTimeout(() => this.el.hitmarker.classList.remove('show', 'crit'), 210);
  }

  _pulseClass(element, className, removeAfterMs = 0) {
    element.classList.remove(className);
    void element.offsetWidth;
    element.classList.add(className);
    if (removeAfterMs > 0) {
      setTimeout(() => element.classList.remove(className), removeAfterMs);
    }
  }
}
