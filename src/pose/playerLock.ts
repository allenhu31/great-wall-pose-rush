import type { NormalizedLandmark } from '../types';

/**
 * Scheme 1 Lightweight Player Identity Lock (Zero Extra ML Model, <0.5ms/frame):
 * Builds a 4-part local appearance & proportion signature for the locked player:
 *  1. Upper-torso clothing color histogram (24 Hue-Sat + 8 Achromatic Luma bins)
 *  2. Head/hair/face zone color histogram (16 bins)
 *  3. Upper-pants / lower-torso color histogram when visible (16 bins)
 *  4. Distance-invariant body proportions (head-to-shoulder & torso aspect ratios)
 *
 * Strictly prevents bystanders ("Li Si") from hijacking control when the locked
 * player ("Zhang San") leaves to drink water, and immediately re-acquires Zhang San
 * when they return — even while Li Si is still standing in front of the camera!
 */

const TORSO_BINS = 32; // 24 chromatic (12 hue x 2 sat/val) + 8 achromatic luma bins
const HEAD_BINS = 16;  // 8 hue + 8 luma bins
const PANTS_BINS = 16; // 8 hue + 8 luma bins

export interface PlayerAppearanceSignature {
  torsoHist: Float32Array;
  torsoLuma: number;
  torsoSat: number;
  headHist: Float32Array;
  headLuma: number;
  pantsHist: Float32Array;
  pantsValid: boolean;
  pantsLuma: number;
  headToShoulder: number;
  torsoAspect: number;
  hasTorsoAspect: boolean;
  sampleCount: number;
}

export interface LockMatchStatus {
  locked: boolean;
  present: boolean;
  bystanderCount: number;
  similarity: number;
  statusText: 'locked' | 'waiting' | 'hijack-blocked' | 'unlocked';
}

export interface PlayerLockResult {
  matchedLm: NormalizedLandmark[] | null;
  matchedWorld: NormalizedLandmark[] | null;
  ignoredPoses: NormalizedLandmark[][];
  status: LockMatchStatus;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const v = max;
  const s = max > 1e-5 ? d / max : 0;
  let h = 0;
  if (d > 1e-5) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
  }
  return [h, s, v];
}

/** Bhattacharyya coefficient in [0, 1] between two L1-normalized histograms (1 = identical). */
export function bhattacharyyaSimilarity(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += Math.sqrt(Math.max(0, a[i] * b[i]));
  }
  return clamp(sum, 0, 1);
}

function normalizeHist(h: Float32Array): boolean {
  let total = 0;
  for (let i = 0; i < h.length; i++) total += h[i];
  if (total < 6) return false;
  for (let i = 0; i < h.length; i++) h[i] /= total;
  return true;
}

function blendHist(dst: Float32Array, src: Float32Array, alpha: number): void {
  const inv = 1 - alpha;
  for (let i = 0; i < dst.length; i++) {
    dst[i] = dst[i] * inv + src[i] * alpha;
  }
}

function visible(lm: NormalizedLandmark[], idx: number, minVis = 0.4): boolean {
  const p = lm[idx];
  return !!p && (p.visibility ?? 1) >= minVis;
}

/** Computes a compact appearance & proportion signature directly from an RGBA frame buffer. */
export function extractSignatureFromPixels(
  pixels: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  lm: NormalizedLandmark[],
): PlayerAppearanceSignature | null {
  if (!visible(lm, 11, 0.4) || !visible(lm, 12, 0.4)) return null;
  const ls = lm[11];
  const rs = lm[12];
  const shMinX = Math.min(ls.x, rs.x);
  const shMaxX = Math.max(ls.x, rs.x);
  const shW = Math.max(0.04, shMaxX - shMinX);
  const shMidX = (ls.x + rs.x) / 2;
  const shMidY = (ls.y + rs.y) / 2;

  const hipsOk = visible(lm, 23, 0.4) && visible(lm, 24, 0.4);
  const hipMidY = hipsOk ? (lm[23].y + lm[24].y) / 2 : Math.min(0.98, shMidY + shW * 1.45);
  const torsoH = Math.max(shW * 0.6, hipMidY - shMidY);

  // Helper to sample a normalized rectangle [x0, y0, x1, y1] into a chromatic+achromatic HSV histogram
  const sampleRegion = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    bins: number,
    hueBins: number,
    satLevels: number,
  ): { hist: Float32Array; ok: boolean; avgV: number; avgS: number } => {
    const hist = new Float32Array(bins);
    const px0 = clamp(Math.floor(x0 * imgW), 0, imgW - 1);
    const px1 = clamp(Math.ceil(x1 * imgW), px0 + 1, imgW);
    const py0 = clamp(Math.floor(y0 * imgH), 0, imgH - 1);
    const py1 = clamp(Math.ceil(y1 * imgH), py0 + 1, imgH);
    const stepX = Math.max(1, Math.floor((px1 - px0) / 14));
    const stepY = Math.max(1, Math.floor((py1 - py0) / 14));
    const lumaBins = bins - hueBins * satLevels;
    let sumV = 0;
    let sumS = 0;
    let cnt = 0;

    for (let y = py0; y < py1; y += stepY) {
      const rowOff = y * imgW * 4;
      for (let x = px0; x < px1; x += stepX) {
        const off = rowOff + x * 4;
        const [h, s, v] = rgbToHsv(pixels[off], pixels[off + 1], pixels[off + 2]);
        sumV += v;
        sumS += s;
        cnt++;

        // Smooth chromatic vs achromatic split + soft linear binning across adjacent bins
        // so minor webcam auto-exposure shifts on dark/black clothes never jump across a bin cliff!
        const chromaW = clamp((s - 0.15) / 0.2, 0, 1) * clamp((v - 0.14) / 0.18, 0, 1);
        const achromaW = 1 - chromaW;

        if (achromaW > 0.001) {
          const lf = clamp(v * (lumaBins - 1), 0, lumaBins - 1);
          const l0 = Math.floor(lf);
          const l1 = Math.min(lumaBins - 1, l0 + 1);
          const lt = lf - l0;
          const base = hueBins * satLevels;
          hist[base + l0] += achromaW * (1 - lt);
          hist[base + l1] += achromaW * lt;
        }
        if (chromaW > 0.001) {
          const hf = ((h % 1) + 1) % 1 * hueBins;
          const h0 = Math.floor(hf) % hueBins;
          const h1 = (h0 + 1) % hueBins;
          const ht = hf - Math.floor(hf);
          if (satLevels > 1) {
            const vHi = clamp((v - 0.38) / 0.24, 0, 1);
            const vLo = 1 - vHi;
            hist[h0 * 2] += chromaW * (1 - ht) * vLo;
            hist[h0 * 2 + 1] += chromaW * (1 - ht) * vHi;
            hist[h1 * 2] += chromaW * ht * vLo;
            hist[h1 * 2 + 1] += chromaW * ht * vHi;
          } else {
            hist[h0] += chromaW * (1 - ht);
            hist[h1] += chromaW * ht;
          }
        }
      }
    }
    const ok = normalizeHist(hist);
    return {
      hist,
      ok,
      avgV: cnt ? sumV / cnt : 0.5,
      avgS: cnt ? sumS / cnt : 0,
    };
  };

  // 1. Inner upper-torso region (shrunk inward so background pixels don't leak in!)
  const torsoPadX = shW * 0.2;
  const torsoTop = shMidY + torsoH * 0.12;
  const torsoBot = Math.min(0.98, shMidY + torsoH * 0.85);
  const torso = sampleRegion(
    shMinX + torsoPadX,
    torsoTop,
    shMaxX - torsoPadX,
    torsoBot,
    TORSO_BINS,
    12,
    2,
  );
  if (!torso.ok) return null;

  // 2. Head / hair / face region around nose (0)
  const nose = visible(lm, 0, 0.35) ? lm[0] : { x: shMidX, y: Math.max(0.05, shMidY - shW * 0.55) };
  const headR = shW * 0.36;
  const head = sampleRegion(
    nose.x - headR,
    Math.max(0, nose.y - headR * 1.15),
    nose.x + headR,
    Math.min(1, nose.y + headR * 0.75),
    HEAD_BINS,
    8,
    1,
  );

  // 3. Upper pants / lower hip region (only when hips are clearly above bottom border!)
  let pants = { hist: new Float32Array(PANTS_BINS), ok: false, avgV: 0.5, avgS: 0 };
  if (hipsOk && hipMidY < 0.86) {
    const hipMinX = Math.min(lm[23].x, lm[24].x);
    const hipMaxX = Math.max(lm[23].x, lm[24].x);
    const hipW = Math.max(shW * 0.45, hipMaxX - hipMinX);
    pants = sampleRegion(
      (hipMinX + hipMaxX) / 2 - hipW * 0.45,
      hipMidY + 0.01,
      (hipMinX + hipMaxX) / 2 + hipW * 0.45,
      Math.min(0.99, hipMidY + torsoH * 0.45),
      PANTS_BINS,
      8,
      1,
    );
  }

  // 4. Distance-invariant anthropometric ratios
  const earDist =
    visible(lm, 7, 0.35) && visible(lm, 8, 0.35)
      ? Math.hypot(lm[7].x - lm[8].x, lm[7].y - lm[8].y)
      : Math.abs(shMidY - nose.y) * 0.85;
  const headToShoulder = clamp(earDist / shW, 0.15, 1.2);
  const torsoAspect = clamp(torsoH / shW, 0.6, 2.8);

  return {
    torsoHist: torso.hist,
    torsoLuma: torso.avgV,
    torsoSat: torso.avgS,
    headHist: head.hist,
    headLuma: head.avgV,
    pantsHist: pants.hist,
    pantsValid: pants.ok,
    pantsLuma: pants.avgV,
    headToShoulder,
    torsoAspect,
    hasTorsoAspect: hipsOk,
    sampleCount: 1,
  };
}

/** Computes overall identity similarity in [0, 1] between a candidate signature and the locked reference. */
export function compareSignatures(
  ref: PlayerAppearanceSignature,
  cand: PlayerAppearanceSignature,
): number {
  const torsoSim = bhattacharyyaSimilarity(ref.torsoHist, cand.torsoHist);
  // Extra brightness/saturation penalty so a white shirt vs black jacket cannot score high!
  const torsoLumaPen = Math.max(0, Math.abs(ref.torsoLuma - cand.torsoLuma) - 0.14) * 0.9;
  const torsoSatPen = Math.max(0, Math.abs(ref.torsoSat - cand.torsoSat) - 0.22) * 0.45;
  const adjTorso = clamp(torsoSim - torsoLumaPen - torsoSatPen, 0, 1);

  const headSim = bhattacharyyaSimilarity(ref.headHist, cand.headHist);
  const headLumaPen = Math.max(0, Math.abs(ref.headLuma - cand.headLuma) - 0.18) * 0.55;
  const adjHead = clamp(headSim - headLumaPen, 0, 1);

  const propDiff =
    Math.abs(ref.headToShoulder - cand.headToShoulder) * 0.7 +
    (ref.hasTorsoAspect && cand.hasTorsoAspect ? Math.abs(ref.torsoAspect - cand.torsoAspect) * 0.22 : 0);
  const propSim = clamp(1 - propDiff, 0, 1);

  if (ref.pantsValid && cand.pantsValid) {
    const pantsSim = bhattacharyyaSimilarity(ref.pantsHist, cand.pantsHist);
    const pantsPen = Math.max(0, Math.abs(ref.pantsLuma - cand.pantsLuma) - 0.16) * 0.65;
    const adjPants = clamp(pantsSim - pantsPen, 0, 1);
    return adjTorso * 0.52 + adjHead * 0.22 + adjPants * 0.18 + propSim * 0.08;
  }

  return adjTorso * 0.64 + adjHead * 0.26 + propSim * 0.1;
}

/**
 * Stateful single-player identity locker:
 * - Enrolls Zhang San during calibration (or on 1-click "换人重锁")
 * - Filters multi-pose outputs so Li Si can NEVER hijack control when Zhang San steps out
 * - Immediately re-acquires Zhang San upon return (even while Li Si is still in frame!)
 */
export class PlayerIdentityLocker {
  private ref: PlayerAppearanceSignature | null = null;
  private lastCenter: { x: number; y: number } | null = null;
  private lastSeenMs = 0;
  private reentryStreak = 0;

  private sampleCanvas: HTMLCanvasElement | null = null;
  private sampleCtx: CanvasRenderingContext2D | null = null;
  private readonly sampleW = 160;
  private readonly sampleH = 120;

  get isLocked(): boolean {
    return this.ref !== null;
  }

  reset(): void {
    this.ref = null;
    this.lastCenter = null;
    this.lastSeenMs = 0;
    this.reentryStreak = 0;
  }

  private grabPixels(video: HTMLVideoElement): Uint8ClampedArray | null {
    if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return null;
    if (!this.sampleCanvas) {
      this.sampleCanvas = document.createElement('canvas');
      this.sampleCanvas.width = this.sampleW;
      this.sampleCanvas.height = this.sampleH;
      this.sampleCtx = this.sampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.sampleCtx) return null;
    this.sampleCtx.drawImage(video, 0, 0, this.sampleW, this.sampleH);
    return this.sampleCtx.getImageData(0, 0, this.sampleW, this.sampleH).data;
  }

  /** Accumulates/enrolls Zhang San's signature during calibration (or instant re-lock). */
  enrollFromVideo(video: HTMLVideoElement, lm: NormalizedLandmark[] | null, replace = false): boolean {
    if (!lm) return false;
    const pixels = this.grabPixels(video);
    if (!pixels) return false;
    const sig = extractSignatureFromPixels(pixels, this.sampleW, this.sampleH, lm);
    if (!sig) return false;
    return this.enrollSignature(sig, lm, replace);
  }

  /** Pure-data enrollment helper (also usable directly in unit tests!). */
  enrollSignature(
    sig: PlayerAppearanceSignature,
    lm: NormalizedLandmark[],
    replace = false,
    nowMs = performance.now(),
  ): boolean {
    const center = {
      x: (lm[11].x + lm[12].x) / 2,
      y: (lm[11].y + lm[12].y) / 2,
    };

    if (!this.ref || replace) {
      this.ref = {
        ...sig,
        torsoHist: new Float32Array(sig.torsoHist),
        headHist: new Float32Array(sig.headHist),
        pantsHist: new Float32Array(sig.pantsHist),
        sampleCount: 1,
      };
    } else {
      const n = Math.min(8, this.ref.sampleCount + 1);
      const a = 1 / n;
      blendHist(this.ref.torsoHist, sig.torsoHist, a);
      blendHist(this.ref.headHist, sig.headHist, a);
      this.ref.torsoLuma = this.ref.torsoLuma * (1 - a) + sig.torsoLuma * a;
      this.ref.torsoSat = this.ref.torsoSat * (1 - a) + sig.torsoSat * a;
      this.ref.headLuma = this.ref.headLuma * (1 - a) + sig.headLuma * a;
      this.ref.headToShoulder = this.ref.headToShoulder * (1 - a) + sig.headToShoulder * a;
      if (sig.pantsValid) {
        if (!this.ref.pantsValid) {
          this.ref.pantsHist.set(sig.pantsHist);
          this.ref.pantsLuma = sig.pantsLuma;
          this.ref.pantsValid = true;
        } else {
          blendHist(this.ref.pantsHist, sig.pantsHist, a);
          this.ref.pantsLuma = this.ref.pantsLuma * (1 - a) + sig.pantsLuma * a;
        }
      }
      if (sig.hasTorsoAspect) {
        this.ref.torsoAspect = this.ref.hasTorsoAspect
          ? this.ref.torsoAspect * (1 - a) + sig.torsoAspect * a
          : sig.torsoAspect;
        this.ref.hasTorsoAspect = true;
      }
      this.ref.sampleCount = n;
    }

    this.lastCenter = center;
    this.lastSeenMs = nowMs;
    this.reentryStreak = 3;
    return true;
  }

  /** Selects ONLY the locked player from 0..N detected poses; rejects bystanders strictly. */
  matchFromVideo(
    video: HTMLVideoElement,
    poses: NormalizedLandmark[][],
    worldPoses: NormalizedLandmark[][],
    nowMs: number,
    lockEnabled: boolean,
  ): PlayerLockResult {
    if (!lockEnabled) {
      return {
        matchedLm: poses[0] ?? null,
        matchedWorld: worldPoses[0] ?? null,
        ignoredPoses: poses.slice(1),
        status: {
          locked: false,
          present: poses.length > 0,
          bystanderCount: Math.max(0, poses.length - 1),
          similarity: 1,
          statusText: 'unlocked',
        },
      };
    }

    if (poses.length === 0) {
      this.reentryStreak = 0;
      return {
        matchedLm: null,
        matchedWorld: null,
        ignoredPoses: [],
        status: {
          locked: this.ref !== null,
          present: false,
          bystanderCount: 0,
          similarity: 0,
          statusText: this.ref ? 'waiting' : 'unlocked',
        },
      };
    }

    const pixels = this.grabPixels(video);
    if (!pixels) {
      // Video frame not readable yet; do not drop active player abruptly
      return {
        matchedLm: this.ref ? null : (poses[0] ?? null),
        matchedWorld: this.ref ? null : (worldPoses[0] ?? null),
        ignoredPoses: this.ref ? poses : poses.slice(1),
        status: {
          locked: this.ref !== null,
          present: !this.ref,
          bystanderCount: this.ref ? poses.length : Math.max(0, poses.length - 1),
          similarity: 0,
          statusText: this.ref ? 'waiting' : 'unlocked',
        },
      };
    }

    const sigs = poses.map((lm) => extractSignatureFromPixels(pixels, this.sampleW, this.sampleH, lm));
    return this.matchSignatures(poses, worldPoses, sigs, nowMs);
  }

  /** Pure matching logic (also directly unit-testable without DOM <video>). */
  matchSignatures(
    poses: NormalizedLandmark[][],
    worldPoses: NormalizedLandmark[][],
    sigs: Array<PlayerAppearanceSignature | null>,
    nowMs: number,
  ): PlayerLockResult {
    // Auto-enroll first valid player if lock was enabled mid-session without prior calibration
    if (!this.ref) {
      const firstValidIdx = sigs.findIndex((s) => s !== null);
      if (firstValidIdx !== -1 && sigs[firstValidIdx]) {
        this.enrollSignature(sigs[firstValidIdx]!, poses[firstValidIdx], true, nowMs);
        return {
          matchedLm: poses[firstValidIdx],
          matchedWorld: worldPoses[firstValidIdx] ?? null,
          ignoredPoses: poses.filter((_, i) => i !== firstValidIdx),
          status: {
            locked: true,
            present: true,
            bystanderCount: Math.max(0, poses.length - 1),
            similarity: 1,
            statusText: 'locked',
          },
        };
      }
      return {
        matchedLm: null,
        matchedWorld: null,
        ignoredPoses: poses,
        status: { locked: false, present: false, bystanderCount: poses.length, similarity: 0, statusText: 'waiting' },
      };
    }

    const absentMs = nowMs - this.lastSeenMs;
    const isContinuouslyTracked = absentMs < 550;

    let bestIdx = -1;
    let bestScore = -1;
    let bestRawSim = 0;

    for (let i = 0; i < poses.length; i++) {
      const sig = sigs[i];
      if (!sig) continue;
      const rawSim = compareSignatures(this.ref, sig);

      // Small continuity bonus ONLY when actively tracked (<550ms ago) and close to last position.
      // Once Zhang San leaves for >550ms, ZERO spatial bonus is given so Li Si standing in the
      // exact same spot gets NO free pass!
      let score = rawSim;
      if (isContinuouslyTracked && this.lastCenter && visible(poses[i], 11, 0.4) && visible(poses[i], 12, 0.4)) {
        const cx = (poses[i][11].x + poses[i][12].x) / 2;
        const cy = (poses[i][11].y + poses[i][12].y) / 2;
        const dist = Math.hypot(cx - this.lastCenter.x, cy - this.lastCenter.y);
        if (dist < 0.22) {
          score += 0.08 * (1 - dist / 0.22);
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestRawSim = rawSim;
        bestIdx = i;
      }
    }

    // Strict thresholds:
    // - Continuously tracked: >= 0.64 (handles rapid movement / shadow shifts smoothly)
    // - Re-entering after stepping away (>=550ms): raw similarity >= 0.72 AND 2 consecutive frames!
    const threshold = isContinuouslyTracked ? 0.64 : 0.72;
    const passed = bestIdx !== -1 && (isContinuouslyTracked ? bestScore >= threshold : bestRawSim >= threshold);

    if (passed) {
      if (!isContinuouslyTracked) {
        this.reentryStreak++;
        if (this.reentryStreak < 2) {
          return {
            matchedLm: null,
            matchedWorld: null,
            ignoredPoses: poses,
            status: {
              locked: true,
              present: false,
              bystanderCount: poses.length,
              similarity: bestRawSim,
              statusText: 'waiting',
            },
          };
        }
      } else {
        this.reentryStreak = 3;
      }

      const matched = poses[bestIdx];
      this.lastSeenMs = nowMs;
      this.lastCenter = {
        x: (matched[11].x + matched[12].x) / 2,
        y: (matched[11].y + matched[12].y) / 2,
      };

      // Ultra-gentle lighting adaptation ONLY when Zhang San is ALONE and high-confidence (>=0.84)
      const matchedSig = sigs[bestIdx];
      if (poses.length === 1 && matchedSig && bestRawSim >= 0.84) {
        const a = 0.006;
        blendHist(this.ref.torsoHist, matchedSig.torsoHist, a);
        blendHist(this.ref.headHist, matchedSig.headHist, a);
        this.ref.torsoLuma = this.ref.torsoLuma * (1 - a) + matchedSig.torsoLuma * a;
        this.ref.headLuma = this.ref.headLuma * (1 - a) + matchedSig.headLuma * a;
      }

      const ignored = poses.filter((_, i) => i !== bestIdx);
      return {
        matchedLm: matched,
        matchedWorld: worldPoses[bestIdx] ?? null,
        ignoredPoses: ignored,
        status: {
          locked: true,
          present: true,
          bystanderCount: ignored.length,
          similarity: bestRawSim,
          statusText: 'locked',
        },
      };
    }

    // REJECTED: Zhang San is away (e.g. drinking water) and Li Si is in front of the camera!
    this.reentryStreak = 0;
    return {
      matchedLm: null,
      matchedWorld: null,
      ignoredPoses: poses,
      status: {
        locked: true,
        present: false,
        bystanderCount: poses.length,
        similarity: bestRawSim,
        statusText: poses.length > 0 ? 'hijack-blocked' : 'waiting',
      },
    };
  }
}
