/**
 * Device Geolocation (GPS) + Compass Heading (DeviceOrientation) tracker.
 * Enables real-world player positioning on the Tactical Radar and bearing-based
 * target locking so multi-color/patterned shirts no longer break identification.
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_M = 6371000;

export function distanceMeters(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return Infinity;
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function bearingDeg(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
}

export function angleDiffDeg(a, b) {
  if (a == null || b == null) return 180;
  let diff = ((b - a + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

export class GeoTracker {
  constructor({ onUpdate } = {}) {
    this.onUpdate = onUpdate || (() => {});
    this.watchId = null;
    this.orientationBound = false;
    this.lastEmitAt = 0;
    this.emitIntervalMs = 1100;

    this.state = {
      lat: null,
      lng: null,
      accuracy: null,
      heading: null, // 0..360 clockwise from North
      gpsStatus: 'idle', // idle | active | denied | unsupported
      compassStatus: 'idle', // idle | active | denied | unsupported
      updatedAt: 0
    };

    this._onOrientation = this._onOrientation.bind(this);
  }

  getSnapshot() {
    return { ...this.state };
  }

  hasGps() {
    return this.state.lat != null && this.state.lng != null;
  }

  hasCompass() {
    return this.state.heading != null;
  }

  start() {
    this._startGps();
    this._startCompassListener();
  }

  stop() {
    if (this.watchId != null && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    if (this.orientationBound) {
      window.removeEventListener('deviceorientationabsolute', this._onOrientation, true);
      window.removeEventListener('deviceorientation', this._onOrientation, true);
      this.orientationBound = false;
    }
  }

  /**
   * Must be called inside a user gesture (click/tap) on iOS 13+ Safari.
   */
  async requestCompassPermission() {
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      this.state.compassStatus = 'unsupported';
      return false;
    }
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res === 'granted') {
          this.state.compassStatus = 'active';
          this._startCompassListener();
          return true;
        }
        this.state.compassStatus = 'denied';
        return false;
      } catch {
        this.state.compassStatus = 'denied';
        return false;
      }
    }
    this._startCompassListener();
    return true;
  }

  _startGps() {
    if (!navigator.geolocation) {
      this.state.gpsStatus = 'unsupported';
      this._emit(true);
      return;
    }
    if (this.watchId != null) return;

    this.state.gpsStatus = 'idle';
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        this.state.lat = Number(pos.coords.latitude.toFixed(6));
        this.state.lng = Number(pos.coords.longitude.toFixed(6));
        this.state.accuracy = Math.round(pos.coords.accuracy || 0);
        this.state.gpsStatus = 'active';
        this.state.updatedAt = Date.now();
        if (pos.coords.heading != null && !Number.isNaN(pos.coords.heading) && this.state.heading == null) {
          this.state.heading = Math.round(pos.coords.heading) % 360;
        }
        this._emit(false);
      },
      (err) => {
        this.state.gpsStatus = err.code === 1 ? 'denied' : 'idle';
        this._emit(true);
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 12000
      }
    );
  }

  _startCompassListener() {
    if (this.orientationBound) return;
    if (typeof DeviceOrientationEvent === 'undefined') {
      this.state.compassStatus = 'unsupported';
      return;
    }
    window.addEventListener('deviceorientationabsolute', this._onOrientation, true);
    window.addEventListener('deviceorientation', this._onOrientation, true);
    this.orientationBound = true;
  }

  _onOrientation(event) {
    let heading = null;
    if (typeof event.webkitCompassHeading === 'number' && !Number.isNaN(event.webkitCompassHeading)) {
      heading = event.webkitCompassHeading;
    } else if (typeof event.alpha === 'number' && !Number.isNaN(event.alpha)) {
      heading = (360 - event.alpha) % 360;
    }
    if (heading == null) return;

    // Adjust for landscape orientation (90 / -90 deg screen rotation)
    const screenAngle =
      (window.screen?.orientation && typeof window.screen.orientation.angle === 'number'
        ? window.screen.orientation.angle
        : Number(window.orientation || 0)) || 0;
    const adjusted = (heading + screenAngle + 360) % 360;

    // Smooth circular interpolation to reduce compass jitter
    if (this.state.heading == null) {
      this.state.heading = adjusted;
    } else {
      const delta = angleDiffDeg(this.state.heading, adjusted);
      this.state.heading = (this.state.heading + delta * 0.35 + 360) % 360;
    }
    this.state.compassStatus = 'active';
    this._emit(false);
  }

  _emit(force) {
    const now = Date.now();
    if (!force && now - this.lastEmitAt < this.emitIntervalMs) return;
    this.lastEmitAt = now;
    this.onUpdate(this.getSnapshot());
  }

  /**
   * Computes relative bearing, angle error from our crosshair heading, and distance
   * to a target player's geo object.
   */
  getTargetMetrics(targetGeo) {
    if (!this.hasGps() || !targetGeo || targetGeo.lat == null || targetGeo.lng == null) {
      return null;
    }
    const dist = distanceMeters(this.state, targetGeo);
    const bearing = bearingDeg(this.state, targetGeo);
    const relAngle = this.hasCompass() ? angleDiffDeg(this.state.heading, bearing) : 0;
    return { distance: dist, bearing, relAngle, absAngle: Math.abs(relAngle) };
  }
}
