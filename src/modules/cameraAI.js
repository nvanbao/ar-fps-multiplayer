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

    this.stream = null;
    this.model = null;
    this.loadingPromise = null;
    this.running = false;
    this.showBoxes = true;
    this.detections = []; // Mapped to pre-zoom canvas px
    this.lastDetectAt = 0;
    this.detectIntervalMs = 85; // ~12 FPS AI inference
    this.rafId = null;
    this.noCameraMode = false;
    this.inferenceInFlight = false;
    this.pausedByDeath = false;
    this.pausedByTab = false;
    this.mockTargets = [];
    this.mockStartAt = 0;
  }

  async startCamera() {
    this.stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        'Trình duyệt không hỗ trợ Camera hoặc trang chưa chạy trên HTTPS (bắt buộc cho điện thoại).'
      );
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 }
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
        this._drawOverlay();
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  async _runInferenceStep() {
    this.inferenceInFlight = true;
    try {
      const preds = await this.model.detect(this.video, 6, 0.42);
      if (this._isInferencePaused() || !this.running) return;
      this.detections = preds
        .filter((p) => p.class === 'person')
        .map((p) => {
          const viewportBox = this._mapBoxToViewport(p);
          const shirtColor = this._sampleShirtColor(p.bbox);
          return { ...viewportBox, shirtColor };
        });
    } catch {
      // Preserve last stable detection frame on transient GPU/WebGL hiccup
    } finally {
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
        shirtColor: bot.shirtColor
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

  _drawBoxesOnly() {
    this.detections.forEach((box) => {
      const headH = box.h * 0.2;
      this.ctx.strokeStyle = 'rgba(0, 240, 255, 0.82)';
      this.ctx.lineWidth = 2;
      this.ctx.strokeRect(box.x, box.y, box.w, box.h);

      // Headshot zone (top 20%)
      this.ctx.fillStyle = 'rgba(255, 59, 92, 0.16)';
      this.ctx.fillRect(box.x, box.y, box.w, headH);
      this.ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
      this.ctx.lineWidth = 1.5;
      this.ctx.strokeRect(box.x, box.y, box.w, headH);

      // Label with detected shirt color
      const pct = Math.round(box.score * 100);
      const tag = `PERSON ${pct}%${box.shirtColor ? ` · ${box.shirtColor.toUpperCase()}` : ''}`;
      this.ctx.fillStyle = 'rgba(9, 13, 22, 0.78)';
      this.ctx.fillRect(box.x, Math.max(0, box.y - 18), Math.max(96, tag.length * 6.5), 16);
      this.ctx.fillStyle = COLOR_DISPLAY[box.shirtColor] || '#00f0ff';
      this.ctx.font = 'bold 11px sans-serif';
      this.ctx.fillText(tag, box.x + 4, Math.max(12, box.y - 6));
    });
  }

  clearOverlay() {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /**
   * Checks crosshair hit accounting for CSS AIM zoom AND a forgiving ~2.8% screen-width
   * aim tolerance for crisp real-world mobile gunplay.
   */
  checkCrosshairHit(crosshairX, crosshairY, zoomScale = 1, toleranceRatio = 0.028) {
    const cx = this.canvas.width / 2;
    const cy = this.canvas.height / 2;
    const px = cx + (crosshairX - cx) / zoomScale;
    const py = cy + (crosshairY - cy) / zoomScale;
    const tolerance = (this.canvas.width * toleranceRatio) / zoomScale;

    let bestHit = null;
    let bestDist = Infinity;

    for (const box of this.detections) {
      const expandedLeft = box.x - tolerance;
      const expandedRight = box.x + box.w + tolerance;
      const expandedTop = box.y - tolerance;
      const expandedBottom = box.y + box.h + tolerance;

      if (px >= expandedLeft && px <= expandedRight && py >= expandedTop && py <= expandedBottom) {
        const boxCx = box.x + box.w / 2;
        const boxCy = box.y + box.h / 2;
        const dist = Math.hypot(px - boxCx, py - boxCy);
        if (dist < bestDist) {
          bestDist = dist;
          const relY = Math.max(0, Math.min(1, (py - box.y) / Math.max(1, box.h)));
          bestHit = {
            hit: true,
            isHeadshot: relY <= 0.2,
            shirtColor: box.shirtColor || null,
            bbox: box
          };
        }
      }
    }

    return bestHit || { hit: false, isHeadshot: false, shirtColor: null, bbox: null };
  }
}
