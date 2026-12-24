import { audioManager } from './audioManager.js';
import { WEAPON_ORDER, getWeapon } from '../config/weapons.js';

const HEAL_AMOUNT = 150;
const HEAL_COOLDOWN_SEC = 15;
const SHIELD_DURATION_MS = 5000;
const SHIELD_COOLDOWN_SEC = 20;
const GRENADE_DAMAGE = 52;
const GRENADE_COOLDOWN_SEC = 18;
const GRENADE_FUSE_MS = 650;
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
 * Handles in-game HUD, multi-weapon switching (Carbine/Shotgun/Sniper),
 * ADS/Sniper Scope, Heal/Shield/Grenade skills, 3D directional damage feedback,
 * Spawn Protection, floating damage numbers, hitmarker & kill feed.
 */
export class CombatHud {
  constructor({ cameraAI, roomManager, geoTracker, onStatsUpdate }) {
    this.cameraAI = cameraAI;
    this.roomManager = roomManager;
    this.geoTracker = geoTracker || null;
    this.onStatsUpdate = onStatsUpdate || (() => {});

    this.el = {
      stage: document.getElementById('camera-stage'),
      vignette: document.getElementById('damage-vignette'),
      damageDirection: document.getElementById('damage-direction'),
      grenadeFx: document.getElementById('grenade-fx'),
      sniperScope: document.getElementById('sniper-scope'),
      shieldVignette: document.getElementById('shield-vignette'),
      shieldBadge: document.getElementById('spawn-protect-badge'),
      hpFill: document.getElementById('hud-hp-fill'),
      hpText: document.getElementById('hud-hp-text'),
      ammoCur: document.getElementById('hud-ammo-cur'),
      ammoMax: document.getElementById('hud-ammo-max'),
      ammoFill: document.getElementById('hud-ammo-fill'),
      weaponName: document.getElementById('hud-weapon-name'),
      btnSwitchWeapon: document.getElementById('btn-switch-weapon'),
      reloadBanner: document.getElementById('reload-banner'),
      crosshair: document.getElementById('crosshair'),
      targetLockPill: document.getElementById('target-lock-pill'),
      manualTargetBar: document.getElementById('manual-target-bar'),
      radarCanvas: document.getElementById('radar-canvas'),
      geoStatus: document.getElementById('geo-status'),
      hitmarker: document.getElementById('hitmarker'),
      floatLayer: document.getElementById('floating-damage-layer'),
      weaponRig: document.getElementById('weapon-rig'),
      muzzleFlash: document.getElementById('muzzle-flash'),
      weaponSvgs: {
        carbine: document.getElementById('weapon-svg-carbine'),
        shotgun: document.getElementById('weapon-svg-shotgun'),
        sniper: document.getElementById('weapon-svg-sniper')
      },
      btnFire: document.getElementById('btn-fire'),
      btnAim: document.getElementById('btn-aim'),
      btnHeal: document.getElementById('btn-heal'),
      healBadge: document.getElementById('heal-cooldown'),
      btnShield: document.getElementById('btn-shield'),
      shieldCooldownBadge: document.getElementById('shield-cooldown'),
      btnGrenade: document.getElementById('btn-grenade'),
      grenadeCooldownBadge: document.getElementById('grenade-cooldown'),
      respawnOverlay: document.getElementById('respawn-overlay'),
      respawnKiller: document.getElementById('respawn-killer'),
      respawnTimer: document.getElementById('respawn-timer'),
      killFeed: document.getElementById('kill-feed'),
      kills: document.getElementById('hud-kills'),
      deaths: document.getElementById('hud-deaths')
    };

    this.weaponId = 'carbine';
    this.weaponAmmo = {
      carbine: getWeapon('carbine').maxAmmo,
      shotgun: getWeapon('shotgun').maxAmmo,
      sniper: getWeapon('sniper').maxAmmo
    };
    this.reloading = false;
    this.aiming = false;
    this.lastFireAt = 0;
    this.hp = 500;
    this.maxHp = 500;
    this.kills = 0;
    this.deaths = 0;
    this.alive = true;
    this.lockedTargetId = null;
    this.scannedOutfits = new Map(); // Zero-QR local 24-float HSV outfit fingerprints
    this.spawnProtectedUntil = 0;
    this.shieldUntil = 0;

    this.healRemaining = 0;
    this.shieldRemaining = 0;
    this.grenadeRemaining = 0;
    this.healInterval = null;
    this.shieldInterval = null;
    this.grenadeInterval = null;
    this.grenadeFuseTimeout = null;
    this.respawnInterval = null;
    this.reloadTimeout = null;
    this.shieldVisualTimeout = null;
    this.dirTimeout = null;
    this.enabled = false;
  }

  get currentWeapon() {
    return getWeapon(this.weaponId);
  }

  get ammo() {
    return this.weaponAmmo[this.weaponId] ?? this.currentWeapon.maxAmmo;
  }

  set ammo(val) {
    this.weaponAmmo[this.weaponId] = Math.max(0, Math.min(this.currentWeapon.maxAmmo, val));
  }

  setWeapon(weaponId, playSound = false) {
    const w = getWeapon(weaponId);
    if (this.reloading) {
      clearTimeout(this.reloadTimeout);
      this.reloadTimeout = null;
      this.reloading = false;
      this.el.reloadBanner.classList.add('hidden');
      this.el.weaponRig.classList.remove('reloading');
    }

    this.weaponId = w.id;
    Object.entries(this.el.weaponSvgs).forEach(([id, svg]) => {
      if (svg) svg.classList.toggle('active', id === w.id);
    });
    if (this.el.weaponName) {
      this.el.weaponName.textContent = w.shortName;
      this.el.weaponName.style.color = w.accent;
    }
    if (this.el.btnSwitchWeapon) {
      this.el.btnSwitchWeapon.style.borderColor = w.accent;
    }

    if (playSound) {
      audioManager.playWeaponSwitch();
      this._pulseClass(this.el.weaponRig, 'swapping', 220);
    }

    this._applyAimVisuals();
    this.renderAmmo();
    this._syncFireButtonState();
  }

  cycleWeapon() {
    if (!this.alive) return;
    const idx = WEAPON_ORDER.indexOf(this.weaponId);
    const nextId = WEAPON_ORDER[(idx + 1) % WEAPON_ORDER.length];
    this.setWeapon(nextId, true);
    this.roomManager.updatePlayerState({ weapon: nextId }).catch(() => {});
  }

  resetForMatch(maxHp = 500, initialWeapon = this.weaponId) {
    this.maxHp = maxHp;
    this.hp = maxHp;
    this.weaponAmmo = {
      carbine: getWeapon('carbine').maxAmmo,
      shotgun: getWeapon('shotgun').maxAmmo,
      sniper: getWeapon('sniper').maxAmmo
    };
    this.kills = 0;
    this.deaths = 0;
    this.alive = true;
    this.lockedTargetId = null;
    this.scannedOutfits.clear();
    this._lastTargetBarKey = '';
    this.reloading = false;
    this.aiming = false;
    this.spawnProtectedUntil = 0;
    this.shieldUntil = 0;
    this.healRemaining = 0;
    this.shieldRemaining = 0;
    this.grenadeRemaining = 0;
    this.clearTimers();

    this.el.stage.classList.remove('zoomed', 'dead');
    this.el.stage.style.transform = '';
    this.el.crosshair.classList.remove('aiming', 'bloom');
    this.el.sniperScope?.classList.add('hidden');
    this.el.weaponRig.classList.remove('aiming', 'reloading', 'recoil', 'swapping');
    this.el.btnAim.classList.remove('active');
    this.el.btnHeal.disabled = false;
    this.el.healBadge.classList.add('hidden');
    if (this.el.btnShield) this.el.btnShield.disabled = false;
    this.el.shieldCooldownBadge?.classList.add('hidden');
    if (this.el.btnGrenade) this.el.btnGrenade.disabled = false;
    this.el.grenadeCooldownBadge?.classList.add('hidden');
    this.el.reloadBanner.classList.add('hidden');
    this.el.respawnOverlay.classList.add('hidden');
    this.el.shieldVignette.classList.remove('active');
    this.el.shieldBadge.classList.add('hidden');
    this.el.killFeed.innerHTML = '';

    this.setWeapon(initialWeapon, false);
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
    this.spawnProtectedUntil = Math.max(this.spawnProtectedUntil, player.spawnProtectedUntil || 0);
    this.shieldUntil = Math.max(this.shieldUntil, player.shieldUntil || 0);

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
    const now = this.roomManager.getServerNow();
    const spawnRem = this.spawnProtectedUntil - now;
    const energyRem = this.shieldUntil - now;
    const maxRem = Math.max(spawnRem, energyRem);

    if (maxRem > 0 && this.alive) {
      this.el.shieldVignette.classList.add('active');
      this.el.shieldBadge.textContent = spawnRem >= energyRem ? '⚡ BẤT TỬ' : '🛡 KHIÊN -60%';
      this.el.shieldBadge.classList.remove('hidden');
      clearTimeout(this.shieldVisualTimeout);
      this.shieldVisualTimeout = setTimeout(() => {
        this._updateShieldVisual();
      }, Math.min(maxRem + 60, 5200));
    } else {
      this.el.shieldVignette.classList.remove('active');
      this.el.shieldBadge.classList.add('hidden');
    }
  }

  clearTimers() {
    [
      'healInterval',
      'shieldInterval',
      'grenadeInterval',
      'respawnInterval'
    ].forEach((k) => {
      if (this[k]) {
        clearInterval(this[k]);
        this[k] = null;
      }
    });
    [
      'reloadTimeout',
      'shieldVisualTimeout',
      'grenadeFuseTimeout',
      'dirTimeout'
    ].forEach((k) => {
      if (this[k]) {
        clearTimeout(this[k]);
        this[k] = null;
      }
    });
  }

  renderHp() {
    const pct = Math.max(0, Math.min(100, (this.hp / Math.max(1, this.maxHp)) * 100));
    this.el.hpFill.style.height = `${pct}%`;
    this.el.hpFill.classList.toggle('mid', pct <= 55 && pct > 25);
    this.el.hpFill.classList.toggle('low', pct <= 25);
    this.el.hpText.textContent = String(Math.round(this.hp));
  }

  renderAmmo() {
    const max = this.currentWeapon.maxAmmo;
    this.el.ammoCur.textContent = String(this.ammo);
    this.el.ammoMax.textContent = String(max);
    this.el.ammoFill.style.height = `${(this.ammo / max) * 100}%`;
  }

  renderKD() {
    this.el.kills.textContent = String(this.kills);
    this.el.deaths.textContent = String(this.deaths);
  }

  _applyAimVisuals() {
    const w = this.currentWeapon;
    const zoom = this.aiming ? w.zoomScale : 1;
    this.el.stage.classList.toggle('zoomed', this.aiming);
    this.el.stage.style.transform = this.aiming ? `scale(${zoom})` : '';
    this.el.crosshair.classList.toggle('aiming', this.aiming);
    this.el.weaponRig.classList.toggle('aiming', this.aiming);
    this.el.btnAim.classList.toggle('active', this.aiming);
    this.el.sniperScope?.classList.toggle('hidden', !(this.aiming && w.hasScope));
  }

  toggleAim() {
    this.aiming = !this.aiming;
    this._applyAimVisuals();
  }

  triggerReload() {
    const w = this.currentWeapon;
    if (!this.enabled || !this.alive || this.reloading || this.ammo >= w.maxAmmo) return;
    this.reloading = true;
    this.el.reloadBanner.classList.remove('hidden');
    this.el.weaponRig.classList.add('reloading');
    this._syncFireButtonState();
    audioManager.playReload();

    this.reloadTimeout = setTimeout(() => {
      this.ammo = w.maxAmmo;
      this.reloading = false;
      this.el.reloadBanner.classList.add('hidden');
      this.el.weaponRig.classList.remove('reloading');
      this.renderAmmo();
      this._syncFireButtonState();
    }, w.reloadMs);
  }

  _startCooldown(btnEl, badgeEl, seconds, timerProp, remainingProp) {
    this[remainingProp] = seconds;
    if (btnEl) btnEl.disabled = true;
    if (badgeEl) {
      badgeEl.textContent = String(seconds);
      badgeEl.classList.remove('hidden');
    }
    this[timerProp] = setInterval(() => {
      this[remainingProp] -= 1;
      if (this[remainingProp] <= 0) {
        clearInterval(this[timerProp]);
        this[timerProp] = null;
        if (btnEl) btnEl.disabled = false;
        badgeEl?.classList.add('hidden');
      } else if (badgeEl) {
        badgeEl.textContent = String(this[remainingProp]);
      }
    }, 1000);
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
    this._startCooldown(
      this.el.btnHeal,
      this.el.healBadge,
      HEAL_COOLDOWN_SEC,
      'healInterval',
      'healRemaining'
    );
  }

  async triggerShield() {
    if (!this.enabled || !this.alive || this.shieldRemaining > 0) return;
    audioManager.playShieldActivate();
    safeVibrate([25, 25, 40]);

    const shieldUntil = await this.roomManager.activateShield(SHIELD_DURATION_MS);
    if (shieldUntil) {
      this.shieldUntil = shieldUntil;
      this._updateShieldVisual();
    }
    this.spawnFloatingText(
      'KHIÊN BẬT (-60%)',
      window.innerWidth * 0.25,
      window.innerHeight * 0.6,
      false,
      '#38bdf8'
    );
    this._startCooldown(
      this.el.btnShield,
      this.el.shieldCooldownBadge,
      SHIELD_COOLDOWN_SEC,
      'shieldInterval',
      'shieldRemaining'
    );
  }

  async triggerGrenade() {
    if (!this.enabled || !this.alive || this.grenadeRemaining > 0) return;
    audioManager.playGrenadeThrow();
    safeVibrate(30);

    this.spawnFloatingText(
      'EMP ĐÃ NÉM!',
      window.innerWidth * 0.5,
      window.innerHeight * 0.62,
      false,
      '#fb923c'
    );
    this._startCooldown(
      this.el.btnGrenade,
      this.el.grenadeCooldownBadge,
      GRENADE_COOLDOWN_SEC,
      'grenadeInterval',
      'grenadeRemaining'
    );

    this.grenadeFuseTimeout = setTimeout(async () => {
      if (!this.enabled) return;
      audioManager.playGrenadeExplode(0, 1.15);
      this._pulseClass(this.el.grenadeFx, 'boom', 460);
      safeVibrate([60, 30, 80]);

      const { hits } = await this.roomManager.sendGrenadeEvent({ damage: GRENADE_DAMAGE });
      if (hits.length > 0) {
        const cx = window.innerWidth / 2;
        const cy = window.innerHeight / 2;
        this._showHitmarker(false);
        this.spawnFloatingText(`EMP ×${hits.length} (-${hits[0].damage})`, cx, cy - 28, true, '#fb923c');
      }
    }, GRENADE_FUSE_MS);
  }

  async fire() {
    if (!this.enabled || !this.alive || this.reloading) return;
    const w = this.currentWeapon;
    const now = performance.now();
    if (now - this.lastFireAt < w.fireCooldownMs) return;
    if (this.ammo <= 0) {
      this.triggerReload();
      return;
    }

    this.lastFireAt = now;
    this.ammo -= 1;
    this.renderAmmo();

    audioManager.playShoot(w.id);
    this._pulseClass(this.el.weaponRig, 'recoil', 150);
    this._pulseClass(this.el.muzzleFlash, 'fire', 95);
    this._pulseClass(this.el.crosshair, 'bloom', 110);

    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const zoomScale = this.aiming ? w.zoomScale : 1;
    const useOutfitMatch = this.scannedOutfits.size > 0;
    const result = this.cameraAI.checkCrosshairHit(cx, cy, zoomScale, w.hitTolerance, useOutfitMatch);

    if (result.hit) {
      let directTargetId = null;
      let matchPct = null;

      // Zero-QR anti-friendly-fire & multi-color outfit identification
      if (useOutfitMatch && result.signature) {
        const match = this.cameraAI.matchOutfitSignature(result.signature, this.scannedOutfits);
        if (match.matchedId) {
          if (match.entry?.isAlly) {
            audioManager.playShieldBlock(0);
            this.spawnFloatingText(`ĐỒNG ĐỘI (${match.entry.name}) — KHÔNG BẮN NHẦM!`, cx, cy - 22, false, '#4ade80', true);
            if (this.ammo <= 0) this.triggerReload();
            return;
          }
          directTargetId = match.matchedId;
          matchPct = Math.round(match.score * 100);
        } else if (match.ambiguous) {
          this.spawnFloatingText('2 NGƯỜI GẦN GIỐNG NHAU — QUÉT LẠI', cx, cy - 22, false, '#facc15', true);
          if (this.ammo <= 0) this.triggerReload();
          return;
        }
      }

      const damage = result.isHeadshot
        ? randInt(w.headDamage[0], w.headDamage[1])
        : randInt(w.bodyDamage[0], w.bodyDamage[1]);

      const outcome = await this.roomManager.sendHitEvent({
        targetId: directTargetId,
        detectedShirtColor: result.shirtColor,
        geoTracker: this.geoTracker,
        lockedTargetId: this.lockedTargetId,
        damage,
        isHeadshot: result.isHeadshot
      });

      if (outcome?.protected) {
        audioManager.playShieldBlock(0);
        this.spawnFloatingText('MIỄN ST (BẤT TỬ)', cx, cy - 18, false, '#38bdf8');
      } else if (!outcome?.applied) {
        // NEVER fake hitmarkers or damage when no target actually lost HP!
        const reasonMap = {
          solo: 'CHỈ CÓ 1 NGƯỜI',
          same_team: 'CÙNG ĐỘI (KHÔNG TRỪ HP)',
          target_dead: 'ĐỐI THỦ ĐÃ HẠ',
          all_dead: 'CHỜ ĐỐI THỦ HỒI SINH',
          out_of_cone: 'KHÔNG ĐÚNG HƯỚNG LA BÀN',
          ambiguous_target: 'CHĨA TÂM → BẤM TÊN ĐỂ QUÉT ÁO',
          tx_error: 'LỖI ĐỒNG BỘ FIREBASE',
          tx_aborted: 'THỬ BẮN LẠI'
        };
        const msg = reasonMap[outcome?.reason] || 'KHÔNG CÓ MỤC TIÊU';
        this.spawnFloatingText(msg, cx, cy - 22, false, '#facc15', true);
      } else {
        const shownDmg = outcome.finalDamage ?? damage;
        if (outcome.shielded) {
          audioManager.playShieldBlock(0.1);
        } else if (result.isHeadshot) {
          audioManager.playHeadshot(0);
        } else {
          audioManager.playHit(0);
        }

        this._showHitmarker(result.isHeadshot);
        const matchTag = matchPct ? ` ${matchPct}%` : '';
        const targetLabel = outcome.targetName ? ` (${outcome.targetName}${matchTag})` : '';
        const label = outcome.shielded
          ? `-${shownDmg} 🛡`
          : result.isHeadshot
            ? `-${shownDmg} CRIT!${targetLabel}`
            : `-${shownDmg}${targetLabel}`;
        this.spawnFloatingText(
          label,
          cx,
          cy - 18,
          result.isHeadshot && !outcome.shielded,
          outcome.shielded ? '#38bdf8' : null
        );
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
   * Computes a consistent stereo pan (-0.85..+0.85) from attackerId so each opponent
   * sounds spatially distinct in headphones/speakers.
   */
  _panFromAttacker(attackerId) {
    if (!attackerId) return 0;
    let hash = 0;
    for (let i = 0; i < attackerId.length; i++) {
      hash = (hash * 31 + attackerId.charCodeAt(i)) % 1000;
    }
    return ((hash / 1000) * 2 - 1) * 0.85;
  }

  handleIncomingHit(event) {
    if (!this.enabled) return;
    const pan = this._panFromAttacker(event.attackerId);
    if (event.isGrenade) {
      audioManager.playGrenadeExplode(pan, 1.3);
      this._pulseClass(this.el.grenadeFx, 'boom', 460);
    } else if (event.shielded) {
      audioManager.playShieldBlock(pan);
    } else {
      audioManager.playDamage(pan);
    }

    this._pulseClass(this.el.vignette, 'flash', 260);
    this._showDamageDirection(pan);
    safeVibrate(event.isGrenade ? [80, 30, 80] : 100);

    if (event.type === 'kill') {
      this.alive = false;
      this.el.stage.classList.add('dead');
      this.el.sniperScope?.classList.add('hidden');
      this.cameraAI.setInferencePaused(true);
      this._syncFireButtonState();
      this.addKillFeed(
        `${event.attackerName} hạ bạn${event.isGrenade ? ' (EMP)' : event.isHeadshot ? ' (HEADSHOT)' : ''}`
      );
      this._startRespawn(event.attackerName);
    }
    this.onStatsUpdate();
  }

  _showDamageDirection(pan) {
    if (!this.el.damageDirection) return;
    // Rotate red hit indicator arc toward left/right based on stereo pan
    const deg = pan * 75;
    this.el.damageDirection.style.setProperty('--dir-angle', `${deg}deg`);
    this.el.damageDirection.classList.remove('show');
    void this.el.damageDirection.offsetWidth;
    this.el.damageDirection.classList.add('show');
    clearTimeout(this.dirTimeout);
    this.dirTimeout = setTimeout(() => {
      this.el.damageDirection?.classList.remove('show');
    }, 360);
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
        this.ammo = this.currentWeapon.maxAmmo;
        this.alive = true;
        this.shieldUntil = 0;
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

  _renderManualTargetBar(room, me) {
    const bar = this.el.manualTargetBar;
    if (!bar) return;
    if (!room?.players || !me || !this.enabled) {
      bar.classList.add('hidden');
      return;
    }
    const others = Object.values(room.players).filter((p) => p.id !== this.roomManager.playerId);
    // Only show scan/lock strip in 3+ player matches (1v1 is already 100% exact)
    if (others.length < 2) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const key = others
      .map((p) => `${p.id}:${p.alive ? 1 : 0}:${this.lockedTargetId === p.id ? 1 : 0}:${this.scannedOutfits.has(p.id) ? 1 : 0}`)
      .join('|');
    if (this._lastTargetBarKey === key) return;
    this._lastTargetBarKey = key;

    bar.innerHTML = '';
    others.forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isAlly = me.team !== 'ffa' && p.team === me.team;
      const active = this.lockedTargetId === p.id;
      const scanned = this.scannedOutfits.has(p.id);
      btn.className = `target-chip${active ? ' active' : ''}${isAlly ? ' ally' : ''}${scanned ? ' scanned' : ''}${p.alive ? '' : ' dead'}`;
      const prefix = scanned ? '● ' : active ? '🎯 ' : isAlly ? '🛡 ' : '';
      btn.textContent = `${prefix}${p.nickname}`;
      btn.disabled = !p.alive && !scanned;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const cx = window.innerWidth / 2;
        const cy = window.innerHeight / 2;
        const zoomScale = this.aiming ? this.currentWeapon.zoomScale : 1;
        // 1-tap Zero-QR Outfit Scan if a person is currently inside crosshair!
        const cap = this.cameraAI.captureSignatureAtCrosshair(cx, cy, zoomScale);
        if (cap.ok && cap.signature) {
          this.scannedOutfits.set(p.id, { sig: cap.signature, name: p.nickname, isAlly });
          this.lockedTargetId = isAlly ? null : p.id;
          safeVibrate(28);
          this.spawnFloatingText(
            `ĐÃ QUÉT ÁO: ${p.nickname} ✓`,
            cx,
            cy - 30,
            false,
            isAlly ? '#4ade80' : '#00f0ff',
            true
          );
        } else if (!isAlly) {
          this.lockedTargetId = this.lockedTargetId === p.id ? null : p.id;
          if (this.lockedTargetId === p.id) {
            this.spawnFloatingText('CHĨA VÀO BẠN ĐỂ QUÉT ÁO', cx, cy - 30, false, '#facc15', true);
          }
        }
        this._lastTargetBarKey = '';
        this.renderRadarAndLock();
      });
      bar.appendChild(btn);
    });

    if (this.scannedOutfits.size > 0) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'target-chip target-reset';
      clearBtn.textContent = '↺';
      clearBtn.title = 'Xóa mẫu áo đã quét';
      clearBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.scannedOutfits.clear();
        this.lockedTargetId = null;
        this._lastTargetBarKey = '';
        this.renderRadarAndLock();
      });
      bar.appendChild(clearBtn);
    }
  }

  renderRadarAndLock() {
    const room = this.roomManager.latestRoom;
    const me = room?.players?.[this.roomManager.playerId];
    const snap = this.geoTracker?.getSnapshot();

    this._renderManualTargetBar(room, me);

    // Update target lock indicator below crosshair
    if (this.el.targetLockPill && this.enabled) {
      const target = this.roomManager.resolveTarget(null, this.geoTracker, this.lockedTargetId);
      if (target.targetId && target.targetName) {
        const distStr = target.distance != null ? ` · ${Math.round(target.distance)}m` : '';
        const methodStr =
          target.method === 'manual'
            ? 'KHÓA TAY'
            : target.method === 'compass'
              ? 'LA BÀN'
              : target.method === '1v1'
                ? '1V1'
                : target.method === 'color'
                  ? 'ÁO'
                  : 'AI';
        this.el.targetLockPill.textContent = `LOCK: ${target.targetName}${distStr} [${methodStr}]`;
        this.el.targetLockPill.classList.remove('hidden');
      } else {
        this.el.targetLockPill.classList.add('hidden');
      }
    }

    // Update GPS/Compass status label
    if (this.el.geoStatus && snap) {
      if (snap.gpsStatus === 'denied') {
        this.el.geoStatus.textContent = 'GPS: BỊ CHẶN';
      } else if (snap.gpsStatus === 'active') {
        const acc = snap.accuracy != null ? `±${snap.accuracy}m` : '';
        const hdg = snap.heading != null ? ` ${Math.round(snap.heading)}°` : '';
        this.el.geoStatus.textContent = `GPS ${acc}${hdg}`;
      } else {
        this.el.geoStatus.textContent = 'GPS: ĐANG TÌM...';
      }
    }

    // Render live rotating tactical radar
    const canvas = this.el.radarCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const size = canvas.width;
    const half = size / 2;
    const maxRangeM = 50;
    const radius = half - 5;

    ctx.clearRect(0, 0, size, size);

    // Background & range rings
    ctx.fillStyle = 'rgba(4, 10, 22, 0.78)';
    ctx.beginPath();
    ctx.arc(half, half, radius, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
    ctx.lineWidth = 1;
    [0.33, 0.66, 1].forEach((r) => {
      ctx.beginPath();
      ctx.arc(half, half, radius * r, 0, Math.PI * 2);
      ctx.stroke();
    });

    // Forward FOV aim cone (±45 deg facing UP)
    ctx.fillStyle = 'rgba(0, 240, 255, 0.14)';
    ctx.beginPath();
    ctx.moveTo(half, half);
    ctx.arc(half, half, radius, -Math.PI * 0.75, -Math.PI * 0.25);
    ctx.closePath();
    ctx.fill();

    // Plot other players
    if (room?.players && this.geoTracker) {
      Object.values(room.players).forEach((p) => {
        if (p.id === this.roomManager.playerId || !p.alive) return;
        const m = this.geoTracker.getTargetMetrics(p.geo);
        if (!m) return;

        const normDist = Math.min(1, m.distance / maxRangeM);
        const angleRad = (m.relAngle - 90) * (Math.PI / 180);
        const px = half + Math.cos(angleRad) * (normDist * (radius - 6));
        const py = half + Math.sin(angleRad) * (normDist * (radius - 6));

        const isAlly = me && me.team !== 'ffa' && p.team === me.team;
        ctx.fillStyle = isAlly ? '#22c55e' : '#ff2a55';
        ctx.beginPath();
        ctx.arc(px, py, isAlly ? 3.5 : 4.2, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // Center player chevron facing UP
    ctx.fillStyle = '#00f0ff';
    ctx.beginPath();
    ctx.moveTo(half, half - 6);
    ctx.lineTo(half - 4.5, half + 5);
    ctx.lineTo(half + 4.5, half + 5);
    ctx.closePath();
    ctx.fill();
  }

  _showHitmarker(isCrit) {
    this.el.hitmarker.classList.remove('show', 'crit');
    void this.el.hitmarker.offsetWidth;
    if (isCrit) this.el.hitmarker.classList.add('crit');
    this.el.hitmarker.classList.add('show');
    setTimeout(() => this.el.hitmarker.classList.remove('show', 'crit'), 210);
  }

  _pulseClass(element, className, removeAfterMs = 0) {
    if (!element) return;
    element.classList.remove(className);
    void element.offsetWidth;
    element.classList.add(className);
    if (removeAfterMs > 0) {
      setTimeout(() => element.classList.remove(className), removeAfterMs);
    }
  }
}
