const COLOR_DISPLAY = {
  red: '#ef4444',
  blue: '#3b82f6',
  green: '#22c55e',
  yellow: '#facc15',
  white: '#f8fafc',
  black: '#1f2937'
};

/**
 * Converts RGB (0..255) to HSV (h: 0..360, s: 0..1, v: 0..1).
 */
function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  let h = 0;

  if (delta !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / delta) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / delta + 2);
    else h = 60 * ((rn - gn) / delta + 4);
  }
  if (h < 0) h += 360;

  const s = max === 0 ? 0 : delta / max;
  const v = max;
  return { h, s, v };
}

function classifyHsvPixel({ h, s, v }) {
  if (v <= 0.22) return 'black';
  if (s <= 0.2 && v >= 0.72) return 'white';
  if (s <= 0.2) return v < 0.45 ? 'black' : 'white';
  if (h >= 340 || h <= 22) return 'red';
  if (h >= 35 && h <= 72) return 'yellow';
  if (h >= 78 && h <= 165) return 'green';
  if (h >= 180 && h <= 265) return 'blue';
  if (h > 265 && h < 340) return 'red';
  return 'yellow';
}

/**
 * Maps an HSV pixel into one of 12 fingerprint bins:
 * 0..7 = 8 hue buckets (handles multi-color/patterned shirts cleanly),
 * 8 = black, 9 = dark gray, 10 = light gray, 11 = white.
 */
function hsvToBin12({ h, s, v }) {
  if (v <= 0.2) return 8;
  if (s <= 0.18) {
    if (v <= 0.42) return 9;
    if (v <= 0.72) return 10;
    return 11;
  }
  return Math.floor(((h + 22.5) % 360) / 45) & 7;
}

function normalizeVector(vec) {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-6) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
  return out;
}

export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/**
 * Manages rear camera stream, lazy-loaded COCO-SSD person detection,
 * HSV chest shirt-color matching, mobile throttling, and Practice Mock Camera.
 */
export class CameraAI {
  constructor(videoEl, canvasEl, onStatusChange) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.onStatusChange = onStatusChange || (() => {});

    // Reusable 16x16 sampling canvas for HSV shirt detection
    this.sampleCanvas = document.createElement('canvas');
    this.sampleCanvas.width = 16;
    this.sampleCanvas.height = 16;
    this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });

    // Reusable downscaled inference canvas (3-4x faster COCO-SSD on weak phones)
    this.inferCanvas = document.createElement('canvas');
    this.inferCtx = this.inferCanvas.getContext('2d');
    this.lowEndMode = this._detectLowEndDevice();
    this.inferMaxWidth = this.lowEndMode ? 288 : 384;

    this.stream = null;
    this.model = null;
    this.loadingPromise = null;
    this.running = false;
    this.showBoxes = true;
    this.detections = []; // Mapped to pre-zoom canvas px
    this.lastDetectAt = 0;
    this.lastDrawAt = 0;
    this.overlayCleared = false;
    this.detectIntervalMs = this.lowEndMode ? 220 : 120;
    this.lastInferenceMs = 0;
    this.rafId = null;
    this.noCameraMode = false;
    this.inferenceInFlight = false;
    this.pausedByDeath = false;
    this.pausedByTab = false;
    this.mockTargets = [];
    this.mockStartAt = 0;
  }

  _detectLowEndDevice() {
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 4;
    return cores <= 4 || mem <= 3;
  }

  setPerformanceMode(mode = 'auto') {
    this.lowEndMode = mode === 'low' ? true : mode === 'high' ? false : this._detectLowEndDevice();
    this.inferMaxWidth = this.lowEndMode ? 288 : 384;
    this.detectIntervalMs = this.lowEndMode ? 220 : 120;
    return this.lowEndMode;
  }

  async startCamera() {
    this.stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Trình duyệt không hỗ trợ Camera hoặc trang chưa chạy trên HTTPS (bắt buộc cho điện thoại).'
      );
    }

    const idealW = this.lowEndMode ? 640 : 960;
    const idealH = this.lowEndMode ? 480 : 540;

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: idealW },
          height: { ideal: idealH }
        },
        audio: false
      });
      this.video.srcObject = this.stream;
      await this.video.play();
      this.noCameraMode = false;
      this.resizeCanvas();
      return true;
    } catch (err) {
      const msg =
        err.name === 'NotAllowedError'
          ? 'Bạn đã từ chối quyền Camera. Vui lòng cấp quyền trong cài đặt trình duyệt hoặc dùng Chế độ luyện tập.'
          : err.name === 'NotFoundError'
            ? 'Không tìm thấy camera sau trên thiết bị này.'
            : `Lỗi mở Camera: ${err.message}`;
      throw new Error(msg);
    }
  }

  enablePracticeMode() {
    this.noCameraMode = true;
    this.mockStartAt = performance.now();
    this.mockTargets = [
      { id: 'bot_1', shirtColor: 'red', phase: 0, speed: 0.45, yBias: 0.52, scale: 1 },
      { id: 'bot_2', shirtColor: 'blue', phase: 2.2, speed: 0.34, yBias: 0.48, scale: 0.88 }
    ];
    this.resizeCanvas();
    this.onStatusChange('ready', 'Practice: Mock Camera');
  }

  /**
   * Lazy-loads TF.js & COCO-SSD dynamically so Entry/Lobby stay ultra fast.
   */
  async loadModel() {
    if (this.model) return this.model;
    if (this.loadingPromise) return this.loadingPromise;

    this.onStatusChange('loading', 'AI: Đang tải...');
    this.loadingPromise = (async () => {
      try {
        const [tf, cocoSsd] = await Promise.all([
          import('@tensorflow/tfjs'),
          import('@tensorflow-models/coco-ssd')
        ]);
        await tf.ready();
        this.model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
        if (!this.noCameraMode) {
          this.onStatusChange('ready', 'AI: Sẵn sàng');
        }
        return this.model;
      } catch (err) {
        this.loadingPromise = null;
        if (!this.noCameraMode) {
          this.onStatusChange('error', 'AI: Lỗi tải model');
        }
        throw err;
      }
    })();

    return this.loadingPromise;
  }

  setInferencePaused(paused) {
    this.pausedByDeath = !!paused;
  }

  setTabHidden(hidden) {
    this.pausedByTab = !!hidden;
    if (hidden) {
      this.detections = [];
    }
  }

  _isInferencePaused() {
    return this.pausedByDeath || this.pausedByTab;
  }

  startDetectionLoop() {
    if (this.running) return;
    this.running = true;

    const tick = (ts) => {
      if (!this.running) return;
      this.resizeCanvas();

      if (this.noCameraMode) {
        this._updateMockTargets(ts);
        this._drawMockScene();
      } else {
        if (!this._isInferencePaused() && this.model && this.video.readyState >= 2) {
          if (!this.inferenceInFlight && ts - this.lastDetectAt >= this.detectIntervalMs) {
            this.lastDetectAt = ts;
            this._runInferenceStep();
          }
        }
        // Skip redraw completely when boxes are hidden; cap redraw rate on weak phones
        if (!this.showBoxes) {
          if (!this.overlayCleared) {
            this.clearOverlay();
            this.overlayCleared = true;
          }
        } else {
          this.overlayCleared = false;
          const minDrawGap = this.lowEndMode ? 50 : 0;
          if (ts - this.lastDrawAt >= minDrawGap) {
            this.lastDrawAt = ts;
            this._drawOverlay();
          }
        }
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  async _runInferenceStep() {
    this.inferenceInFlight = true;
    const t0 = performance.now();
    try {
      const natW = this.video.videoWidth || 1;
      const natH = this.video.videoHeight || 1;
      const ratio = Math.min(1, this.inferMaxWidth / natW);
      const iw = Math.max(160, Math.round(natW * ratio));
      const ih = Math.max(90, Math.round(natH * ratio));
      if (this.inferCanvas.width !== iw || this.inferCanvas.height !== ih) {
        this.inferCanvas.width = iw;
        this.inferCanvas.height = ih;
      }

      // Draw downscaled frame onto tiny offscreen canvas for fast CPU/WebGL inference
      this.inferCtx.drawImage(this.video, 0, 0, iw, ih);
      const preds = await this.model.detect(this.inferCanvas, this.lowEndMode ? 4 : 6, 0.52);
      if (this._isInferencePaused() || !this.running) return;

      const scaleBackX = natW / iw;
      const scaleBackY = natH / ih;
      const prevDetections = this.detections;

      this.detections = preds
        .filter((p) => p.class === 'person')
        .map((p) => {
          const rawVideoBox = [
            p.bbox[0] * scaleBackX,
            p.bbox[1] * scaleBackY,
            p.bbox[2] * scaleBackX,
            p.bbox[3] * scaleBackY
          ];
          const viewportBox = this._mapBoxToViewport({ bbox: rawVideoBox, score: p.score });
          const shirtColor = this._sampleShirtColor(rawVideoBox);

          // Temporal EMA smoothing so boxes stay steady on low-FPS budget phones
          const match = prevDetections.find(
            (prev) =>
              Math.hypot(
                prev.x + prev.w / 2 - (viewportBox.x + viewportBox.w / 2),
                prev.y + prev.h / 2 - (viewportBox.y + viewportBox.h / 2)
              ) < Math.max(80, viewportBox.w * 0.6)
          );
          if (match) {
            const alpha = 0.58;
            return {
              x: match.x + (viewportBox.x - match.x) * alpha,
              y: match.y + (viewportBox.y - match.y) * alpha,
              w: match.w + (viewportBox.w - match.w) * alpha,
              h: match.h + (viewportBox.h - match.h) * alpha,
              score: viewportBox.score,
              shirtColor: shirtColor || match.shirtColor,
              rawBbox: rawVideoBox
            };
          }
          return { ...viewportBox, shirtColor, rawBbox: rawVideoBox };
        });
    } catch {
      // Preserve last stable detection frame on transient GPU/WebGL hiccup
    } finally {
      const dt = performance.now() - t0;
      this.lastInferenceMs = Math.round(dt);
      // Adaptive throttle: always leave headroom so touch events & FIRE stay instant
      const minGap = this.lowEndMode ? 180 : 110;
      this.detectIntervalMs = Math.max(minGap, Math.min(480, Math.round(dt * 1.45)));
      this.inferenceInFlight = false;
    }
  }

  /**
   * Samples dominant HSV shirt color from the chest region (30%-65% H, 30%-70% W)
   * of the raw video bounding box using a reusable 16x16 offscreen canvas.
   */
  _sampleShirtColor(rawBbox) {
    const [vx, vy, vw, vh] = rawBbox;
    const natW = this.video.videoWidth || 1;
    const natH = this.video.videoHeight || 1;

    const sx = Math.max(0, Math.min(natW - 1, vx + vw * 0.3));
    const sy = Math.max(0, Math.min(natH - 1, vy + vh * 0.3));
    const sw = Math.max(1, Math.min(natW - sx, vw * 0.4));
    const sh = Math.max(1, Math.min(natH - sy, vh * 0.35));

    try {
      this.sampleCtx.drawImage(this.video, sx, sy, sw, sh, 0, 0, 16, 16);
      const { data } = this.sampleCtx.getImageData(0, 0, 16, 16);
      const counts = { red: 0, blue: 0, green: 0, yellow: 0, white: 0, black: 0 };

      for (let i = 0; i < data.length; i += 4) {
        const hsv = rgbToHsv(data[i], data[i + 1], data[i + 2]);
        counts[classifyHsvPixel(hsv)] += 1;
      }

      let bestColor = null;
      let bestCount = -1;
      Object.entries(counts).forEach(([color, count]) => {
        if (count > bestCount) {
          bestCount = count;
          bestColor = color;
        }
      });
      return bestColor;
    } catch {
      return null;
    }
  }

  _updateMockTargets(ts) {
    const t = (ts - this.mockStartAt) / 1000;
    const w = this.canvas.width || window.innerWidth;
    const h = this.canvas.height || window.innerHeight;

    this.detections = this.mockTargets.map((bot) => {
      const boxH = Math.min(h * 0.62, 240) * bot.scale;
      const boxW = boxH * 0.42;
      const sway = Math.sin(t * bot.speed + bot.phase);
      const cx = w * 0.5 + sway * (w * 0.3);
      const cy = h * bot.yBias;
      return {
        x: cx - boxW / 2,
        y: cy - boxH / 2,
        w: boxW,
        h: boxH,
        score: 0.99,
        shirtColor: bot.shirtColor,
        mockBotId: bot.id,
        rawBbox: null
      };
    });
  }

  _drawMockScene() {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const grad = this.ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#0b1220');
    grad.addColorStop(0.58, '#172033');
    grad.addColorStop(1, '#090d16');
    this.ctx.fillStyle = grad;
    this.ctx.fillRect(0, 0, w, h);

    // Subtle tactical grid floor
    this.ctx.strokeStyle = 'rgba(0, 240, 255, 0.1)';
    this.ctx.lineWidth = 1;
    const horizon = h * 0.62;
    for (let x = 0; x < w; x += 48) {
      this.ctx.beginPath();
      this.ctx.moveTo(x, horizon);
      this.ctx.lineTo(x + (x - w / 2) * 0.9, h);
      this.ctx.stroke();
    }

    // Draw humanoid targets
    this.detections.forEach((box) => {
      const headR = box.w * 0.24;
      const headCx = box.x + box.w / 2;
      const headCy = box.y + headR + 4;

      // Head
      this.ctx.fillStyle = '#e2e8f0';
      this.ctx.beginPath();
      this.ctx.arc(headCx, headCy, headR, 0, Math.PI * 2);
      this.ctx.fill();

      // Torso (shirt color)
      this.ctx.fillStyle = COLOR_DISPLAY[box.shirtColor] || '#ef4444';
      this.ctx.fillRect(box.x + box.w * 0.12, box.y + box.h * 0.22, box.w * 0.76, box.h * 0.44);

      // Legs
      this.ctx.fillStyle = '#334155';
      this.ctx.fillRect(box.x + box.w * 0.18, box.y + box.h * 0.66, box.w * 0.24, box.h * 0.34);
      this.ctx.fillRect(box.x + box.w * 0.58, box.y + box.h * 0.66, box.w * 0.24, box.h * 0.34);
    });

    if (this.showBoxes) {
      this._drawBoxesOnly();
    }
  }

  stopDetectionLoop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.clearOverlay();
  }

  stopCamera() {
    this.stopDetectionLoop();
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
    }
    this.detections = [];
  }

  setShowBoxes(visible) {
    this.showBoxes = !!visible;
    if (!this.showBoxes && !this.noCameraMode) this.clearOverlay();
  }

  resizeCanvas() {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect?.width || window.innerWidth));
    const h = Math.max(1, Math.round(rect?.height || window.innerHeight));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /**
   * Exact mapping from natural video pixels (`videoWidth x videoHeight`)
   * to `object-fit: cover` display pixels (`clientWidth x clientHeight`).
   */
  _mapBoxToViewport(pred) {
    const [vx, vy, vw, vh] = pred.bbox;
    const natW = this.video.videoWidth || 1;
    const natH = this.video.videoHeight || 1;
    const dispW = this.canvas.width || window.innerWidth;
    const dispH = this.canvas.height || window.innerHeight;

    const scale = Math.max(dispW / natW, dispH / natH);
    const offsetX = (dispW - natW * scale) / 2;
    const offsetY = (dispH - natH * scale) / 2;

    return {
      x: vx * scale + offsetX,
      y: vy * scale + offsetY,
      w: vw * scale,
      h: vh * scale,
      score: pred.score
    };
  }

  _drawOverlay() {
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.ctx.clearRect(0, 0, w, h);
    if (this.showBoxes && this.detections.length > 0) {
      this._drawBoxesOnly();
    }
  }

  /**
   * Computes tight inner head & torso hitboxes inside the crude COCO-SSD outer box
   * so shooting empty ceiling/wall/plant background corners never registers false hits.
   */
  _getTightHitZones(box) {
    const head = {
      x: box.x + box.w * 0.32,
      y: box.y + box.h * 0.06,
      w: box.w * 0.36,
      h: box.h * 0.18
    };
    const body = {
      x: box.x + box.w * 0.23,
      y: box.y + box.h * 0.24,
      w: box.w * 0.54,
      h: box.h * 0.72
    };
    return { head, body };
  }

  _drawBoxesOnly() {
    this.detections.forEach((box) => {
      const { head, body } = this._getTightHitZones(box);

      // Subtle dashed outer AI bounding box (raw COCO-SSD reference only)
      this.ctx.save();
      this.ctx.setLineDash([5, 5]);
      this.ctx.strokeStyle = 'rgba(0, 240, 255, 0.38)';
      this.ctx.lineWidth = 1.2;
      this.ctx.strokeRect(box.x, box.y, box.w, box.h);
      this.ctx.restore();

      // Active Body hitbox (solid cyan-green)
      this.ctx.strokeStyle = 'rgba(34, 197, 94, 0.9)';
      this.ctx.lineWidth = 2;
      this.ctx.strokeRect(body.x, body.y, body.w, body.h);

      // Active Headshot hitbox (centered upper silhouette only)
      this.ctx.fillStyle = 'rgba(255, 59, 92, 0.22)';
      this.ctx.fillRect(head.x, head.y, head.w, head.h);
      this.ctx.strokeStyle = 'rgba(250, 204, 21, 0.95)';
      this.ctx.lineWidth = 1.8;
      this.ctx.strokeRect(head.x, head.y, head.w, head.h);

      // Compact label above active head box
      const pct = Math.round(box.score * 100);
      const tag = `TARGET ${pct}%`;
      this.ctx.fillStyle = 'rgba(9, 13, 22, 0.8)';
      this.ctx.fillRect(head.x, Math.max(0, head.y - 18), 78, 16);
      this.ctx.fillStyle = COLOR_DISPLAY[box.shirtColor] || '#4ade80';
      this.ctx.font = 'bold 10px sans-serif';
      this.ctx.fillText(tag, head.x + 4, Math.max(12, head.y - 6));
    });
  }

  clearOverlay() {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /**
   * Extracts a compact 24-float 2-zone HSV outfit fingerprint (upper chest + lower torso).
   * Handles multi-colored, striped, or patterned shirts without any QR stickers!
   */
  extractOutfitSignature(detection) {
    if (!detection) return null;
    if (this.noCameraMode && detection.mockBotId) {
      const vec = new Float32Array(24);
      const bin = detection.shirtColor === 'blue' ? 5 : detection.shirtColor === 'green' ? 3 : 0;
      vec[bin] = 0.7;
      vec[12 + 8] = 0.7; // dark pants
      return normalizeVector(vec);
    }
    const rawBbox = detection.rawBbox;
    if (!rawBbox || !this.video || this.video.readyState < 2) return null;

    const [vx, vy, vw, vh] = rawBbox;
    const natW = this.video.videoWidth || 1;
    const natH = this.video.videoHeight || 1;

    const sx = Math.max(0, Math.min(natW - 1, vx + vw * 0.26));
    const sy = Math.max(0, Math.min(natH - 1, vy + vh * 0.26));
    const sw = Math.max(1, Math.min(natW - sx, vw * 0.48));
    const sh = Math.max(1, Math.min(natH - sy, vh * 0.54));

    try {
      this.sampleCtx.drawImage(this.video, sx, sy, sw, sh, 0, 0, 16, 16);
      const { data } = this.sampleCtx.getImageData(0, 0, 16, 16);
      const hist = new Float32Array(24);

      for (let y = 0; y < 16; y++) {
        const zoneOffset = y < 8 ? 0 : 12;
        for (let x = 0; x < 16; x++) {
          const idx = (y * 16 + x) * 4;
          const bin = hsvToBin12(rgbToHsv(data[idx], data[idx + 1], data[idx + 2]));
          hist[zoneOffset + bin] += 1;
        }
      }
      return normalizeVector(hist);
    } catch {
      return null;
    }
  }

  /**
   * Captures the outfit fingerprint of the person currently under the crosshair.
   */
  captureSignatureAtCrosshair(crosshairX, crosshairY, zoomScale = 1) {
    const hit = this.checkCrosshairHit(crosshairX, crosshairY, zoomScale, 0.04, true);
    if (!hit.hit || !hit.signature) {
      return { ok: false, signature: null, shirtColor: null };
    }
    return { ok: true, signature: hit.signature, shirtColor: hit.shirtColor };
  }

  /**
   * Matches an extracted 24-float signature against saved player signatures (Map or Object).
   * Requires minimum cosine similarity >= 0.74 and margin >= 0.05 to prevent wrong-target hits.
   */
  matchOutfitSignature(sig, signaturesMap) {
    if (!sig || !signaturesMap || signaturesMap.size === 0) {
      return { matchedId: null, score: 0, margin: 0, ambiguous: false };
    }
    const entries = [];
    signaturesMap.forEach((entry, pid) => {
      if (entry?.sig) {
        entries.push({ pid, entry, score: cosineSimilarity(sig, entry.sig) });
      }
    });
    if (entries.length === 0) {
      return { matchedId: null, score: 0, margin: 0, ambiguous: false };
    }
    entries.sort((a, b) => b.score - a.score);
    const best = entries[0];
    const second = entries[1]?.score ?? 0;
    const margin = best.score - second;
    if (best.score < 0.74) {
      return { matchedId: null, score: best.score, margin, ambiguous: false };
    }
    if (entries.length > 1 && margin < 0.05) {
      return { matchedId: null, score: best.score, margin, ambiguous: true };
    }
    return {
      matchedId: best.pid,
      entry: best.entry,
      score: best.score,
      margin,
      ambiguous: false
    };
  }

  /**
   * Checks crosshair hit ONLY against the tightened inner Head & Body silhouette zones
   * (never the empty corners of the crude outer COCO-SSD rectangle).
   */
  checkCrosshairHit(crosshairX, crosshairY, zoomScale = 1, toleranceRatio = 0.008, includeSignature = false) {
    const cx = this.canvas.width / 2;
    const cy = this.canvas.height / 2;
    const px = cx + (crosshairX - cx) / zoomScale;
    const py = cy + (crosshairY - cy) / zoomScale;
    const tol = (this.canvas.width * toleranceRatio) / zoomScale;

    let bestHit = null;
    let bestDist = Infinity;

    for (const box of this.detections) {
      const { head, body } = this._getTightHitZones(box);
      const inHead =
        px >= head.x - tol &&
        px <= head.x + head.w + tol &&
        py >= head.y - tol &&
        py <= head.y + head.h + tol;
      const inBody =
        px >= body.x - tol &&
        px <= body.x + body.w + tol &&
        py >= body.y - tol &&
        py <= body.y + body.h + tol;

      if (inHead || inBody) {
        const refBox = inHead ? head : body;
        const dist = Math.hypot(px - (refBox.x + refBox.w / 2), py - (refBox.y + refBox.h / 2));
        if (dist < bestDist) {
          bestDist = dist;
          bestHit = {
            hit: true,
            isHeadshot: inHead,
            shirtColor: box.shirtColor || null,
            bbox: box,
            signature: includeSignature ? this.extractOutfitSignature(box) : null
          };
        }
      }
    }

    return bestHit || { hit: false, isHeadshot: false, shirtColor: null, bbox: null, signature: null };
  }
}
