/// <reference lib="webworker" />
import { ImageEmbedder, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { NormalizedLandmark } from '../types';
import {
  type CropRect,
  type DeepIdentitySample,
  DeepPlayerLockMatcher,
  computePersonCrops,
  extractTorsoLabGrid,
} from './playerLock';

type ModelTier = 'full' | 'lite';

const CDN_MODELS: Record<ModelTier, string> = {
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
};
const CDN_EMBEDDER_URL =
  'https://storage.googleapis.com/mediapipe-models/image_embedder/mobilenet_v3_small/float32/1/mobilenet_v3_small.tflite';
const CDN_WASM_BASE =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const CACHE_NAME = 'gw-pose-mediapipe-v3';

let landmarker: PoseLandmarker | null = null;
let embedder: ImageEmbedder | null = null;
let initPromise: Promise<void> | null = null;
let lastTimestamp = 0;
let activeDelegate: 'GPU' | 'CPU' = 'GPU';
let activeModelTier: ModelTier = 'full';
let desiredModelTier: ModelTier = 'full';
let savedAppBaseUrl = '';
let configuredNumPoses = 2; // Always 2+ so locked 1P sees BOTH bystander & returning player!

let frameCanvas: OffscreenCanvas | null = null;
let frameCtx: OffscreenCanvasRenderingContext2D | null = null;
let cropCanvas: OffscreenCanvas | null = null;
let cropCtx: OffscreenCanvasRenderingContext2D | null = null;
let labCanvas: OffscreenCanvas | null = null;
let labCtx: OffscreenCanvasRenderingContext2D | null = null;

let activeReader: ReadableStreamDefaultReader<VideoFrame> | null = null;
let streamGeneration = 0;
let avgInferMs = 16;

// Built-in always-on 1P deep identity lock state inside worker!
const lockMatcher = new DeepPlayerLockMatcher();
let lockEnabled = true;
let enrollRequested = false;
let enrollReplace = false;
let lastEnrollMs = 0;

async function cachedFetch(url: string): Promise<Response> {
  try {
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit && hit.ok) return hit;
      const fresh = await fetch(url);
      if (fresh.ok) {
        await cache.put(url, fresh.clone()).catch(() => {});
      }
      return fresh;
    }
  } catch {
    // Fallback if Cache API unavailable
  }
  return fetch(url);
}

async function loadWasmBundle(wasmBase: string): Promise<{
  factory: unknown;
  wasmBlobUrl: string;
}> {
  const loaderUrl = `${wasmBase}/vision_wasm_internal.js`;
  const wasmUrl = `${wasmBase}/vision_wasm_internal.wasm`;

  const [jsResp, wasmResp] = await Promise.all([cachedFetch(loaderUrl), cachedFetch(wasmUrl)]);
  if (!jsResp.ok) throw new Error(`HTTP ${jsResp.status} fetching ${loaderUrl}`);
  if (!wasmResp.ok) throw new Error(`HTTP ${wasmResp.status} fetching ${wasmUrl}`);

  const [code, wasmBuf] = await Promise.all([jsResp.text(), wasmResp.arrayBuffer()]);
  const factory = new Function(
    `${code}\nreturn typeof ModuleFactory !== 'undefined' ? ModuleFactory : self.ModuleFactory;`,
  )();
  if (typeof factory !== 'function') throw new Error('Failed to extract MediaPipe ModuleFactory');

  const wasmBlobUrl = URL.createObjectURL(new Blob([wasmBuf], { type: 'application/wasm' }));
  return { factory, wasmBlobUrl };
}

async function loadModelBuffer(urls: string[], minBytes = 1_000_000): Promise<Uint8Array> {
  let lastErr: unknown;
  for (const url of urls) {
    try {
      const resp = await cachedFetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${url}`);
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.byteLength < minBytes) throw new Error(`Invalid model size ${buf.byteLength}`);
      return buf;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Failed to load MediaPipe model');
}

async function initLandmarker(appBaseUrl: string, tier: ModelTier): Promise<void> {
  const cleanBase = appBaseUrl.replace(/\/+$/, '');
  const localWasmBase = `${cleanBase}/mediapipe/wasm`;
  const fileName = tier === 'full' ? 'pose_landmarker_full.task' : 'pose_landmarker_lite.task';
  const localModelUrl = `${cleanBase}/mediapipe/${fileName}`;
  const fallbackLiteLocal = `${cleanBase}/mediapipe/pose_landmarker_lite.task`;
  const localEmbedderUrl = `${cleanBase}/mediapipe/mobilenet_v3_small.tflite`;

  const hasWebGL2 = (() => {
    try {
      return !!new OffscreenCanvas(1, 1).getContext('webgl2');
    } catch {
      return false;
    }
  })();

  const bases = [localWasmBase, CDN_WASM_BASE];
  const delegates: Array<'GPU' | 'CPU'> = hasWebGL2 ? ['GPU', 'CPU'] : ['CPU'];

  const modelUrls =
    tier === 'full'
      ? [localModelUrl, CDN_MODELS.full, fallbackLiteLocal, CDN_MODELS.lite]
      : [localModelUrl, CDN_MODELS.lite];

  // Fetch Pose model + MobileNetV3 Identity Embedder in parallel with WASM!
  const modelPromise = loadModelBuffer(modelUrls, 1_000_000);
  const embedderPromise = embedder
    ? Promise.resolve<Uint8Array | null>(null)
    : loadModelBuffer([localEmbedderUrl, CDN_EMBEDDER_URL], 1_000_000).catch(() => null);

  let lastErr: unknown;
  for (const wasmBase of bases) {
    let loaded: { factory: unknown; wasmBlobUrl: string };
    let modelBuffer: Uint8Array;
    let embedderBuffer: Uint8Array | null;
    try {
      [loaded, modelBuffer, embedderBuffer] = await Promise.all([
        loadWasmBundle(wasmBase),
        modelPromise,
        embedderPromise,
      ]);
    } catch (err) {
      lastErr = err;
      continue;
    }

    const actualTier: ModelTier = modelBuffer.byteLength > 7_500_000 ? 'full' : 'lite';

    try {
      for (const delegate of delegates) {
        try {
          (self as unknown as Record<string, unknown>).ModuleFactory = loaded.factory;
          const bufCopy = new Uint8Array(modelBuffer);
          const nextLm = await PoseLandmarker.createFromOptions(
            {
              wasmLoaderPath: '',
              wasmBinaryPath: loaded.wasmBlobUrl,
            },
            {
              baseOptions: {
                modelAssetBuffer: bufCopy,
                delegate,
              },
              runningMode: 'VIDEO',
              numPoses: configuredNumPoses,
              minPoseDetectionConfidence: 0.45,
              minPosePresenceConfidence: 0.45,
              minTrackingConfidence: 0.45,
            },
          );

          if (landmarker) {
            try {
              landmarker.close();
            } catch {
              // ignore
            }
          }
          landmarker = nextLm;
          activeDelegate = delegate;
          activeModelTier = actualTier;
          avgInferMs = delegate === 'GPU' ? 14 : 34;

          // Initialize MobileNetV3 ImageEmbedder right alongside PoseLandmarker using same WASM!
          // Prefer XNNPACK CPU delegate so ImageEmbedder never contends with PoseLandmarker's WebGL2 context.
          if (!embedder && embedderBuffer) {
            const embDelegates: Array<'CPU' | 'GPU'> = hasWebGL2 ? ['CPU', 'GPU'] : ['CPU'];
            for (const embDel of embDelegates) {
              try {
                (self as unknown as Record<string, unknown>).ModuleFactory = loaded.factory;
                embedder = await ImageEmbedder.createFromOptions(
                  {
                    wasmLoaderPath: '',
                    wasmBinaryPath: loaded.wasmBlobUrl,
                  },
                  {
                    baseOptions: {
                      modelAssetBuffer: new Uint8Array(embedderBuffer),
                      delegate: embDel,
                    },
                    runningMode: 'IMAGE',
                    l2Normalize: true,
                    quantize: false,
                  },
                );
                break;
              } catch {
                // try next delegate
              }
            }
          }

          const warm = new OffscreenCanvas(256, 192);
          const wCtx = warm.getContext('2d');
          wCtx?.fillRect(0, 0, 256, 192);
          landmarker.detectForVideo(warm, ++lastTimestamp);
          if (embedder) {
            try {
              embedder.embed(warm);
            } catch {
              // ignore warmup error
            }
          }
          return;
        } catch (err) {
          lastErr = err;
        }
      }
    } finally {
      URL.revokeObjectURL(loaded.wasmBlobUrl);
    }
  }
  throw lastErr ?? new Error('Failed to initialize PoseLandmarker');
}

function ensureInit(appBaseUrl?: string, tier?: ModelTier): Promise<void> {
  if (appBaseUrl) savedAppBaseUrl = appBaseUrl;
  if (tier) desiredModelTier = tier;

  if (!initPromise) {
    const resolvedBase = savedAppBaseUrl || new URL('../../', self.location.href).href;
    const targetTier = desiredModelTier;
    initPromise = initLandmarker(resolvedBase, targetTier)
      .then(() => {
        self.postMessage({
          type: 'ready',
          backend: activeDelegate === 'GPU' ? 'worker-gpu' : 'worker-cpu',
          modelTier: activeModelTier,
          embedderReady: !!embedder,
        });
      })
      .catch((err) => {
        initPromise = null;
        self.postMessage({ type: 'error', message: String(err) });
      });
  }
  return initPromise;
}

async function switchModelTier(tier: ModelTier): Promise<void> {
  desiredModelTier = tier;
  if (landmarker && activeModelTier === tier) {
    self.postMessage({
      type: 'ready',
      backend: activeDelegate === 'GPU' ? 'worker-gpu' : 'worker-cpu',
      modelTier: activeModelTier,
      embedderReady: !!embedder,
    });
    return;
  }
  initPromise = null;
  await ensureInit(savedAppBaseUrl, tier);
}

function stopDirectStream(): void {
  streamGeneration++;
  if (activeReader) {
    activeReader.cancel().catch(() => {});
    activeReader = null;
  }
}

function computeMinIntervalMs(): number {
  if (activeDelegate === 'CPU') return 52;
  if (avgInferMs < 18) return 31;
  if (avgInferMs < 28) return 39;
  return 50;
}

function getInputMaxWidth(): number {
  if (configuredNumPoses >= 2) return activeModelTier === 'full' ? 448 : 352;
  return activeModelTier === 'full' ? 384 : 288;
}

function runCropEmbed(
  source: CanvasImageSource,
  crop: CropRect | null,
): Float32Array | null {
  if (!embedder || !crop) return null;
  if (!cropCanvas) {
    cropCanvas = new OffscreenCanvas(160, 160);
    cropCtx = cropCanvas.getContext('2d', { alpha: false });
  }
  if (!cropCtx) return null;
  cropCtx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, 160, 160);
  try {
    const res = embedder.embed(cropCanvas);
    const vec = res.embeddings?.[0]?.floatEmbedding;
    return vec && vec.length > 0 ? new Float32Array(vec) : null;
  } catch {
    return null;
  }
}

function extractLabPixels(source: CanvasImageSource): { data: Uint8ClampedArray; w: number; h: number } | null {
  const lw = 128;
  const lh = 96;
  if (!labCanvas) {
    labCanvas = new OffscreenCanvas(lw, lh);
    labCtx = labCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!labCtx) return null;
  labCtx.drawImage(source, 0, 0, lw, lh);
  return { data: labCtx.getImageData(0, 0, lw, lh).data, w: lw, h: lh };
}

function extractCandidateSample(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  labFrame: { data: Uint8ClampedArray; w: number; h: number } | null,
  lm: NormalizedLandmark[],
  runCnn: boolean,
): DeepIdentitySample | null {
  const ls = lm[11];
  const rs = lm[12];
  if (!ls || !rs || (ls.visibility ?? 1) < 0.38 || (rs.visibility ?? 1) < 0.38) return null;
  const center = { x: (ls.x + rs.x) / 2, y: (ls.y + rs.y) / 2 };
  const shoulderW = Math.hypot(ls.x - rs.x, ls.y - rs.y);
  if (shoulderW < 0.03) return null;

  const crops = computePersonCrops(lm, srcW, srcH);
  const torsoLab =
    labFrame && crops.torsoNorm
      ? extractTorsoLabGrid(labFrame.data, labFrame.w, labFrame.h, crops.torsoNorm)
      : null;

  return {
    faceEmb: runCnn ? runCropEmbed(source, crops.face) : null,
    bodyEmb: runCnn ? runCropEmbed(source, crops.body) : null,
    torsoLab,
    center,
    shoulderW,
  };
}

/** Processes PoseLandmarker output through the silent always-on Deep CNN Player Lock. */
function processAndPostPoses(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  poses: NormalizedLandmark[][],
  worldPoses: NormalizedLandmark[][],
  captureNowMs: number,
  dtInfer: number,
): void {
  if (!lockEnabled) {
    self.postMessage({
      type: 'pose',
      time: captureNowMs,
      inferMs: dtInfer,
      modelTier: activeModelTier,
      poses,
      worldPoses,
      ignoredPoses: [],
      lockActive: false,
    });
    return;
  }

  // Enrollment during calibration (accumulates up to 4 frozen keyframes of Zhang San!)
  if (enrollRequested && poses.length > 0 && (enrollReplace || captureNowMs - lastEnrollMs >= 200)) {
    const labFrame = extractLabPixels(source);
    // Pick person closest to horizontal center during calibration
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < poses.length; i++) {
      const ls = poses[i][11];
      const rs = poses[i][12];
      if (!ls || !rs) continue;
      const d = Math.abs((ls.x + rs.x) / 2 - 0.5);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const sample = extractCandidateSample(source, srcW, srcH, labFrame, poses[bestIdx], true);
    if (sample && (sample.faceEmb || sample.bodyEmb || sample.torsoLab)) {
      lockMatcher.enroll(sample, enrollReplace);
      lastEnrollMs = captureNowMs;
      enrollReplace = false;
      if (lockMatcher.gallerySize >= 4) enrollRequested = false;
    }
    self.postMessage({
      type: 'pose',
      time: captureNowMs,
      inferMs: dtInfer,
      modelTier: activeModelTier,
      poses: [poses[bestIdx]],
      worldPoses: [worldPoses[bestIdx] ?? []],
      ignoredPoses: poses.filter((_, i) => i !== bestIdx),
      lockActive: false,
    });
    return;
  }

  // If lock not yet activated (e.g. still calibrating without active enroll tick), pass centered pose
  if (!lockMatcher.isLocked) {
    self.postMessage({
      type: 'pose',
      time: captureNowMs,
      inferMs: dtInfer,
      modelTier: activeModelTier,
      poses: poses.slice(0, 1),
      worldPoses: worldPoses.slice(0, 1),
      ignoredPoses: poses.slice(1),
      lockActive: false,
    });
    return;
  }

  // Locked mode active! Filter 0..N poses strictly against Zhang San's frozen MobileNetV3 gallery!
  if (poses.length === 0) {
    lockMatcher.match([], captureNowMs);
    self.postMessage({
      type: 'pose',
      time: captureNowMs,
      inferMs: dtInfer,
      modelTier: activeModelTier,
      poses: [],
      worldPoses: [],
      ignoredPoses: [],
      lockActive: true,
    });
    return;
  }

  const labFrame = extractLabPixels(source);

  // Fast continuity cache (<220ms, 1 person, tiny motion & tiny color shift -> skip CNN for 4 frames)
  if (poses.length === 1) {
    const quick = extractCandidateSample(source, srcW, srcH, labFrame, poses[0], false);
    if (quick && lockMatcher.canUseFastCache(1, quick.center, quick.shoulderW, quick.torsoLab, captureNowMs)) {
      lockMatcher.fastCacheHit(quick.center, quick.shoulderW);
      self.postMessage({
        type: 'pose',
        time: captureNowMs,
        inferMs: dtInfer,
        modelTier: activeModelTier,
        poses: [poses[0]],
        worldPoses: [worldPoses[0] ?? []],
        ignoredPoses: [],
        lockActive: true,
      });
      return;
    }
  }

  // Full MobileNetV3 Deep CNN + CIE-Lab verification on EVERY candidate!
  const samples = poses.map((lm) => extractCandidateSample(source, srcW, srcH, labFrame, lm, true));
  const res = lockMatcher.match(samples, captureNowMs);

  const matchedPoses = res.matchedIdx >= 0 ? [poses[res.matchedIdx]] : [];
  const matchedWorld = res.matchedIdx >= 0 ? [worldPoses[res.matchedIdx] ?? []] : [];
  const ignoredPoses = res.ignoredIndices.map((i) => poses[i]);

  self.postMessage({
    type: 'pose',
    time: captureNowMs,
    inferMs: dtInfer,
    modelTier: activeModelTier,
    poses: matchedPoses,
    worldPoses: matchedWorld,
    ignoredPoses,
    lockActive: true,
  });
}

async function pumpDirectStream(
  readable: ReadableStream<VideoFrame>,
  originDeltaMs: number,
): Promise<void> {
  stopDirectStream();
  const gen = streamGeneration;
  const reader = readable.getReader();
  activeReader = reader;

  await ensureInit();
  if (gen !== streamGeneration || !landmarker) {
    reader.cancel().catch(() => {});
    return;
  }

  self.postMessage({
    type: 'direct-started',
    backend: activeDelegate === 'GPU' ? 'direct-gpu' : 'worker-cpu',
    modelTier: activeModelTier,
  });

  try {
    let lastInferMs = 0;
    while (gen === streamGeneration) {
      const { value: frame, done } = await reader.read();
      if (done || !frame) break;

      const nowLocal = performance.now();
      const minInterval = computeMinIntervalMs();
      if (nowLocal - lastInferMs < minInterval) {
        frame.close();
        continue;
      }
      lastInferMs = nowLocal;

      const captureNowMs = nowLocal + originDeltaMs;
      try {
        if (gen !== streamGeneration || !landmarker) break;
        lastTimestamp = Math.max(lastTimestamp + 1, Math.round(nowLocal));

        const maxW = getInputMaxWidth();
        const fw = frame.displayWidth || frame.codedWidth || 384;
        const fh = frame.displayHeight || frame.codedHeight || 288;
        const tw = fw > maxW + 48 ? maxW : fw;
        const th = Math.max(144, Math.round((fh / Math.max(1, fw)) * tw));

        if (!frameCanvas || frameCanvas.width !== tw || frameCanvas.height !== th) {
          frameCanvas = new OffscreenCanvas(tw, th);
          frameCtx = frameCanvas.getContext('2d', { alpha: false });
        }
        frameCtx?.drawImage(frame as unknown as CanvasImageSource, 0, 0, tw, th);

        const t0 = performance.now();
        const result = landmarker.detectForVideo(frameCanvas, lastTimestamp);
        const dtInfer = performance.now() - t0;
        avgInferMs = avgInferMs * 0.8 + dtInfer * 0.2;

        processAndPostPoses(
          frameCanvas,
          tw,
          th,
          result.landmarks ?? [],
          result.worldLandmarks ?? [],
          captureNowMs,
          dtInfer,
        );
      } catch {
        self.postMessage({ type: 'direct-failed' });
        break;
      } finally {
        frame.close();
      }
    }
  } finally {
    if (activeReader === reader) activeReader = null;
    reader.cancel().catch(() => {});
  }
}

self.onmessage = async (event: MessageEvent) => {
  const data = event.data;
  if (!data) return;

  if (data.type === 'init') {
    const tier: ModelTier = data.modelTier === 'lite' ? 'lite' : 'full';
    void ensureInit(typeof data.appBaseUrl === 'string' ? data.appBaseUrl : undefined, tier);
    return;
  }

  if (data.type === 'set-model-tier') {
    const tier: ModelTier = data.modelTier === 'lite' ? 'lite' : 'full';
    void switchModelTier(tier);
    return;
  }

  if (data.type === 'set-num-poses') {
    const raw = Number(data.numPoses) || 2;
    const nextNum = Math.max(1, Math.min(3, Math.round(raw)));
    if (nextNum !== configuredNumPoses) {
      configuredNumPoses = nextNum;
      await ensureInit();
      if (landmarker) {
        await landmarker.setOptions({ numPoses: configuredNumPoses });
      }
    }
    return;
  }

  if (data.type === 'lock-config') {
    lockEnabled = Boolean(data.enabled);
    if (!lockEnabled) {
      lockMatcher.reset();
      enrollRequested = false;
    }
    return;
  }

  if (data.type === 'lock-reset') {
    lockMatcher.reset();
    enrollRequested = false;
    enrollReplace = false;
    lastEnrollMs = 0;
    return;
  }

  if (data.type === 'lock-enroll') {
    enrollRequested = true;
    enrollReplace = Boolean(data.replace);
    return;
  }

  if (data.type === 'lock-activate') {
    enrollRequested = false;
    // If calibration finished via force-start before gallery filled, snapshot current frame immediately!
    if (lockMatcher.gallerySize === 0 && frameCanvas && landmarker) {
      try {
        lastTimestamp = Math.max(lastTimestamp + 1, Math.round(performance.now()));
        const res = landmarker.detectForVideo(frameCanvas, lastTimestamp);
        const lm = res.landmarks?.[0];
        if (lm) {
          const lab = extractLabPixels(frameCanvas);
          const sample = extractCandidateSample(frameCanvas, frameCanvas.width, frameCanvas.height, lab, lm, true);
          if (sample) lockMatcher.enroll(sample, true);
        }
      } catch {
        // ignore
      }
    }
    lockMatcher.activate(performance.now());
    return;
  }

  if (data.type === 'stream') {
    const readable = data.readable as ReadableStream<VideoFrame>;
    const mainOrigin = data.mainTimeOrigin as number;
    const originDeltaMs = performance.timeOrigin - mainOrigin;
    void pumpDirectStream(readable, originDeltaMs);
    return;
  }

  if (data.type === 'stop-stream') {
    stopDirectStream();
    return;
  }

  if (data.type === 'frame') {
    const bitmap = data.bitmap as ImageBitmap;
    const time = data.time as number;
    try {
      await ensureInit();
      if (!landmarker) {
        bitmap.close();
        return;
      }
      if (!frameCanvas || frameCanvas.width !== bitmap.width || frameCanvas.height !== bitmap.height) {
        frameCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        frameCtx = frameCanvas.getContext('2d', { alpha: false });
      }
      frameCtx?.drawImage(bitmap, 0, 0);
      bitmap.close();

      lastTimestamp = Math.max(lastTimestamp + 1, Math.round(time));
      const t0 = performance.now();
      const result = landmarker.detectForVideo(frameCanvas, lastTimestamp);
      const dtInfer = performance.now() - t0;
      avgInferMs = avgInferMs * 0.8 + dtInfer * 0.2;

      processAndPostPoses(
        frameCanvas,
        frameCanvas.width,
        frameCanvas.height,
        result.landmarks ?? [],
        result.worldLandmarks ?? [],
        time,
        dtInfer,
      );
    } catch (err) {
      try {
        bitmap.close();
      } catch {
        // ignore
      }
      self.postMessage({ type: 'error', message: String(err) });
    }
  }
};
