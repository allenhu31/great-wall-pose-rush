import type { FramingAdvice, JointPoint, NormalizedLandmark, PlayerBodyInput, WorldArmHint } from '../types';
import { SHRUG_COMP } from './poseDefinitions';

/** Full 33-point anatomical skeleton edges (arms, palms, torso, hips, legs, feet). */
export const FULL_SKELETON_EDGES: Array<[number, number, 'torso' | 'arm' | 'hand' | 'leg' | 'foot']> = [
  // Torso & Pelvis
  [11, 12, 'torso'],
  [11, 23, 'torso'],
  [12, 24, 'torso'],
  [23, 24, 'torso'],
  // Left Arm & Hand Palm
  [11, 13, 'arm'],
  [13, 15, 'arm'],
  [15, 17, 'hand'],
  [15, 19, 'hand'],
  [17, 19, 'hand'],
  [15, 21, 'hand'],
  // Right Arm & Hand Palm
  [12, 14, 'arm'],
  [14, 16, 'arm'],
  [16, 18, 'hand'],
  [16, 20, 'hand'],
  [18, 20, 'hand'],
  [16, 22, 'hand'],
  // Left Leg & Foot
  [23, 25, 'leg'],
  [25, 27, 'leg'],
  [27, 29, 'foot'],
  [27, 31, 'foot'],
  [29, 31, 'foot'],
  // Right Leg & Foot
  [24, 26, 'leg'],
  [26, 28, 'leg'],
  [28, 30, 'foot'],
  [28, 32, 'foot'],
  [30, 32, 'foot'],
];

const MAJOR_JOINTS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const FINE_JOINTS = [7, 8, 17, 18, 19, 20, 21, 22, 29, 30, 31, 32];
const ROOM_MARGINS = { up: 1.4, down: 1.15, side: 1.85 };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function visible(lm: NormalizedLandmark[] | null | undefined, idx: number, minVis = 0.4): boolean {
  const p = lm?.[idx];
  return !!p && (p.visibility ?? 1) >= minVis;
}

function inFrame(lm: NormalizedLandmark[] | null | undefined, idx: number, minVis = 0.45): boolean {
  const p = lm?.[idx];
  return !!p && (p.visibility ?? 1) >= minVis && p.x >= -0.02 && p.x <= 1.02 && p.y >= -0.02 && p.y <= 0.99;
}

/**
 * Adaptive One-Euro Filter (Casiez et al., CHI 2012):
 * - Heavy smoothing when stationary (zero webcam micro-jitter)
 * - Drops cutoff resistance during fast arm swings/squats (near-zero lag!)
 */
export class OneEuroFilter {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;

  constructor(minCutoff = 2.0, beta = 0.65, dCutoff = 2.8) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  private alpha(dt: number, cutoff: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(1e-4, dt));
  }

  filter(x: number, dt: number): number {
    if (this.xPrev === null || dt > 0.25) {
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    const dx = (x - this.xPrev) / Math.max(1e-4, dt);
    const aD = this.alpha(dt, this.dCutoff);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const aX = this.alpha(dt, cutoff);
    const xHat = aX * x + (1 - aX) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

class Joint2DFilter {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;

  constructor(minCutoff = 1.8, beta = 0.09) {
    this.fx = new OneEuroFilter(minCutoff, beta);
    this.fy = new OneEuroFilter(minCutoff, beta);
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
  }

  apply(dst: JointPoint, rawX: number, rawY: number, dt: number): void {
    dst.x = this.fx.filter(rawX, dt);
    dst.y = this.fy.filter(rawY, dt);
    dst.seen = true;
  }
}

export function createEmptyBodyInput(): PlayerBodyInput {
  const pt = (): JointPoint => ({ x: 0, y: 0, seen: false });
  const wh = (): WorldArmHint => ({ ex: 0, ey: 0, wx: 0, wy: 0, valid: false });
  return {
    camera: false,
    lean: 0,
    duck: 0,
    hipDrop: null,
    holdLow: false,
    autoStrike: false,
    keyJump: false,
    keyCatch: false,
    hasLowerBody: false,
    visibleLandmarkCount: 0,
    worldArms: [wh(), wh()],
    joints: {
      head: pt(),
      shoulders: [pt(), pt()],
      elbows: [pt(), pt()],
      wrists: [pt(), pt()],
      hips: [pt(), pt()],
      knees: [pt(), pt()],
      ankles: [pt(), pt()],
    },
  };
}

export function areHandsHighForPause(lm: NormalizedLandmark[] | null): boolean {
  if (!lm || !visible(lm, 0, 0.5)) return false;
  const nose = lm[0];
  return [15, 16].every((i) => visible(lm, i, 0.5) && lm[i].y < nose.y - 0.08);
}

export class PauseHoldDetector {
  private held = 0;
  private lastMs = 0;
  private ready = false;

  reset(): void {
    this.held = 0;
    this.lastMs = 0;
    this.ready = false;
  }

  /** Requires wrists crossed above head or held very high for 1.4s. */
  update(lm: NormalizedLandmark[] | null, nowMs: number, enabled: boolean): number {
    const dt = this.lastMs ? clamp((nowMs - this.lastMs) / 1000, 0, 0.2) : 0;
    this.lastMs = nowMs;
    if (!enabled) {
      this.held = 0;
      return 0;
    }
    const crossedHigh =
      !!lm &&
      visible(lm, 0, 0.5) &&
      visible(lm, 15, 0.5) &&
      visible(lm, 16, 0.5) &&
      lm[15].y < lm[0].y - 0.1 &&
      lm[16].y < lm[0].y - 0.1 &&
      Math.abs(lm[15].x - lm[16].x) < 0.08;

    if (crossedHigh) {
      if (this.ready) this.held += dt;
    } else {
      if (lm?.[0]) this.ready = true;
      this.held = Math.max(0, this.held - 3 * dt);
    }
    return Math.min(1, this.held / 1.4);
  }
}

export class PoseFramingAdvisor {
  advice: FramingAdvice = 'head';
  private next: FramingAdvice = 'head';
  private since = 0;
  private zone: 'full' | 'left' | 'right';

  constructor(zone: 'full' | 'left' | 'right' = 'full') {
    this.zone = zone;
  }

  setZone(zone: 'full' | 'left' | 'right'): void {
    this.zone = zone;
  }

  reset(): void {
    this.advice = 'head';
    this.next = 'head';
    this.since = 0;
  }

  update(lm: NormalizedLandmark[] | null, aspect: number, nowMs: number): FramingAdvice {
    const raw = this.evaluate(lm, aspect);
    if (raw !== this.next) {
      this.next = raw;
      this.since = nowMs;
    }
    if (raw === null || nowMs - this.since >= 320) {
      this.advice = raw;
    }
    return this.advice;
  }

  private evaluate(lm: NormalizedLandmark[] | null, aspect: number): FramingAdvice {
    if (!lm || !visible(lm, 11, 0.5) || !visible(lm, 12, 0.5)) return 'head';
    const ls = lm[11];
    const rs = lm[12];
    const shoulderY = (ls.y + rs.y) / 2;
    const width = Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y);
    if (!Number.isFinite(width)) return 'head';
    if (width < 0.045) return 'closer';

    const rawMidX = (ls.x + rs.x) / 2;
    const zoneMinX = this.zone === 'left' ? 0.5 : 0;
    const zoneMaxX = this.zone === 'right' ? 0.5 : 1;
    const zoneWidth = (zoneMaxX - zoneMinX) * aspect;
    const localX = (rawMidX - zoneMinX) * aspect;
    const sideMargin = this.zone === 'full' ? ROOM_MARGINS.side : 0.95;

    const upRoom = shoulderY - ROOM_MARGINS.up * width;
    const downRoom = 1 - shoulderY - ROOM_MARGINS.down * width;
    const leftRoom = localX - sideMargin * width;
    const rightRoom = zoneWidth - localX - sideMargin * width;

    if (upRoom + downRoom < 0 || leftRoom + rightRoom < 0) return 'back';
    if (upRoom < 0) return 'up';
    if (downRoom < 0) return 'down';
    if (leftRoom < 0) return 'right';
    if (rightRoom < 0) return 'left';

    const wristsVisible = [15, 16].filter((i) => {
      const w = lm[i];
      return !!w && (w.visibility ?? 1) >= 0.42 && w.x > 0 && w.x < 1 && w.y > 0 && w.y < 1;
    }).length;
    if (wristsVisible < 2) return 'hands';
    return null;
  }
}

/**
 * Full 33-Landmark Hybrid Pose Extractor with One-Euro Adaptive Filtering:
 * - Tracks head, shoulders, elbows, palm-fused wrists, hips, knees, and ankles
 * - Stores baseline in normalized camera coordinates (decoupled from shoulder-width scaling)
 * - Auto-recovers standing baseline when upright (never locks crouched!)
 * - Extracts 3D metric worldLandmarks arm vectors to resist perspective foreshortening
 */
export class UpperBodyPoseExtractor {
  private width = 0;
  private homeNorm: { x: number; y: number } | null = null;
  private homeHipNormY: number | null = null;
  private readyFrames = 0;
  private lastTimeMs = -Infinity;
  private heights: Array<[number, number]> = [];

  private filters = {
    head: new Joint2DFilter(2.2, 0.55),
    s0: new Joint2DFilter(2.4, 0.6),
    s1: new Joint2DFilter(2.4, 0.6),
    e0: new Joint2DFilter(2.8, 0.8),
    e1: new Joint2DFilter(2.8, 0.8),
    w0: new Joint2DFilter(3.0, 0.95),
    w1: new Joint2DFilter(3.0, 0.95),
    h0: new Joint2DFilter(2.0, 0.5),
    h1: new Joint2DFilter(2.0, 0.5),
    k0: new Joint2DFilter(2.4, 0.7),
    k1: new Joint2DFilter(2.4, 0.7),
    a0: new Joint2DFilter(2.4, 0.75),
    a1: new Joint2DFilter(2.4, 0.75),
  };

  get calibrated(): boolean {
    return this.readyFrames >= 16 && this.homeNorm !== null && this.width > 0;
  }

  reset(): void {
    this.width = 0;
    this.homeNorm = null;
    this.homeHipNormY = null;
    this.readyFrames = 0;
    this.lastTimeMs = -Infinity;
    this.heights = [];
    for (const f of Object.values(this.filters)) f.reset();
  }

  forceCalibrate(lm: NormalizedLandmark[] | null, aspect: number): boolean {
    if (!lm || !visible(lm, 11, 0.35) || !visible(lm, 12, 0.35)) return false;
    const sx = (lm[11].x + lm[12].x) / 2;
    const sy = (lm[11].y + lm[12].y) / 2;
    const w = Math.hypot((lm[11].x - lm[12].x) * aspect, lm[11].y - lm[12].y);
    if (w < 0.03) return false;
    this.width = w;
    this.homeNorm = { x: sx, y: sy };
    this.homeHipNormY =
      inFrame(lm, 23, 0.45) && inFrame(lm, 24, 0.45) ? (lm[23].y + lm[24].y) / 2 : null;
    this.heights = [];
    this.readyFrames = 16;
    for (const f of Object.values(this.filters)) f.reset();
    return true;
  }

  calibrate(lm: NormalizedLandmark[] | null, aspect: number, framingOk: boolean): number {
    const ok = framingOk && !!lm && visible(lm, 11, 0.5) && visible(lm, 12, 0.5);
    if (!ok) {
      this.readyFrames = Math.max(0, this.readyFrames - 2);
      return this.readyFrames / 16;
    }

    const sx = (lm![11].x + lm![12].x) / 2;
    const sy = (lm![11].y + lm![12].y) / 2;
    const w = Math.hypot((lm![11].x - lm![12].x) * aspect, lm![11].y - lm![12].y);
    if (w < 0.035) return this.readyFrames / 16;

    this.width = this.width ? this.width + (w - this.width) * 0.25 : w;
    const hipVisible = inFrame(lm, 23, 0.45) && inFrame(lm, 24, 0.45);
    const hipY = hipVisible ? (lm![23].y + lm![24].y) / 2 : null;

    if (!this.homeNorm) {
      this.homeNorm = { x: sx, y: sy };
      this.homeHipNormY = hipY;
      this.readyFrames = 1;
    } else {
      const dxUnits = Math.abs((this.homeNorm.x - sx) * aspect) / this.width;
      const dyUnits = Math.abs(this.homeNorm.y - sy) / this.width;
      if (dxUnits > 0.28 || dyUnits > 0.26) {
        this.readyFrames = 1;
      } else {
        this.readyFrames = Math.min(16, this.readyFrames + 1);
      }
      this.homeNorm.x += (sx - this.homeNorm.x) * 0.3;
      this.homeNorm.y += (sy - this.homeNorm.y) * 0.3;
      if (hipY !== null) {
        this.homeHipNormY =
          this.homeHipNormY !== null ? this.homeHipNormY + (hipY - this.homeHipNormY) * 0.3 : hipY;
      }
    }
    return this.readyFrames / 16;
  }

  update(
    lm: NormalizedLandmark[] | null,
    out: PlayerBodyInput,
    aspect: number,
    nowMs = performance.now(),
    worldLm: NormalizedLandmark[] | null = null,
  ): boolean {
    const dt = (nowMs - this.lastTimeMs) / 1000;
    const step = clamp(dt, 1 / 120, 0.12);
    out.camera = true;

    if (!lm || !visible(lm, 11, 0.4) || !visible(lm, 12, 0.4)) {
      this.clearJoints(out);
      return false;
    }

    const sx = (lm[11].x + lm[12].x) / 2;
    const sy = (lm[11].y + lm[12].y) / 2;
    const rawW = Math.hypot((lm[11].x - lm[12].x) * aspect, lm[11].y - lm[12].y);
    if (rawW < 0.035 || !Number.isFinite(rawW)) {
      this.clearJoints(out);
      return false;
    }

    this.lastTimeMs = nowMs;
    if (!this.width || dt > 0.2) {
      this.width = rawW;
      this.heights.length = 0;
    } else {
      const clampedW = clamp(rawW, 0.8 * this.width, 1.2 * this.width);
      this.width += (clampedW - this.width) * (1 - Math.exp(-step / 0.16));
    }

    const w = this.width;
    const homeNorm = (this.homeNorm ??= { x: sx, y: sy });

    // Count total visible landmarks out of 33 for live telemetry
    let visCount = 0;
    for (let i = 0; i < lm.length; i++) {
      if ((lm[i].visibility ?? 1) >= 0.45 && lm[i].x >= 0 && lm[i].x <= 1 && lm[i].y >= 0 && lm[i].y <= 1) {
        visCount++;
      }
    }
    out.visibleLandmarkCount = visCount;

    // Shrug-compensated standing height baseline adaptation in normalized screen Y
    const nowSec = nowMs / 1000;
    let shrugUnits = 0;
    for (const [shIdx, wrIdx] of [
      [11, 15],
      [12, 16],
    ] as const) {
      if (visible(lm, wrIdx, 0.4)) {
        shrugUnits += (SHRUG_COMP / 2) * clamp((lm[shIdx].y - lm[wrIdx].y) / w / 1.2, 0, 1);
      }
    }
    const compSy = sy + shrugUnits * w;
    this.heights.push([nowSec, compSy]);
    while (this.heights.length > 1 && nowSec - this.heights[1][0] >= 0.7) {
      this.heights.shift();
    }
    if (nowSec - this.heights[0][0] >= 0.65) {
      let minSy = Infinity;
      let maxSy = -Infinity;
      for (const [, y] of this.heights) {
        if (y < minSy) minSy = y;
        if (y > maxSy) maxSy = y;
      }
      const spreadUnits = (maxSy - minSy) / w;
      if (spreadUnits < 0.24) {
        if (maxSy < homeNorm.y) {
          homeNorm.y += (maxSy - homeNorm.y) * Math.min(1, 2.5 * step);
        } else if (!out.holdLow && minSy > homeNorm.y) {
          const diffUnits = (minSy - homeNorm.y) / w;
          const rate = diffUnits > 0.3 ? 2.4 : 0.65;
          homeNorm.y += (minSy - homeNorm.y) * Math.min(1, rate * step);
        }
      }
    }

    const dx = ((homeNorm.x - sx) * aspect) / w;
    const dy = (sy - homeNorm.y) / w;
    out.lean += (dx - out.lean) * Math.min(1, step * 20);
    out.duck += (dy - out.duck) * Math.min(1, step * 20);

    // Real hip height baseline & squat detection (when hips 23/24 are in camera frame)
    if (inFrame(lm, 23, 0.45) && inFrame(lm, 24, 0.45)) {
      const hipY = (lm[23].y + lm[24].y) / 2;
      if (this.homeHipNormY === null) {
        this.homeHipNormY = hipY;
      } else if (!out.holdLow && Math.abs(dy) < 0.22) {
        this.homeHipNormY += (hipY - this.homeHipNormY) * Math.min(1, 1.5 * step);
      }
      out.hipDrop = (hipY - this.homeHipNormY) / w;
    } else {
      out.hipDrop = null;
    }

    // Gentle drift recentering when standing neutral
    const drift = 0.004 * step * 30;
    if (Math.abs(dx) < 0.22) homeNorm.x += (sx - homeNorm.x) * drift;
    if (!out.holdLow && Math.abs(dy) < 0.22) homeNorm.y += (sy - homeNorm.y) * drift;

    const homeNormX = homeNorm.x;
    const homeNormY = homeNorm.y;

    const mapJointFiltered = (
      dst: JointPoint,
      filter: Joint2DFilter,
      idx: number,
      minVis = 0.42,
      requireInFrame = false,
    ) => {
      const ok = requireInFrame ? inFrame(lm, idx, minVis) : visible(lm, idx, minVis);
      if (ok) {
        const rx = ((homeNormX - lm[idx].x) * aspect) / w;
        const ry = (homeNormY - lm[idx].y) / w;
        filter.apply(dst, rx, ry, step);
      } else {
        dst.seen = false;
      }
    };

    // Palm-fused wrist tracking: blends wrist (15/16) with pinky/index/thumb (17-22)
    // so hands remain rock-solid even when wrists briefly blur or blend into dark sleeves!
    const mapPalmFusedWrist = (
      dst: JointPoint,
      filter: Joint2DFilter,
      wrIdx: number,
      palmIndices: [number, number, number],
    ) => {
      const wrOk = visible(lm, wrIdx, 0.36);
      let sumX = 0;
      let sumY = 0;
      let sumW = 0;
      if (wrOk) {
        const wVis = lm[wrIdx].visibility ?? 0.8;
        const wt = 1.6 * wVis;
        sumX += lm[wrIdx].x * wt;
        sumY += lm[wrIdx].y * wt;
        sumW += wt;
      }
      for (const pIdx of palmIndices) {
        if (visible(lm, pIdx, 0.42)) {
          const wt = 0.28 * (lm[pIdx].visibility ?? 0.6);
          sumX += lm[pIdx].x * wt;
          sumY += lm[pIdx].y * wt;
          sumW += wt;
        }
      }
      if (sumW > 0.25) {
        const fx = sumX / sumW;
        const fy = sumY / sumW;
        const rx = ((homeNormX - fx) * aspect) / w;
        const ry = (homeNormY - fy) / w;
        filter.apply(dst, rx, ry, step);
      } else {
        dst.seen = false;
      }
    };

    mapJointFiltered(out.joints.head, this.filters.head, 0, 0.4);
    mapJointFiltered(out.joints.shoulders[0], this.filters.s0, 11, 0.45);
    mapJointFiltered(out.joints.shoulders[1], this.filters.s1, 12, 0.45);
    mapJointFiltered(out.joints.elbows[0], this.filters.e0, 13, 0.4);
    mapJointFiltered(out.joints.elbows[1], this.filters.e1, 14, 0.4);
    mapPalmFusedWrist(out.joints.wrists[0], this.filters.w0, 15, [17, 19, 21]);
    mapPalmFusedWrist(out.joints.wrists[1], this.filters.w1, 16, [18, 20, 22]);

    // Lower body: Hips (23/24), Knees (25/26), Ankles (27/28) — tracked whenever in camera view!
    mapJointFiltered(out.joints.hips[0], this.filters.h0, 23, 0.45, true);
    mapJointFiltered(out.joints.hips[1], this.filters.h1, 24, 0.45, true);
    mapJointFiltered(out.joints.knees[0], this.filters.k0, 25, 0.45, true);
    mapJointFiltered(out.joints.knees[1], this.filters.k1, 26, 0.45, true);
    mapJointFiltered(out.joints.ankles[0], this.filters.a0, 27, 0.45, true);
    mapJointFiltered(out.joints.ankles[1], this.filters.a1, 28, 0.45, true);

    out.hasLowerBody =
      out.joints.hips[0].seen &&
      out.joints.hips[1].seen &&
      (out.joints.knees[0].seen || out.joints.knees[1].seen);

    // Anatomical sanity guard: if a noisy frame swaps shoulders, flip left/right pairs back
    let swapped = false;
    if (
      out.joints.shoulders[0].seen &&
      out.joints.shoulders[1].seen &&
      out.joints.shoulders[0].x > out.joints.shoulders[1].x + 0.12
    ) {
      swapped = true;
      const swapPair = (pair: [JointPoint, JointPoint]) => {
        const tx = pair[0].x;
        const ty = pair[0].y;
        const ts = pair[0].seen;
        pair[0].x = pair[1].x;
        pair[0].y = pair[1].y;
        pair[0].seen = pair[1].seen;
        pair[1].x = tx;
        pair[1].y = ty;
        pair[1].seen = ts;
      };
      swapPair(out.joints.shoulders);
      swapPair(out.joints.elbows);
      swapPair(out.joints.wrists);
      swapPair(out.joints.hips);
      swapPair(out.joints.knees);
      swapPair(out.joints.ankles);
    }

    // Reject impossible teleported wrists/elbows (> human reach)
    for (const side of [0, 1] as const) {
      const sh = out.joints.shoulders[side];
      const el = out.joints.elbows[side];
      const wr = out.joints.wrists[side];
      if (sh.seen && el.seen && Math.hypot(el.x - sh.x, el.y - sh.y) > 2.4) {
        el.seen = false;
      }
      if (sh.seen && wr.seen && Math.hypot(wr.x - sh.x, wr.y - sh.y) > 3.1) {
        wr.seen = false;
      }
    }

    // Extract 3D metric worldLandmarks arm vectors (resists 2D foreshortening when arms tilt forward/back!)
    this.extractWorldArms(worldLm, out, swapped);

    return true;
  }

  private extractWorldArms(
    worldLm: NormalizedLandmark[] | null,
    out: PlayerBodyInput,
    swapped: boolean,
  ): void {
    out.worldArms[0].valid = false;
    out.worldArms[1].valid = false;
    if (!worldLm || worldLm.length < 17) return;
    const ls = worldLm[11];
    const rs = worldLm[12];
    if (!ls || !rs) return;
    const w3d = Math.hypot(ls.x - rs.x, ls.y - rs.y, ls.z - rs.z);
    if (w3d < 0.12 || !Number.isFinite(w3d)) return;

    // Orient X so physical left (11) -> negative X, physical right (12) -> positive X
    const xSign = ls.x > rs.x ? -1 : 1;
    const pairs: Array<[0 | 1, number, number, number]> = swapped
      ? [
          [0, 12, 14, 16],
          [1, 11, 13, 15],
        ]
      : [
          [0, 11, 13, 15],
          [1, 12, 14, 16],
        ];

    for (const [side, shIdx, elIdx, wrIdx] of pairs) {
      const sh = worldLm[shIdx];
      const el = worldLm[elIdx];
      const wr = worldLm[wrIdx];
      if (!sh || !el || !wr) continue;
      if ((el.visibility ?? 1) < 0.4 || (wr.visibility ?? 1) < 0.4) continue;
      const sideSign = side ? 1 : -1;
      // Local side-mirrored coordinates (matching armPoseError's localX / localY frame!)
      out.worldArms[side].ex = (((el.x - sh.x) * xSign) / w3d) * sideSign;
      out.worldArms[side].ey = -(el.y - sh.y) / w3d;
      out.worldArms[side].wx = (((wr.x - sh.x) * xSign) / w3d) * sideSign;
      out.worldArms[side].wy = -(wr.y - sh.y) / w3d;
      out.worldArms[side].valid = true;
    }
  }

  private clearJoints(out: PlayerBodyInput): void {
    out.hasLowerBody = false;
    out.visibleLandmarkCount = 0;
    out.hipDrop = null;
    out.worldArms[0].valid = false;
    out.worldArms[1].valid = false;
    const j = out.joints;
    for (const pt of [
      j.head,
      ...j.shoulders,
      ...j.elbows,
      ...j.wrists,
      ...j.hips,
      ...j.knees,
      ...j.ankles,
    ]) {
      pt.seen = false;
    }
  }
}

export function assignTwoPlayerPoses(
  poses: NormalizedLandmark[][],
  worldPoses: NormalizedLandmark[][] = [],
): {
  screen: [NormalizedLandmark[] | null, NormalizedLandmark[] | null];
  world: [NormalizedLandmark[] | null, NormalizedLandmark[] | null];
} {
  const valid: Array<{ lm: NormalizedLandmark[]; worldLm: NormalizedLandmark[] | null; screenX: number }> = [];
  for (let idx = 0; idx < poses.length; idx++) {
    const lm = poses[idx];
    const ls = lm[11];
    const rs = lm[12];
    if (!ls || !rs) continue;
    const screenX = 1 - (ls.x + rs.x) / 2;
    valid.push({ lm, worldLm: worldPoses[idx] ?? null, screenX });
  }

  if (valid.length === 0) return { screen: [null, null], world: [null, null] };
  if (valid.length === 1) {
    return valid[0].screenX < 0.5
      ? { screen: [valid[0].lm, null], world: [valid[0].worldLm, null] }
      : { screen: [null, valid[0].lm], world: [null, valid[0].worldLm] };
  }
  valid.sort((a, b) => a.screenX - b.screenX);
  return {
    screen: [valid[0].lm, valid[valid.length - 1].lm],
    world: [valid[0].worldLm, valid[valid.length - 1].worldLm],
  };
}

function drawSilhouette(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  topY: number,
  scale: number,
  good: boolean,
  color: string,
): void {
  ctx.save();
  ctx.translate(centerX, topY);
  ctx.scale(scale, scale);

  const path = new Path2D();
  path.ellipse(0, -0.68, 0.33, 0.42, 0, 0, Math.PI * 2);
  path.moveTo(-0.52, 1.45);
  path.bezierCurveTo(-0.5, 0.9, -0.68, 0.55, -0.75, 0.2);
  path.bezierCurveTo(-0.78, -0.1, -0.5, -0.14, -0.2, -0.2);
  path.lineTo(0.2, -0.2);
  path.bezierCurveTo(0.5, -0.14, 0.78, -0.1, 0.75, 0.2);
  path.bezierCurveTo(0.68, 0.55, 0.5, 0.9, 0.52, 1.45);

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (!good) ctx.setLineDash([0.12, 0.13]);
  ctx.strokeStyle = 'rgba(20, 12, 8, 0.6)';
  ctx.lineWidth = 0.13;
  ctx.stroke(path);
  ctx.strokeStyle = good ? color : '#ffffff';
  ctx.lineWidth = 0.065;
  ctx.stroke(path);
  ctx.restore();
}

/**
 * Renders the full 33-point anatomical skeleton (head, spine, arms, palm triangles,
 * pelvis, thighs, shins, and feet) with confidence-weighted soft glow.
 */
function drawFullSkeleton(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  lm: NormalizedLandmark[],
  boneColor: string,
  accentColor: string,
  dotColor: string,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const baseW = Math.max(2.2, w / 120);

  // Subtle spine & neck line (head -> shoulder midpoint -> hip midpoint)
  const ls = lm[11];
  const rs = lm[12];
  const nose = lm[0];
  if (ls && rs && (ls.visibility ?? 1) >= 0.4 && (rs.visibility ?? 1) >= 0.4) {
    const shMidX = ((ls.x + rs.x) / 2) * w;
    const shMidY = ((ls.y + rs.y) / 2) * h;
    ctx.strokeStyle = boneColor;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = baseW * 0.85;
    ctx.beginPath();
    if (nose && (nose.visibility ?? 1) >= 0.4) {
      ctx.moveTo(nose.x * w, nose.y * h);
      ctx.lineTo(shMidX, shMidY);
    }
    const lh = lm[23];
    const rh = lm[24];
    if (lh && rh && (lh.visibility ?? 1) >= 0.4 && (rh.visibility ?? 1) >= 0.4) {
      const hipMidX = ((lh.x + rh.x) / 2) * w;
      const hipMidY = ((lh.y + rh.y) / 2) * h;
      ctx.moveTo(shMidX, shMidY);
      ctx.lineTo(hipMidX, hipMidY);
    }
    ctx.stroke();

    // Subtle head ring around face (nose + ears)
    if (nose && (nose.visibility ?? 1) >= 0.45) {
      const earL = lm[7];
      const earR = lm[8];
      const headR =
        earL && earR && (earL.visibility ?? 1) >= 0.35 && (earR.visibility ?? 1) >= 0.35
          ? Math.max(8, Math.hypot((earL.x - earR.x) * w, (earL.y - earR.y) * h) * 0.62)
          : Math.max(9, Math.hypot((ls.x - rs.x) * w, (ls.y - rs.y) * h) * 0.32);
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = baseW * 0.7;
      ctx.beginPath();
      ctx.arc(nose.x * w, nose.y * h, headR, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // Draw all visible anatomical limb & hand/foot connections
  for (const [a, b, group] of FULL_SKELETON_EDGES) {
    const pa = lm[a];
    const pb = lm[b];
    if (!pa || !pb) continue;
    const vis = Math.min(pa.visibility ?? 1, pb.visibility ?? 1);
    const minV = group === 'hand' || group === 'foot' ? 0.35 : 0.4;
    if (vis < minV) continue;

    ctx.globalAlpha = clamp((vis - 0.25) / 0.65, 0.35, 0.95);
    ctx.strokeStyle = group === 'hand' || group === 'foot' ? accentColor : boneColor;
    ctx.lineWidth =
      group === 'hand' || group === 'foot' ? baseW * 0.65 : group === 'leg' ? baseW * 1.05 : baseW;
    ctx.beginPath();
    ctx.moveTo(pa.x * w, pa.y * h);
    ctx.lineTo(pb.x * w, pb.y * h);
    ctx.stroke();
  }

  // Fine joints (hands, fingers, ears, feet)
  const fineR = Math.max(2.4, 0.011 * Math.min(w, h));
  ctx.fillStyle = accentColor;
  for (const idx of FINE_JOINTS) {
    const p = lm[idx];
    if (!p || (p.visibility ?? 1) < 0.38) continue;
    if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) continue;
    ctx.globalAlpha = 0.82;
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, fineR, 0, Math.PI * 2);
    ctx.fill();
  }

  // Major joints (head, shoulders, elbows, wrists, hips, knees, ankles)
  const radius = Math.max(4, 0.017 * Math.min(w, h));
  ctx.lineWidth = 0.3 * radius;
  ctx.strokeStyle = '#0f172a';
  for (const idx of MAJOR_JOINTS) {
    const p = lm[idx];
    if (!p || (p.visibility ?? 1) < 0.38) continue;
    if (p.x < -0.02 || p.x > 1.02 || p.y < -0.02 || p.y > 1.02) continue;
    ctx.globalAlpha = 0.98;
    ctx.fillStyle = (p.visibility ?? 1) >= 0.5 ? dotColor : '#fbbf24';
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** Draws an ignored bystander ("Li Si") as a muted dashed gray ghost skeleton + "已忽略" tag. */
function drawIgnoredBystander(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  lm: NormalizedLandmark[],
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.setLineDash([5, 5]);
  ctx.strokeStyle = 'rgba(203, 213, 225, 0.52)';
  ctx.lineWidth = Math.max(1.8, w / 155);
  ctx.beginPath();
  for (const [a, b, group] of FULL_SKELETON_EDGES) {
    if (group === 'hand' || group === 'foot') continue;
    const pa = lm[a];
    const pb = lm[b];
    if (!pa || !pb || (pa.visibility ?? 1) < 0.4 || (pb.visibility ?? 1) < 0.4) continue;
    ctx.moveTo(pa.x * w, pa.y * h);
    ctx.lineTo(pb.x * w, pb.y * h);
  }
  ctx.stroke();

  // Draw un-mirrored "已忽略" pill above bystander's head (canvas is CSS scale-x-[-1])
  const head = lm[0] ?? lm[11];
  if (head && (head.visibility ?? 1) >= 0.35) {
    const hx = clamp(head.x * w, 34, w - 34);
    const hy = clamp(head.y * h - 18, 16, h - 16);
    ctx.setLineDash([]);
    ctx.translate(hx, hy);
    ctx.scale(-1, 1);
    ctx.font = 'bold 11px sans-serif';
    const label = '已忽略';
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
    ctx.strokeStyle = 'rgba(248, 113, 113, 0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-tw / 2 - 6, -9, tw + 12, 17, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fca5a5';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 0, 0);
  }
  ctx.restore();
}

export function drawPoseOverlay(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  p1Lm: NormalizedLandmark[] | null,
  showSilhouette: boolean,
  p1Good: boolean,
  dualMode = false,
  p2Lm: NormalizedLandmark[] | null = null,
  p2Good = false,
  ignoredPoses: NormalizedLandmark[][] = [],
): void {
  if (!video.videoWidth || !video.videoHeight) return;
  const targetW = Math.min(360, video.videoWidth);
  const targetH = Math.max(120, Math.round((video.videoHeight / video.videoWidth) * targetW));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (dualMode) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 215, 110, 0.65)';
    ctx.lineWidth = Math.max(2, w / 220);
    ctx.setLineDash([8, 8]);
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.stroke();
    ctx.restore();
  }

  if (showSilhouette) {
    if (!dualMode) {
      const scale =
        0.58 * Math.min(h / (ROOM_MARGINS.up + ROOM_MARGINS.down), w / (2 * ROOM_MARGINS.side));
      const topY =
        ROOM_MARGINS.up * scale + (h - (ROOM_MARGINS.up + ROOM_MARGINS.down) * scale) * 0.4;
      drawSilhouette(ctx, w / 2, topY, scale, p1Good, '#34d399');
    } else {
      const scale = 0.48 * Math.min(h / (ROOM_MARGINS.up + ROOM_MARGINS.down), w / 2 / 2.0);
      const topY =
        ROOM_MARGINS.up * scale + (h - (ROOM_MARGINS.up + ROOM_MARGINS.down) * scale) * 0.4;
      drawSilhouette(ctx, w * 0.75, topY, scale, p1Good, '#34d399');
      drawSilhouette(ctx, w * 0.25, topY, scale, p2Good, '#fbbf24');
    }
  }

  for (const ghost of ignoredPoses) {
    drawIgnoredBystander(ctx, w, h, ghost);
  }
  if (p1Lm) drawFullSkeleton(ctx, w, h, p1Lm, '#38bdf8', '#a7f3d0', '#34d399');
  if (dualMode && p2Lm) drawFullSkeleton(ctx, w, h, p2Lm, '#f97316', '#fef08a', '#fde047');
}
