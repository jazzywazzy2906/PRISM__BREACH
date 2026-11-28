export interface Point {
  x: number;
  y: number;
}

export interface MirrorSegment {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface BeamSegment {
  from: Point;
  to: Point;
  blocked: boolean;
}

export interface BeamTraceResult {
  segments: BeamSegment[];
  hitLdr: boolean;
  hitPoint: Point | null;
}

export interface PiezoPlateState {
  id: number;
  energy: number; // 0..1 normalized excitation
  voltage: number; // 0..12 V
}

export const PIEZO_DECAY_RATE = 2.4; // exponential decay constant (1/s)
export const PIEZO_BASE_VOLTAGE = 8.4; // volts per footstep
export const PIEZO_CAPACITANCE_UF = 42; // effective microfarads for mJ calc
export const LDR_BREACH_THRESHOLD_LUX = 450;

/**
 * Triggers a piezoelectric plate and returns updated plate voltage & harvested energy (mJ).
 * E = 0.5 * C * V^2 (microfarads * V^2 * 1e-3 = millijoules).
 */
export function triggerPiezoPlate(
  plate: PiezoPlateState,
  intensity = 1.0
): { updated: PiezoPlateState; energyHarvestedMj: number } {
  const clamped = Math.max(0.25, Math.min(1.35, intensity));
  const peakVoltage = Number((PIEZO_BASE_VOLTAGE * clamped).toFixed(2));
  const energyHarvestedMj = Number(
    (0.5 * PIEZO_CAPACITANCE_UF * peakVoltage * peakVoltage * 0.001).toFixed(3)
  );
  return {
    updated: {
      ...plate,
      energy: 1.0,
      voltage: peakVoltage,
    },
    energyHarvestedMj,
  };
}

/**
 * Advances exponential voltage decay across all 30 plates over dt seconds.
 */
export function stepPiezoPlates(
  plates: PiezoPlateState[],
  dtSeconds: number
): PiezoPlateState[] {
  const factor = Math.exp(-PIEZO_DECAY_RATE * Math.max(0, dtSeconds));
  return plates.map((p) => {
    const nextEnergy = p.energy * factor;
    if (nextEnergy < 0.015) {
      return { ...p, energy: 0, voltage: 0 };
    }
    return {
      ...p,
      energy: nextEnergy,
      voltage: Number((p.voltage * factor).toFixed(2)),
    };
  });
}

/**
 * Computes instantaneous LED chamber luminance (0..1) from active plate voltages.
 */
export function computeLedLuminance(plates: PiezoPlateState[]): number {
  const totalEnergy = plates.reduce((sum, p) => sum + p.energy, 0);
  // Saturates smoothly around 4 simultaneous plates for rich dynamic response
  return Math.min(1, Number((1 - Math.exp(-totalEnergy * 0.42)).toFixed(4)));
}

/**
 * Ray-segment intersection: ray P + t*D (t > eps), segment A + u*(B - A) (0 <= u <= 1).
 */
export function intersectRaySegment(
  origin: Point,
  dir: Point,
  a: Point,
  b: Point
): { t: number; point: Point } | null {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const denom = dir.x * vy - dir.y * vx;
  if (Math.abs(denom) < 1e-8) return null;

  const qpx = a.x - origin.x;
  const qpy = a.y - origin.y;
  const t = (qpx * vy - qpy * vx) / denom;
  const u = (qpx * dir.y - qpy * dir.x) / denom;

  if (t > 1e-3 && u >= -1e-4 && u <= 1 + 1e-4) {
    return {
      t,
      point: { x: origin.x + t * dir.x, y: origin.y + t * dir.y },
    };
  }
  return null;
}

/**
 * Ray-circle intersection for participant silhouette obstruction.
 */
export function intersectRayCircle(
  origin: Point,
  dir: Point,
  center: Point,
  radius: number
): { t: number; point: Point } | null {
  const ocx = origin.x - center.x;
  const ocy = origin.y - center.y;
  const a = dir.x * dir.x + dir.y * dir.y;
  const b = 2 * (ocx * dir.x + ocy * dir.y);
  const c = ocx * ocx + ocy * ocy - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;

  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);
  const t = t1 > 1e-3 ? t1 : t2 > 1e-3 ? t2 : -1;
  if (t < 0) return null;

  return {
    t,
    point: { x: origin.x + t * dir.x, y: origin.y + t * dir.y },
  };
}

/**
 * Traces a piecewise laser path through predefined anchor waypoints (emitter -> mirrors -> LDR),
 * terminating cleanly at the first obstruction circle intersection if intercepted.
 */
export function traceLaserWaypoints(
  waypoints: Point[],
  blocker: { center: Point; radius: number } | null
): BeamTraceResult {
  const segments: BeamSegment[] = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const start = waypoints[i];
    const end = waypoints[i + 1];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const dir = { x: dx / len, y: dy / len };

    if (blocker) {
      const hit = intersectRayCircle(start, dir, blocker.center, blocker.radius);
      if (hit && hit.t <= len) {
        segments.push({ from: start, to: hit.point, blocked: true });
        return { segments, hitLdr: false, hitPoint: hit.point };
      }
    }
    segments.push({ from: start, to: end, blocked: false });
  }
  return { segments, hitLdr: true, hitPoint: null };
}

/**
 * Computes LDR incident luminance (lux), Arduino A0 voltage (0-5V), ADC (0-1023), and breach status
 * from the number of unblocked beams reaching the LDR receiver.
 */
export function computeLdrTelemetry(unblockedBeams: number, totalBeams = 2): {
  lux: number;
  voltage: number;
  adc: number;
  breached: boolean;
} {
  const ratio = Math.max(0, Math.min(1, unblockedBeams / Math.max(1, totalBeams)));
  // Ambient room floor is 42 lux; full dual-laser alignment delivers 980 lux
  const lux = Math.round(42 + ratio * (980 - 42));
  const breached = unblockedBeams < totalBeams || lux < LDR_BREACH_THRESHOLD_LUX;
  // Voltage divider with LDR + 10k pull-down
  const voltage = Number((0.45 + ratio * 4.23).toFixed(2));
  const adc = Math.round((voltage / 5.0) * 1023);
  return { lux, voltage, adc, breached };
}
