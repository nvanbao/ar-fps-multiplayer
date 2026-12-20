import { audioManager } from './audioManager.js';

const MAX_AMMO = 21;
const RELOAD_MS = 1400;
const FIRE_COOLDOWN_MS = 145;
const HEAL_AMOUNT = 150;
const HEAL_COOLDOWN_SEC = 15;
const RESPAWN_SEC = 5;

function randInt(min, max) {
  return Math.floor(min + Math.random() * (max - min + 1));
}

/**
 * Handles in-game HUD, weapon ammo/recoil/reload, AIM zoom, Heal skill,
 * floating damage numbers, hitmarker, damage vignette & respawn timer.
 */
export class CombatHud {
  constructor({ cameraAI, roomManager, onStatsUpdate }) {
    this.cameraAI = cameraAI;
    this.roomManager = roomManager;
    this.onStatsUpdate = onStatsUpdate || (() => {});

    this.el = {
      stage: document.getElementById('camera-stage'),
      vignette: document.getElementById('damage-vignette'),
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
    this.healRemaining = 0;
    this.healInterval = null;
    this.respawnInterval = null;
    this.reloadTimeout = null;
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
    this.healRemaining = 0;
    this.clearTimers();

    this.el.stage.classList.remove('zoomed', 'dead');
    this.el.crosshair.classList.remove('aiming', 'bloom');
    this.el.btnAim.classList.remove('active');
    this.el.btnHeal.disabled = false;
    this.el.healBadge.classList.add('hidden');
    this.el.reloadBanner.classList.add('hidden');
    this.el.respawnOverlay.classList.add('hidden');
    this.el.killFeed.innerHTML = '';

    this.renderHp();
    this.renderAmmo();
    this.renderKD();
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
  }

  syncLocalPlayer(player) {
    if (!player) return;
    this.maxHp = player.maxHp || this.maxHp;
    this.hp = Math.max(0, Math.min(this.maxHp, player.hp ?? this.hp));
    this.kills = player.kills ?? this.kills;
    this.deaths = player.deaths ?? this.deaths;
    this.alive = player.alive ?? this.hp > 0;
    this.renderHp();
    this.renderKD();
    this.el.stage.classList.toggle('dead', !this.alive);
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
    this.el.btnAim.classList.toggle('active', this.aiming);
  }

  triggerReload() {
    if (!this.enabled || this.reloading || this.ammo >= MAX_AMMO) return;
    this.reloading = true;
    this.el.reloadBanner.classList.remove('hidden');
    audioManager.playReload();

    this.reloadTimeout = setTimeout(() => {
      this.ammo = MAX_AMMO;
      this.reloading = false;
      this.el.reloadBanner.classList.add('hidden');
      this.renderAmmo();
    }, RELOAD_MS);
  }

  triggerHeal() {
    if (!this.enabled || !this.alive || this.healRemaining > 0) return;
    if (this.hp >= this.maxHp) return;

    audioManager.playHeal();
    this.hp = Math.min(this.maxHp, this.hp + HEAL_AMOUNT);
    this.renderHp();
    this.spawnFloatingText(`+${HEAL_AMOUNT} HP`, window.innerWidth * 0.16, window.innerHeight * 0.65, false, '#4ade80');
    this.roomManager.updatePlayerState({ hp: this.hp });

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

    // Firing VFX + Audio
    audioManager.playShoot();
    this._pulseClass(this.el.weaponRig, 'recoil');
    this._pulseClass(this.el.muzzleFlash, 'fire');
    this._pulseClass(this.el.crosshair, 'bloom', 110);

    // Hit detection against COCO-SSD person bounding boxes
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const zoomScale = this.aiming ? 1.38 : 1;
    const result = this.cameraAI.checkCrosshairHit(cx, cy, zoomScale);

    if (result.hit) {
      const damage = result.isHeadshot ? randInt(60, 80) : randInt(25, 35);
      if (result.isHeadshot) {
        audioManager.playHeadshot();
      } else {
        audioManager.playHit();
      }

      this._showHitmarker(result.isHeadshot);
      const label = result.isHeadshot ? `-${damage} CRIT!` : `-${damage}`;
      this.spawnFloatingText(label, cx, cy - 18, result.isHeadshot);

      if (navigator.vibrate) {
        navigator.vibrate(result.isHeadshot ? 45 : 22);
      }

      // Broadcast hit to multiplayer room
      await this.roomManager.sendHitEvent({
        damage,
        isHeadshot: result.isHeadshot
      });
    } else if (this.cameraAI.noCameraMode) {
      this.spawnFloatingText('MISS (Không có mục tiêu)', cx, cy - 22, false, null, true);
    }

    if (this.ammo <= 0) {
      this.triggerReload();
    }
  }

  /**
   * Called when this player receives a hit event from another player.
   */
  handleIncomingHit(event) {
    if (!this.alive || !this.enabled) return;

    audioManager.playDamage();
    this._pulseClass(this.el.vignette, 'flash', 260);
    if (navigator.vibrate) {
      navigator.vibrate(100);
    }

    this.hp = Math.max(0, this.hp - event.damage);
    this.renderHp();

    if (this.hp <= 0) {
      this.alive = false;
      this.deaths += 1;
      this.renderKD();
      this.el.stage.classList.add('dead');
      this.roomManager.updatePlayerState({ hp: 0, alive: false, deaths: this.deaths });

      // Credit kill to attacker in room state
      const attacker = this.roomManager.latestRoom?.players?.[event.attackerId];
      if (attacker) {
        this.roomManager.updatePlayerState(
          { kills: (attacker.kills || 0) + 1 },
          event.attackerId
        );
      }

      this.addKillFeed(`${event.attackerName} ⚔ Bạn${event.isHeadshot ? ' (HEADSHOT)' : ''}`);
      this._startRespawn(event.attackerName);
    } else {
      this.roomManager.updatePlayerState({ hp: this.hp });
    }
    this.onStatsUpdate();
  }

  _startRespawn(killerName) {
    if (this.respawnInterval) clearInterval(this.respawnInterval);
    let left = RESPAWN_SEC;
    this.el.respawnKiller.textContent = `Hạ bởi ${killerName} · Hồi sinh sau...`;
    this.el.respawnTimer.textContent = String(left);
    this.el.respawnOverlay.classList.remove('hidden');

    this.respawnInterval = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearInterval(this.respawnInterval);
        this.respawnInterval = null;
        this.el.respawnOverlay.classList.add('hidden');
        this.el.stage.classList.remove('dead');
        this.hp = this.maxHp;
        this.ammo = MAX_AMMO;
        this.alive = true;
        this.renderHp();
        this.renderAmmo();
        this.roomManager.updatePlayerState({ hp: this.maxHp, alive: true });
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
    while (this.el.killFeed.children.length > 4) {
      this.el.killFeed.lastElementChild.remove();
    }
    setTimeout(() => item.remove(), 4500);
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
