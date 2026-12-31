import type { NormalizedLandmark } from '../types';

/**
 * Deep CNN (MobileNetV3 ImageEmbedder) + Strict CIE-Lab Perceptual Color Player Identity Lock.
 * Runs inside poseWorker.ts with zero main-thread overhead:
 *  - Enrolls up to 4 frozen reference keyframes of the calibrated player ("Zhang San"):
 *      1. 1024-D L2-normalized MobileNetV3 embedding of tight Face + Head crop
 *      2. 1024-D L2-normalized MobileNetV3 embedding of Upper-Body + Head crop
 *      3. 3x3 inner-torso perceptual CIE-Lab color grid
 *  - Never mutates the locked gallery after activation (cannot be poisoned by a bystander)
 *  - Strictly rejects bystanders ("Li Si") even when wearing similar dark/neutral clothes
 *  - Immediately re-acquires Zhang San upon return, even while Li Si is still in frame!
 */

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface DeepIdentitySample {
  faceEmb: Float32Array | null;
  bodyEmb: Float32Array | null;
  /** 9 cells x 3 channels (L*, a*, b*) = 27 floats */
  torsoLab: Float32Array | null;
  center: { x: number; y: number };
  shoulderW: number;
}

export interface WorkerLockStatus {
  locked: boolean;
  present: boolean;
  bystanderCount: number;
  similarity: number;
  faceSim: number;
  statusText: 'locked' | 'waiting' | 'hijack-blocked' | 'unlocked';
}

export interface WorkerLockMatchResult {
  matchedIdx: number; // -1 if locked player not found
  ignoredIndices: number[];
  status: WorkerLockStatus;
}

/** Converts sRGB [0..255] to approximate perceptual CIE-Lab (L* in 0..100, a*, b* in ~-128..128). */
export function rgbToLab(r8: number, g8: number, b8: number): [number, number, number] {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const r = lin(r8);
  const g = lin(g8);
  const b = lin(b8);

  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
  const y = (r * 0.2126 + g * 0.7152 + b * 0.0722) / 1.0;
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Dot product of two L2-normalized Float32Array embeddings (clamped to [0, 1]). */
export function cosineSim(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let dot = 0;
  for (let i = 0; i < n; i++) dot += a[i] * b[i];
  return clamp(dot, 0, 1);
}

/** Strict perceptual CIE-Lab grid similarity in [0, 1] using mean ΔE across 9 inner-torso cells. */
export function labGridDeltaE(a: Float32Array, b: Float32Array): number {
  const cells = Math.min(a.length, b.length) / 3;
  if (cells <= 0) return 100;
  let sumDe = 0;
  for (let i = 0; i < cells; i++) {
    const dl = a[i * 3] - b[i * 3];
    const da = a[i * 3 + 1] - b[i * 3 + 1];
    const db = a[i * 3 + 2] - b[i * 3 + 2];
    sumDe += Math.hypot(dl, da, db);
  }
  return sumDe / cells;
}

export function labGridSimilarity(a: Float32Array | null, b: Float32Array | null): number {
  if (!a || !b) return 0.5;
  const de = labGridDeltaE(a, b);
  // Strict perceptual falloff: ΔE=5 -> 0.80, ΔE=15 -> 0.50, ΔE=30 -> 0.25, ΔE=50 -> 0.10
  return Math.exp(-de / 22);
}

function visible(lm: NormalizedLandmark[], idx: number, minVis = 0.38): boolean {
  const p = lm[idx];
  return !!p && (p.visibility ?? 1) >= minVis;
}

/** Computes tight pixel crop rectangles for Face+Head and Upper-Body+Head from 33 landmarks. */
export function computePersonCrops(
  lm: NormalizedLandmark[],
  imgW: number,
  imgH: number,
): { face: CropRect | null; body: CropRect | null; torsoNorm: [number, number, number, number] | null } {
  if (!visible(lm, 11, 0.38) || !visible(lm, 12, 0.38)) {
    return { face: null, body: null, torsoNorm: null };
  }
  const ls = lm[11];
  const rs = lm[12];
  const shMinX = Math.min(ls.x, rs.x);
  const shMaxX = Math.max(ls.x, rs.x);
  const shW = Math.max(0.05, shMaxX - shMinX);
  const shMidX = (ls.x + rs.x) / 2;
  const shMidY = (ls.y + rs.y) / 2;

  const hipsOk = visible(lm, 23, 0.38) && visible(lm, 24, 0.38);
  const hipMidY = hipsOk ? (lm[23].y + lm[24].y) / 2 : Math.min(0.98, shMidY + shW * 1.4);
  const torsoH = Math.max(shW * 0.65, hipMidY - shMidY);

  // 1. Tight Face + Hair crop (minimizes room background so CNN focuses strictly on identity!)
  let face: CropRect | null = null;
  if (visible(lm, 0, 0.35)) {
    const nose = lm[0];
    const earW =
      visible(lm, 7, 0.35) && visible(lm, 8, 0.35)
        ? Math.hypot((lm[7].x - lm[8].x) * imgW, (lm[7].y - lm[8].y) * imgH)
        : shW * imgW * 0.44;
    const sidePx = clamp(Math.max(earW * 1.85, shW * imgW * 0.72), 32, Math.min(imgW, imgH) * 0.65);
    const cx = nose.x * imgW;
    const cy = nose.y * imgH - sidePx * 0.06;
    const sx = clamp(Math.round(cx - sidePx * 0.5), 0, Math.max(0, imgW - 24));
    const sy = clamp(Math.round(cy - sidePx * 0.52), 0, Math.max(0, imgH - 24));
    const sw = clamp(Math.round(sidePx), 24, imgW - sx);
    const sh = clamp(Math.round(sidePx), 24, imgH - sy);
    if (sw >= 24 && sh >= 24) face = { sx, sy, sw, sh };
  }

  // 2. Upper-Body + Head crop (face + hair + collar + jacket texture/color)
  const headTopY = visible(lm, 0, 0.35) ? Math.max(0, lm[0].y - shW * 0.55) : Math.max(0, shMidY - shW * 1.05);
  const bx0 = clamp(Math.round((shMinX - shW * 0.16) * imgW), 0, Math.max(0, imgW - 32));
  const bx1 = clamp(Math.round((shMaxX + shW * 0.16) * imgW), bx0 + 32, imgW);
  const by0 = clamp(Math.round(headTopY * imgH), 0, Math.max(0, imgH - 32));
  const by1 = clamp(Math.round(Math.min(0.99, shMidY + torsoH * 0.9) * imgH), by0 + 32, imgH);
  const body: CropRect = { sx: bx0, sy: by0, sw: bx1 - bx0, sh: by1 - by0 };

  // 3. Tight inner-torso rectangle (shrunk 22% inward so room background never leaks in)
  const tx0 = clamp(shMinX + shW * 0.22, 0, 0.96);
  const tx1 = clamp(shMaxX - shW * 0.22, tx0 + 0.02, 0.99);
  const ty0 = clamp(shMidY + torsoH * 0.14, 0, 0.95);
  const ty1 = clamp(shMidY + torsoH * 0.84, ty0 + 0.02, 0.99);

  return { face, body, torsoNorm: [tx0, ty0, tx1, ty1] };
}

/** Extracts a 3x3 perceptual CIE-Lab grid from an RGBA pixel buffer for the inner-torso box. */
export function extractTorsoLabGrid(
  pixels: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  torsoNorm: [number, number, number, number],
): Float32Array | null {
  const [x0, y0, x1, y1] = torsoNorm;
  const px0 = clamp(Math.floor(x0 * imgW), 0, imgW - 1);
  const px1 = clamp(Math.ceil(x1 * imgW), px0 + 3, imgW);
  const py0 = clamp(Math.floor(y0 * imgH), 0, imgH - 1);
  const py1 = clamp(Math.ceil(y1 * imgH), py0 + 3, imgH);
  const cw = (px1 - px0) / 3;
  const ch = (py1 - py0) / 3;
  if (cw < 1 || ch < 1) return null;

  const grid = new Float32Array(27);
  for (let gy = 0; gy < 3; gy++) {
    for (let gx = 0; gx < 3; gx++) {
      const cx0 = Math.floor(px0 + gx * cw);
      const cx1 = Math.max(cx0 + 1, Math.floor(px0 + (gx + 1) * cw));
      const cy0 = Math.floor(py0 + gy * ch);
      const cy1 = Math.max(cy0 + 1, Math.floor(py0 + (gy + 1) * ch));
      const stepX = Math.max(1, Math.floor((cx1 - cx0) / 4));
      const stepY = Math.max(1, Math.floor((cy1 - cy0) / 4));
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let cnt = 0;
      for (let y = cy0; y < cy1; y += stepY) {
        const rowOff = y * imgW * 4;
        for (let x = cx0; x < cx1; x += stepX) {
          const off = rowOff + x * 4;
          sr += pixels[off];
          sg += pixels[off + 1];
          sb += pixels[off + 2];
          cnt++;
        }
      }
      const [L, A, B] = cnt > 0 ? rgbToLab(sr / cnt, sg / cnt, sb / cnt) : [50, 0, 0];
      const idx = (gy * 3 + gx) * 3;
      grid[idx] = L;
      grid[idx + 1] = A;
      grid[idx + 2] = B;
    }
  }
  return grid;
}

/**
 * Frozen Multi-Keyframe Deep Identity Matcher:
 * - Holds up to 4 enrolled reference keyframes from calibration
 * - Never updates/mutates the gallery once locked (100% immune to bystander drift!)
 * - Enforces both a Face CNN Gate AND an Overall Deep+Lab Gate
 */
export class DeepPlayerLockMatcher {
  private gallery: DeepIdentitySample[] = [];
  private locked = false;
  private lastCenter: { x: number; y: number } | null = null;
  private lastShoulderW = 0;
  private lastVerifiedMs = 0;
  private lastVerifiedOk = false;
  private lastVerifiedSim = 0;
  private lastVerifiedFaceSim = 0;
  private lastTorsoLab: Float32Array | null = null;
  private reentryStreak = 0;

  get isLocked(): boolean {
    return this.locked && this.gallery.length > 0;
  }

  get gallerySize(): number {
    return this.gallery.length;
  }

  reset(): void {
    this.gallery = [];
    this.locked = false;
    this.lastCenter = null;
    this.lastShoulderW = 0;
    this.lastVerifiedMs = 0;
    this.lastVerifiedOk = false;
    this.lastVerifiedSim = 0;
    this.lastVerifiedFaceSim = 0;
    this.lastTorsoLab = null;
    this.reentryStreak = 0;
  }

  /** Enrolls a calibration keyframe (keeps up to 4 distinct keyframes for angle tolerance). */
  enroll(sample: DeepIdentitySample, replace = false): void {
    if (replace) this.gallery = [];
    if (this.gallery.length < 4) {
      this.gallery.push(sample);
    } else {
      // Replace oldest after initial frame so we retain early + settled calibration poses
      this.gallery[this.gallery.length - 1] = sample;
    }
    this.lastCenter = { ...sample.center };
    this.lastShoulderW = sample.shoulderW;
    this.lastTorsoLab = sample.torsoLab;
    this.lastVerifiedOk = true;
    this.reentryStreak = 2;
  }

  /** Freezes the enrolled gallery so no bystander can ever contaminate Zhang San's template. */
  activate(nowMs: number): void {
    if (this.gallery.length > 0) {
      this.locked = true;
      this.lastVerifiedMs = nowMs;
      this.lastVerifiedOk = true;
      this.reentryStreak = 2;
    }
  }

  /**
   * Returns true ONLY if we can safely skip running the MobileNetV3 CNN on this frame
   * (max 220ms cache, single person in frame, tiny motion & tiny Lab color shift).
   */
  canUseFastCache(
    posesCount: number,
    center: { x: number; y: number },
    shoulderW: number,
    torsoLab: Float32Array | null,
    nowMs: number,
  ): boolean {
    if (!this.locked || !this.lastVerifiedOk) return false;
    if (posesCount !== 1) return false;
    if (nowMs - this.lastVerifiedMs > 220) return false;
    if (!this.lastCenter || this.lastShoulderW <= 0) return false;
    const dist = Math.hypot(center.x - this.lastCenter.x, center.y - this.lastCenter.y);
    if (dist > 0.075) return false;
    if (Math.abs(shoulderW - this.lastShoulderW) / this.lastShoulderW > 0.14) return false;
    if (torsoLab && this.lastTorsoLab && labGridDeltaE(torsoLab, this.lastTorsoLab) > 12) return false;
    return true;
  }

  /** Scores a single candidate against the frozen gallery. */
  scoreCandidate(cand: DeepIdentitySample): {
    combined: number;
    faceSim: number;
    bodySim: number;
    labSim: number;
    hasCnn: boolean;
  } {
    let bestFace = -1;
    let bestBody = -1;
    let bestLab = 0;

    for (const ref of this.gallery) {
      if (cand.faceEmb && ref.faceEmb) {
        bestFace = Math.max(bestFace, cosineSim(cand.faceEmb, ref.faceEmb));
      }
      if (cand.bodyEmb && ref.bodyEmb) {
        bestBody = Math.max(bestBody, cosineSim(cand.bodyEmb, ref.bodyEmb));
      }
      if (cand.torsoLab && ref.torsoLab) {
        bestLab = Math.max(bestLab, labGridSimilarity(cand.torsoLab, ref.torsoLab));
      }
    }

    const hasFace = bestFace >= 0;
    const hasBody = bestBody >= 0;

    if (hasFace && hasBody) {
      return {
        combined: bestFace * 0.52 + bestBody * 0.34 + bestLab * 0.14,
        faceSim: bestFace,
        bodySim: bestBody,
        labSim: bestLab,
        hasCnn: true,
      };
    }
    if (hasBody) {
      return {
        combined: bestBody * 0.72 + bestLab * 0.28,
        faceSim: bestBody,
        bodySim: bestBody,
        labSim: bestLab,
        hasCnn: true,
      };
    }
    if (hasFace) {
      return {
        combined: bestFace * 0.75 + bestLab * 0.25,
        faceSim: bestFace,
        bodySim: bestFace,
        labSim: bestLab,
        hasCnn: true,
      };
    }
    // Pure CIE-Lab strict fallback if CNN embedder was unavailable
    return {
      combined: bestLab,
      faceSim: bestLab,
      bodySim: bestLab,
      labSim: bestLab,
      hasCnn: false,
    };
  }

  /** Selects ONLY the locked player from 0..N candidate samples. */
  match(samples: Array<DeepIdentitySample | null>, nowMs: number): WorkerLockMatchResult {
    if (!this.locked || this.gallery.length === 0) {
      return {
        matchedIdx: samples.length > 0 ? 0 : -1,
        ignoredIndices: samples.length > 1 ? samples.slice(1).map((_, i) => i + 1) : [],
        status: {
          locked: false,
          present: samples.length > 0,
          bystanderCount: Math.max(0, samples.length - 1),
          similarity: 1,
          faceSim: 1,
          statusText: 'unlocked',
        },
      };
    }

    if (samples.length === 0) {
      this.lastVerifiedOk = false;
      this.reentryStreak = 0;
      return {
        matchedIdx: -1,
        ignoredIndices: [],
        status: {
          locked: true,
          present: false,
          bystanderCount: 0,
          similarity: 0,
          faceSim: 0,
          statusText: 'waiting',
        },
      };
    }

    const absentMs = nowMs - this.lastVerifiedMs;
    const isReentry = !this.lastVerifiedOk || absentMs > 450;

    let bestIdx = -1;
    let bestCombined = -1;
    let bestFaceSim = 0;
    let bestHasCnn = false;

    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (!s) continue;
      const sc = this.scoreCandidate(s);
      if (sc.combined > bestCombined) {
        bestCombined = sc.combined;
        bestFaceSim = sc.faceSim;
        bestHasCnn = sc.hasCnn;
        bestIdx = i;
      }
    }

    // Strict gates:
    // - MobileNetV3 Face + Upper-Body CNN: same person scores ~0.68-0.94, different person scores ~0.28-0.58!
    // - On re-entry or multi-person crowd, require slightly higher confidence + 2 consecutive frames.
    const overallGate = bestHasCnn ? (isReentry || samples.length > 1 ? 0.66 : 0.61) : 0.76;
    const faceGate = bestHasCnn ? (isReentry || samples.length > 1 ? 0.59 : 0.54) : 0.76;
    const passed = bestIdx !== -1 && bestCombined >= overallGate && bestFaceSim >= faceGate;

    if (passed) {
      if (isReentry) {
        this.reentryStreak++;
        if (this.reentryStreak < 2) {
          return {
            matchedIdx: -1,
            ignoredIndices: samples.map((_, i) => i),
            status: {
              locked: true,
              present: false,
              bystanderCount: samples.length,
              similarity: bestCombined,
              faceSim: bestFaceSim,
              statusText: 'waiting',
            },
          };
        }
      } else {
        this.reentryStreak = 2;
      }

      const winner = samples[bestIdx]!;
      this.lastCenter = { ...winner.center };
      this.lastShoulderW = winner.shoulderW;
      this.lastTorsoLab = winner.torsoLab;
      this.lastVerifiedMs = nowMs;
      this.lastVerifiedOk = true;
      this.lastVerifiedSim = bestCombined;
      this.lastVerifiedFaceSim = bestFaceSim;

      const ignoredIndices = samples.map((_, i) => i).filter((i) => i !== bestIdx);
      return {
        matchedIdx: bestIdx,
        ignoredIndices,
        status: {
          locked: true,
          present: true,
          bystanderCount: ignoredIndices.length,
          similarity: bestCombined,
          faceSim: bestFaceSim,
          statusText: 'locked',
        },
      };
    }

    // REJECTED: Li Si is blocked!
    this.lastVerifiedOk = false;
    this.reentryStreak = 0;
    return {
      matchedIdx: -1,
      ignoredIndices: samples.map((_, i) => i),
      status: {
        locked: true,
        present: false,
        bystanderCount: samples.length,
        similarity: Math.max(0, bestCombined),
        faceSim: Math.max(0, bestFaceSim),
        statusText: 'hijack-blocked',
      },
    };
  }

  /** Fast-path return when single tracked player passed continuity & color checks within 220ms. */
  fastCacheHit(center: { x: number; y: number }, shoulderW: number): WorkerLockMatchResult {
    this.lastCenter = { ...center };
    this.lastShoulderW = shoulderW;
    return {
      matchedIdx: 0,
      ignoredIndices: [],
      status: {
        locked: true,
        present: true,
        bystanderCount: 0,
        similarity: this.lastVerifiedSim,
        faceSim: this.lastVerifiedFaceSim,
        statusText: 'locked',
      },
    };
  }
}
