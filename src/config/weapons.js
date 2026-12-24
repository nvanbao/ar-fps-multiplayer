/**
 * Shared weapon catalog for AR Strike.
 * Stats are tuned for mobile AR FPS combat and match Firebase rules (`damage <= 100`).
 */
export const WEAPON_ORDER = ['carbine', 'shotgun', 'sniper'];

export const WEAPONS = {
  carbine: {
    id: 'carbine',
    name: 'Pulse Carbine',
    shortName: 'PULSE',
    role: 'Cân bằng · Tự động nhanh',
    maxAmmo: 21,
    fireCooldownMs: 160,
    reloadMs: 1400,
    bodyDamage: [25, 35],
    headDamage: [60, 80],
    zoomScale: 1.38,
    hitTolerance: 0.008,
    accent: '#00f0ff',
    hasScope: false
  },
  shotgun: {
    id: 'shotgun',
    name: 'Nova Shotgun',
    shortName: 'NOVA',
    role: 'Tầm gần · Sát thương lớn',
    maxAmmo: 6,
    fireCooldownMs: 680,
    reloadMs: 1800,
    bodyDamage: [55, 72],
    headDamage: [88, 100],
    zoomScale: 1.18,
    hitTolerance: 0.018,
    accent: '#f97316',
    hasScope: false
  },
  sniper: {
    id: 'sniper',
    name: 'Rail Sniper',
    shortName: 'RAIL',
    role: 'Tầm xa · Zoom 2.15× + Scope',
    maxAmmo: 5,
    fireCooldownMs: 920,
    reloadMs: 2000,
    bodyDamage: [50, 65],
    headDamage: [95, 100],
    zoomScale: 2.15,
    hitTolerance: 0.005,
    accent: '#a855f7',
    hasScope: true
  }
};

export function getWeapon(id) {
  return WEAPONS[id] || WEAPONS.carbine;
}
