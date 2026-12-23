/**
 * Procedural 3D Spatial Web Audio API sound engine (zero external assets).
 * Uses StereoPannerNode + distance attenuation for directional combat audio
 * and safely unlocks AudioContext on iOS Safari first user gesture.
 */
class AudioManager {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this._unlockedBufferPlayed = false;
  }

  unlock() {
    try {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.ctx && !this._unlockedBufferPlayed) {
        const buffer = this.ctx.createBuffer(1, 1, 22050);
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(this.ctx.destination);
        src.start(0);
        this._unlockedBufferPlayed = true;
      }
    } catch {
      // Ignore audio init errors on restricted environments
    }
  }

  _ready() {
    if (this.muted) return false;
    this.unlock();
    return !!this.ctx && this.ctx.state === 'running';
  }

  /**
   * Routes audio through a StereoPannerNode + distance gain attenuation.
   * pan: -1 (left) .. 0 (center) .. +1 (right)
   * distance: 1 (close) .. 4 (far)
   */
  _createSpatialOutput(pan = 0, distance = 1) {
    const out = this.ctx.createGain();
    const clampedDist = Math.max(1, Math.min(4, distance));
    out.gain.value = 1 / (0.8 + 0.2 * clampedDist);

    if (typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      out.connect(panner).connect(this.ctx.destination);
    } else {
      out.connect(this.ctx.destination);
    }
    return out;
  }

  _createNoiseBuffer(durationSec, decayFactor = 0.28) {
    const size = Math.max(1, Math.floor(this.ctx.sampleRate * durationSec));
    const buffer = this.ctx.createBuffer(1, size, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < size; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (size * decayFactor));
    }
    return buffer;
  }

  playShoot(weaponId = 'carbine') {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(0.08, 1);

    if (weaponId === 'shotgun') {
      // Heavy booming low-end blast + wide noise spread
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.exponentialRampToValueAtTime(30, now + 0.22);
      gain.gain.setValueAtTime(0.42, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain).connect(dest);
      osc.start(now);
      osc.stop(now + 0.25);

      const noise = this.ctx.createBufferSource();
      noise.buffer = this._createNoiseBuffer(0.24, 0.34);
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(2200, now);
      filter.frequency.exponentialRampToValueAtTime(420, now + 0.22);
      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.48, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      noise.connect(filter).connect(nGain).connect(dest);
      noise.start(now);
      return;
    }

    if (weaponId === 'sniper') {
      // Railgun high-energy whip crack + sub punch + tail shimmer
      const sub = this.ctx.createOscillator();
      const sGain = this.ctx.createGain();
      sub.type = 'triangle';
      sub.frequency.setValueAtTime(280, now);
      sub.frequency.exponentialRampToValueAtTime(36, now + 0.34);
      sGain.gain.setValueAtTime(0.4, now);
      sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
      sub.connect(sGain).connect(dest);
      sub.start(now);
      sub.stop(now + 0.37);

      const zap = this.ctx.createOscillator();
      const zGain = this.ctx.createGain();
      zap.type = 'sawtooth';
      zap.frequency.setValueAtTime(1600, now);
      zap.frequency.exponentialRampToValueAtTime(180, now + 0.16);
      zGain.gain.setValueAtTime(0.22, now);
      zGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      zap.connect(zGain).connect(dest);
      zap.start(now);
      zap.stop(now + 0.19);

      const noise = this.ctx.createBufferSource();
      noise.buffer = this._createNoiseBuffer(0.28, 0.22);
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2600, now);
      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.38, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      noise.connect(filter).connect(nGain).connect(dest);
      noise.start(now);
      return;
    }

    // Default: Pulse Carbine (crisp rapid-fire burst)
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(195, now);
    osc.frequency.exponentialRampToValueAtTime(44, now + 0.11);
    oscGain.gain.setValueAtTime(0.28, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(oscGain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.13);

    const noise = this.ctx.createBufferSource();
    noise.buffer = this._createNoiseBuffer(0.09, 0.28);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1850, now);
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.32, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    noise.connect(filter).connect(nGain).connect(dest);
    noise.start(now);
  }

  playHit(pan = 0) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(pan, 1);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1120, now);
    osc.frequency.exponentialRampToValueAtTime(480, now + 0.06);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  playHeadshot(pan = 0) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(pan, 1);
    [1320, 1760].forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.045);
      gain.gain.setValueAtTime(0.24, now + idx * 0.045);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.045 + 0.12);
      osc.connect(gain).connect(dest);
      osc.start(now + idx * 0.045);
      osc.stop(now + idx * 0.045 + 0.13);
    });
  }

  playReload() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(0.22, 1);
    [0, 0.45, 0.95].forEach((offset, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'square';
      const f = i === 0 ? 320 : i === 1 ? 240 : 520;
      osc.frequency.setValueAtTime(f, now + offset);
      osc.frequency.exponentialRampToValueAtTime(f * 0.7, now + offset + 0.07);
      gain.gain.setValueAtTime(0.08, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.08);
      osc.connect(gain).connect(dest);
      osc.start(now + offset);
      osc.stop(now + offset + 0.09);
    });
  }

  playWeaponSwitch() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(0.25, 1);
    [420, 680].forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + idx * 0.05);
      gain.gain.setValueAtTime(0.11, now + idx * 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.05 + 0.07);
      osc.connect(gain).connect(dest);
      osc.start(now + idx * 0.05);
      osc.stop(now + idx * 0.05 + 0.08);
    });
  }

  playDamage(pan = 0) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(pan, 1);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.17);
    gain.gain.setValueAtTime(0.26, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.2);
  }

  playGrenadeThrow() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(-0.2, 1);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.16);
    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.19);
  }

  playGrenadeExplode(pan = 0, distance = 1.2) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(pan, distance);

    const boom = this.ctx.createOscillator();
    const bGain = this.ctx.createGain();
    boom.type = 'sine';
    boom.frequency.setValueAtTime(115, now);
    boom.frequency.exponentialRampToValueAtTime(24, now + 0.55);
    bGain.gain.setValueAtTime(0.55, now);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
    boom.connect(bGain).connect(dest);
    boom.start(now);
    boom.stop(now + 0.6);

    const noise = this.ctx.createBufferSource();
    noise.buffer = this._createNoiseBuffer(0.55, 0.35);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.frequency.exponentialRampToValueAtTime(160, now + 0.52);
    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.46, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
    noise.connect(filter).connect(nGain).connect(dest);
    noise.start(now);
  }

  playShieldActivate() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(0, 1);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(260, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.28);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + 0.34);
  }

  playShieldBlock(pan = 0) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(pan, 1);
    [760, 1080].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.03);
      gain.gain.setValueAtTime(0.14, now + i * 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.03 + 0.14);
      osc.connect(gain).connect(dest);
      osc.start(now + i * 0.03);
      osc.stop(now + i * 0.03 + 0.15);
    });
  }

  playHeal() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(0, 1);
    [440, 554, 659, 880].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.06);
      gain.gain.setValueAtTime(0.11, now + i * 0.06);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.06 + 0.18);
      osc.connect(gain).connect(dest);
      osc.start(now + i * 0.06);
      osc.stop(now + i * 0.06 + 0.2);
    });
  }

  playCountdown(isGo = false) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const dest = this._createSpatialOutput(0, 1);
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isGo ? 987 : 523, now);
    gain.gain.setValueAtTime(0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isGo ? 0.35 : 0.15));
    osc.connect(gain).connect(dest);
    osc.start(now);
    osc.stop(now + (isGo ? 0.36 : 0.16));
  }
}

export const audioManager = new AudioManager();
