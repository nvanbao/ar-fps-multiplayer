import * as tf from '@tensorflow/tfjs';
import * as cocoSsd from '@tensorflow-models/coco-ssd';

/**
 * Manages rear camera stream + client-side COCO-SSD person detection.
 * Maps video coordinates accurately to `object-fit: cover` viewport coordinates.
 */
export class CameraAI {
  constructor(videoEl, canvasEl, onStatusChange) {
    this.video = videoEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.onStatusChange = onStatusChange || (() => {});

    this.stream = null;
    this.model = null;
    this.running = false;
    this.showBoxes = true;
    this.detections = []; // Mapped to viewport px
    this.lastDetectAt = 0;
    this.detectIntervalMs = 85; // ~11-12 FPS detection loop
    this.rafId = null;
    this.noCameraMode = false;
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
          ? 'Bạn đã từ chối quyền Camera. Vui lòng cấp quyền trong cài đặt trình duyệt rồi thử lại.'
          : err.name === 'NotFoundError'
            ? 'Không tìm thấy camera sau trên thiết bị này.'
            : `Lỗi mở Camera: ${err.message}`;
      throw new Error(msg);
    }
  }

  enableNoCameraMode() {
    this.noCameraMode = true;
    this.resizeCanvas();
    this.onStatusChange('nocam', 'AI: Chế độ thử (Không cam)');
  }

  async loadModel() {
    if (this.model) return this.model;
    this.onStatusChange('loading', 'AI: Đang tải model...');
    try {
      await tf.ready();
      this.model = await cocoSsd.load({ base: 'lite_mobilenet_v2' });
      this.onStatusChange('ready', 'AI: Sẵn sàng');
      return this.model;
    } catch (err) {
      this.onStatusChange('error', 'AI: Lỗi tải model');
      throw err;
    }
  }

  startDetectionLoop() {
    if (this.running) return;
    this.running = true;
    const tick = async (ts) => {
      if (!this.running) return;
      this.resizeCanvas();
      if (!this.noCameraMode && this.model && this.video.readyState >= 2) {
        if (ts - this.lastDetectAt >= this.detectIntervalMs) {
          this.lastDetectAt = ts;
          try {
            const preds = await this.model.detect(this.video, 6, 0.42);
            this.detections = preds
              .filter((p) => p.class === 'person')
              .map((p) => this._mapBoxToViewport(p));
          } catch {
            // Keep previous detections on transient frame error
          }
        }
      } else {
        this.detections = [];
      }
      this._drawOverlay();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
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
  }

  setShowBoxes(visible) {
    this.showBoxes = !!visible;
    if (!this.showBoxes) this.clearOverlay();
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
   * Accurate mapping from natural video pixels -> `object-fit: cover` display pixels.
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
    if (!this.showBoxes || this.detections.length === 0) return;

    this.detections.forEach((box) => {
      const headH = box.h * 0.2;
      // Body box
      this.ctx.strokeStyle = 'rgba(0, 240, 255, 0.78)';
      this.ctx.lineWidth = 2;
      this.ctx.strokeRect(box.x, box.y, box.w, box.h);

      // Headshot zone (top 20%)
      this.ctx.fillStyle = 'rgba(255, 59, 92, 0.16)';
      this.ctx.fillRect(box.x, box.y, box.w, headH);
      this.ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      this.ctx.lineWidth = 1.5;
      this.ctx.strokeRect(box.x, box.y, box.w, headH);

      // Label
      const pct = Math.round(box.score * 100);
      this.ctx.fillStyle = 'rgba(9, 13, 22, 0.75)';
      this.ctx.fillRect(box.x, Math.max(0, box.y - 18), 84, 16);
      this.ctx.fillStyle = '#00f0ff';
      this.ctx.font = 'bold 11px sans-serif';
      this.ctx.fillText(`TARGET ${pct}%`, box.x + 4, Math.max(12, box.y - 6));
    });
  }

  clearOverlay() {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /**
   * Checks whether the screen-center crosshair falls inside any detected `person` bbox.
   * Accounts for CSS zoom scale applied on `#camera-stage`.
   */
  checkCrosshairHit(crosshairX, crosshairY, zoomScale = 1) {
    const cx = this.canvas.width / 2;
    const cy = this.canvas.height / 2;
    // Transform viewport crosshair coordinate into pre-zoom canvas coordinate
    const px = cx + (crosshairX - cx) / zoomScale;
    const py = cy + (crosshairY - cy) / zoomScale;

    for (const box of this.detections) {
      if (px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h) {
        const relY = (py - box.y) / Math.max(1, box.h);
        return {
          hit: true,
          isHeadshot: relY <= 0.2,
          bbox: box
        };
      }
    }

    return { hit: false, isHeadshot: false, bbox: null };
  }
}
