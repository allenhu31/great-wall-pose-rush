import type { FramingAdvice, NormalizedLandmark, PlayerBodyInput } from '../types';
import { SHRUG_COMP } from './poseDefinitions';

export const SKELETON_EDGES: Array<[number, number]> = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
];

const HIGHLIGHT_JOINTS = [0, 11, 12, 13, 14, 15, 16];
const ROOM_MARGINS = { up: 1.4, down: 1.15, side: 1.85 };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function visible(lm: NormalizedLandmark[] | null, idx: number, minVis = 0.4): boolean {
  const p = lm?.[idx];
  return !!p && (p.visibility ?? 1) >= minVis;
}

export function createEmptyBodyInput(): PlayerBodyInput {
  const pt = () => ({ x: 0, y: 0, seen: false });
  return {
    camera: false,
    lean: 0,
    duck: 0,
    holdLow: false,
    autoStrike: false,
    keyJump: false,
    keyCatch: false,
    joints: {
      head: pt(),
      shoulders: [pt(), pt()],
      elbows: [pt(), pt()],
      wrists: [pt(), pt()],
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

  /** Requires wrists crossed above head or held very high for 1.6s (longer so Reach for Stars doesn't pause!). */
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
    if (width < 0.05) return 'closer';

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
      return !!w && (w.visibility ?? 1) >= 0.45 && w.x > 0 && w.x < 1 && w.y > 0 && w.y < 1;
    }).length;
    if (wristsVisible < 2) return 'hands';
    return null;
  }
}

/**
 * Extracts shoulder-width normalized upper-body 7-joint coordinates for Pose Rush.
 * Stores baseline in normalized camera coordinates (homeNorm.x, homeNorm.y) so
 * stepping closer/farther or changing apparent shoulder width never causes fake
 * squats or jumps, and smoothly recovers standing height when upright.
 */
export class UpperBodyPoseExtractor {
  private width = 0;
  private homeNorm: { x: number; y: number } | null = null;
  private readyFrames = 0;
  private lastTimeMs = -Infinity;
  private heights: Array<[number, number]> = [];

  get calibrated(): boolean {
    return this.readyFrames >= 16 && this.homeNorm !== null && this.width > 0;
  }

  reset(): void {
    this.width = 0;
    this.homeNorm = null;
    this.readyFrames = 0;
    this.lastTimeMs = -Infinity;
    this.heights = [];
  }

  forceCalibrate(lm: NormalizedLandmark[] | null, aspect: number): boolean {
    if (!lm || !visible(lm, 11, 0.35) || !visible(lm, 12, 0.35)) return false;
    const sx = (lm[11].x + lm[12].x) / 2;
    const sy = (lm[11].y + lm[12].y) / 2;
    const w = Math.hypot((lm[11].x - lm[12].x) * aspect, lm[11].y - lm[12].y);
    if (w < 0.03) return false;
    this.width = w;
    this.homeNorm = { x: sx, y: sy };
    this.heights = [];
    this.readyFrames = 16;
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

    if (!this.homeNorm) {
      this.homeNorm = { x: sx, y: sy };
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
    }
    return this.readyFrames / 16;
  }

  update(
    lm: NormalizedLandmark[] | null,
    out: PlayerBodyInput,
    aspect: number,
    nowMs = performance.now(),
  ): boolean {
    const dt = (nowMs - this.lastTimeMs) / 1000;
    const step = clamp(dt, 1 / 90, 0.12);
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
    if (!this.width || dt > 0.18) {
      this.width = rawW;
      this.heights.length = 0;
    } else {
      const clampedW = clamp(rawW, 0.8 * this.width, 1.2 * this.width);
      this.width += (clampedW - this.width) * (1 - Math.exp(-step / 0.18));
    }

    const w = this.width;
    const homeNorm = (this.homeNorm ??= { x: sx, y: sy });

    // Shrug-compensated standing height baseline adaptation in normalized screen Y
    // (smaller sy = higher on screen).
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
      // Only adapt baseline when posture has been steady (not mid-jump or bouncing).
      if (spreadUnits < 0.24) {
        if (maxSy < homeNorm.y) {
          // Player is steadily standing taller -> lift baseline smoothly
          homeNorm.y += (maxSy - homeNorm.y) * Math.min(1, 2.5 * step);
        } else if (!out.holdLow && minSy > homeNorm.y) {
          // Standing wall active & player is steadily standing lower than baseline
          // (e.g. shifted posture, relaxed, or stepped back): ALWAYS recover downward
          // so the avatar can NEVER get permanently locked in a squat!
          const diffUnits = (minSy - homeNorm.y) / w;
          const rate = diffUnits > 0.3 ? 2.4 : 0.65;
          homeNorm.y += (minSy - homeNorm.y) * Math.min(1, rate * step);
        }
      }
    }

    const dx = ((homeNorm.x - sx) * aspect) / w;
    const dy = (sy - homeNorm.y) / w;
    out.lean += (dx - out.lean) * Math.min(1, step * 16);
    out.duck += (dy - out.duck) * Math.min(1, step * 16);

    // Gentle drift recentering when standing neutral
    const drift = 0.004 * step * 30;
    if (Math.abs(dx) < 0.22) homeNorm.x += (sx - homeNorm.x) * drift;
    if (!out.holdLow && Math.abs(dy) < 0.22) homeNorm.y += (sy - homeNorm.y) * drift;

    // Project all 7 upper-body joints into normalized Pose Rush frame!
    const homeNormX = homeNorm.x;
    const homeNormY = homeNorm.y;

    const mapJoint = (dst: { x: number; y: number; seen: boolean }, idx: number, minVis = 0.42) => {
      const ok = visible(lm, idx, minVis);
      dst.seen = ok;
      if (ok) {
        // Raw webcam is un-mirrored: user's physical LEFT (11/13/15) has lm.x > homeNormX -> negative X (avatar LEFT, index 0).
        // User's physical RIGHT (12/14/16) has lm.x < homeNormX -> positive X (avatar RIGHT, index 1).
        dst.x = ((homeNormX - lm[idx].x) * aspect) / w;
        dst.y = (homeNormY - lm[idx].y) / w;
      }
    };

    mapJoint(out.joints.head, 0, 0.4);
    // CRITICAL: index 0 = Avatar LEFT (-X) = MediaPipe 11/13/15 (person's physical LEFT)!
    //           index 1 = Avatar RIGHT (+X) = MediaPipe 12/14/16 (person's physical RIGHT)!
    mapJoint(out.joints.shoulders[0], 11, 0.45);
    mapJoint(out.joints.shoulders[1], 12, 0.45);
    mapJoint(out.joints.elbows[0], 13, 0.45);
    mapJoint(out.joints.elbows[1], 14, 0.45);
    mapJoint(out.joints.wrists[0], 15, 0.45);
    mapJoint(out.joints.wrists[1], 16, 0.45);

    // Anatomical sanity guard: if a noisy frame swaps shoulders (s[0].x > s[1].x), flip both arms back to screen left/right!
    if (
      out.joints.shoulders[0].seen &&
      out.joints.shoulders[1].seen &&
      out.joints.shoulders[0].x > out.joints.shoulders[1].x + 0.12
    ) {
      const swapPair = (pair: [{ x: number; y: number; seen: boolean }, { x: number; y: number; seen: boolean }]) => {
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
    }

    // Reject impossible teleported wrists/elbows (far beyond human reach > 2.6 shoulder widths)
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

    return true;
  }

  private clearJoints(out: PlayerBodyInput): void {
    const j = out.joints;
    for (const pt of [j.head, ...j.shoulders, ...j.elbows, ...j.wrists]) {
      pt.seen = false;
    }
  }
}

export function assignTwoPlayerPoses(
  poses: NormalizedLandmark[][],
): [NormalizedLandmark[] | null, NormalizedLandmark[] | null] {
  const valid = poses
    .map((lm) => {
      const ls = lm[11];
      const rs = lm[12];
      if (!ls || !rs) return null;
      const screenX = 1 - (ls.x + rs.x) / 2;
      return { lm, screenX };
    })
    .filter((v): v is { lm: NormalizedLandmark[]; screenX: number } => v !== null);

  if (valid.length === 0) return [null, null];
  if (valid.length === 1) {
    return valid[0].screenX < 0.5 ? [valid[0].lm, null] : [null, valid[0].lm];
  }
  valid.sort((a, b) => a.screenX - b.screenX);
  return [valid[0].lm, valid[valid.length - 1].lm];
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

function drawSkeleton(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  lm: NormalizedLandmark[],
  boneColor: string,
  dotColor: string,
): void {
  ctx.strokeStyle = boneColor;
  ctx.lineWidth = Math.max(3, w / 115);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const [a, b] of SKELETON_EDGES) {
    const pa = lm[a];
    const pb = lm[b];
    if (!pa || !pb || (pa.visibility ?? 1) < 0.45 || (pb.visibility ?? 1) < 0.45) continue;
    ctx.moveTo(pa.x * w, pa.y * h);
    ctx.lineTo(pb.x * w, pb.y * h);
  }
  ctx.stroke();

  const radius = Math.max(5, 0.02 * Math.min(w, h));
  ctx.lineWidth = 0.32 * radius;
  ctx.strokeStyle = '#1e1b4b';
  for (const idx of HIGHLIGHT_JOINTS) {
    const p = lm[idx];
    if (!p || (p.visibility ?? 1) < 0.35) continue;
    ctx.fillStyle = (p.visibility ?? 1) >= 0.45 ? dotColor : '#fbbf24';
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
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
): void {
  if (!video.videoWidth || !video.videoHeight) return;
  // Cap 2D skeleton overlay canvas to 320px wide (avoids redrawing 720p/1080p overlay every frame on Mac!)
  const targetW = Math.min(320, video.videoWidth);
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

  if (p1Lm) drawSkeleton(ctx, w, h, p1Lm, '#38bdf8', '#34d399');
  if (dualMode && p2Lm) drawSkeleton(ctx, w, h, p2Lm, '#f97316', '#fde047');
}
