/// <reference lib="webworker" />
import { PoseLandmarker } from '@mediapipe/tasks-vision';

type ModelTier = 'full' | 'lite';

const CDN_MODELS: Record<ModelTier, string> = {
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
};
const CDN_WASM_BASE =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const CACHE_NAME = 'gw-pose-mediapipe-v2';

let landmarker: PoseLandmarker | null = null;
let initPromise: Promise<void> | null = null;
let lastTimestamp = 0;
let activeDelegate: 'GPU' | 'CPU' = 'GPU';
let activeModelTier: ModelTier = 'full';
let desiredModelTier: ModelTier = 'full';
let savedAppBaseUrl = '';
let configuredNumPoses = 1;
let fallbackCanvas: OffscreenCanvas | null = null;
let fallbackCtx: OffscreenCanvasRenderingContext2D | null = null;
let activeReader: ReadableStreamDefaultReader<VideoFrame> | null = null;
let streamGeneration = 0;
let avgInferMs = 16;

/**
 * Persistent Cache API fetch: stores WASM (~10.6MB) & AI models (Full 9.4MB / Lite 5.8MB)
 * on local SSD so subsequent visits & reloads load in ~30ms.
 */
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
    // Fallback to plain fetch if Cache API is unavailable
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

async function loadModelBuffer(urls: string[]): Promise<Uint8Array> {
  let lastErr: unknown;
  for (const url of urls) {
    try {
      const resp = await cachedFetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${url}`);
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (buf.byteLength < 1_000_000) throw new Error(`Invalid model size ${buf.byteLength}`);
      return buf;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Failed to load PoseLandmarker model');
}

async function initLandmarker(appBaseUrl: string, tier: ModelTier): Promise<void> {
  const cleanBase = appBaseUrl.replace(/\/+$/, '');
  const localWasmBase = `${cleanBase}/mediapipe/wasm`;
  const fileName = tier === 'full' ? 'pose_landmarker_full.task' : 'pose_landmarker_lite.task';
  const localModelUrl = `${cleanBase}/mediapipe/${fileName}`;
  const fallbackLiteLocal = `${cleanBase}/mediapipe/pose_landmarker_lite.task`;

  const hasWebGL2 = (() => {
    try {
      return !!new OffscreenCanvas(1, 1).getContext('webgl2');
    } catch {
      return false;
    }
  })();

  const bases = [localWasmBase, CDN_WASM_BASE];
  const delegates: Array<'GPU' | 'CPU'> = hasWebGL2 ? ['GPU', 'CPU'] : ['CPU'];

  // Prefer self-hosted requested tier -> CDN requested tier -> self-hosted lite fallback
  const modelUrls =
    tier === 'full'
      ? [localModelUrl, CDN_MODELS.full, fallbackLiteLocal, CDN_MODELS.lite]
      : [localModelUrl, CDN_MODELS.lite];

  const modelPromise = loadModelBuffer(modelUrls);

  let lastErr: unknown;
  for (const wasmBase of bases) {
    let loaded: { factory: unknown; wasmBlobUrl: string };
    let modelBuffer: Uint8Array;
    try {
      [loaded, modelBuffer] = await Promise.all([loadWasmBundle(wasmBase), modelPromise]);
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

          // Dispose previous landmarker cleanly if switching model tier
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

          const warm = new OffscreenCanvas(256, 192);
          const wCtx = warm.getContext('2d');
          wCtx?.fillRect(0, 0, 256, 192);
          landmarker.detectForVideo(warm, ++lastTimestamp);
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

/**
 * Adaptive frame pacing:
 * - Fast GPUs (<18ms infer) run at full ~30fps (31ms interval) for ultra-snappy response!
 * - Mid GPUs (18-28ms) run at ~25fps (39ms interval).
 * - Slower GPUs / CPU delegate throttle gently to ~19fps (52ms) so WebGL stays 60fps.
 */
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
        let source: TexImageSource = frame as unknown as TexImageSource;
        const fw = frame.displayWidth || frame.codedWidth || 0;
        const fh = frame.displayHeight || frame.codedHeight || 0;
        if (fw > maxW + 48 && fh > 0) {
          const tw = maxW;
          const th = Math.max(144, Math.round((fh / fw) * tw));
          if (!fallbackCanvas || fallbackCanvas.width !== tw || fallbackCanvas.height !== th) {
            fallbackCanvas = new OffscreenCanvas(tw, th);
            fallbackCtx = fallbackCanvas.getContext('2d', { alpha: false });
          }
          fallbackCtx?.drawImage(frame as unknown as CanvasImageSource, 0, 0, tw, th);
          source = fallbackCanvas;
        }

        const t0 = performance.now();
        const result = landmarker.detectForVideo(source, lastTimestamp);
        const dtInfer = performance.now() - t0;
        avgInferMs = avgInferMs * 0.8 + dtInfer * 0.2;

        self.postMessage({
          type: 'pose',
          time: captureNowMs,
          inferMs: dtInfer,
          modelTier: activeModelTier,
          poses: result.landmarks ?? [],
          worldPoses: result.worldLandmarks ?? [],
        });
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
    const raw = Number(data.numPoses) || 1;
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
      if (
        !fallbackCanvas ||
        fallbackCanvas.width !== bitmap.width ||
        fallbackCanvas.height !== bitmap.height
      ) {
        fallbackCanvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        fallbackCtx = fallbackCanvas.getContext('2d', { alpha: false });
      }
      fallbackCtx?.drawImage(bitmap, 0, 0);
      bitmap.close();

      lastTimestamp = Math.max(lastTimestamp + 1, Math.round(time));
      const t0 = performance.now();
      const result = landmarker.detectForVideo(fallbackCanvas, lastTimestamp);
      const dtInfer = performance.now() - t0;
      avgInferMs = avgInferMs * 0.8 + dtInfer * 0.2;

      self.postMessage({
        type: 'pose',
        time,
        inferMs: dtInfer,
        modelTier: activeModelTier,
        poses: result.landmarks ?? [],
        worldPoses: result.worldLandmarks ?? [],
      });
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
