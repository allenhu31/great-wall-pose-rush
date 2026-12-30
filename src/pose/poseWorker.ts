/// <reference lib="webworker" />
import { PoseLandmarker } from '@mediapipe/tasks-vision';

const CDN_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const CDN_WASM_BASE =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm';
const CACHE_NAME = 'gw-pose-mediapipe-v1';

let landmarker: PoseLandmarker | null = null;
let initPromise: Promise<void> | null = null;
let lastTimestamp = 0;
let activeDelegate: 'GPU' | 'CPU' = 'GPU';
let configuredNumPoses = 1;
let fallbackCanvas: OffscreenCanvas | null = null;
let fallbackCtx: OffscreenCanvasRenderingContext2D | null = null;
let activeReader: ReadableStreamDefaultReader<VideoFrame> | null = null;
let streamGeneration = 0;

/**
 * Persistent Cache API fetch: stores large WASM (10.6MB) & AI model (5.5MB) on local SSD
 * so subsequent loads & hard reloads on macOS/Safari take ~30ms instead of re-downloading!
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
    // Fallback to plain fetch if Cache API is unavailable (e.g. private browsing)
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
      return new Uint8Array(await resp.arrayBuffer());
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Failed to load PoseLandmarker model');
}

async function initLandmarker(appBaseUrl: string): Promise<void> {
  const cleanBase = appBaseUrl.replace(/\/+$/, '');
  const localWasmBase = `${cleanBase}/mediapipe/wasm`;
  const localModelUrl = `${cleanBase}/mediapipe/pose_landmarker_lite.task`;

  const hasWebGL2 = (() => {
    try {
      return !!new OffscreenCanvas(1, 1).getContext('webgl2');
    } catch {
      return false;
    }
  })();

  const bases = [localWasmBase, CDN_WASM_BASE];
  const delegates: Array<'GPU' | 'CPU'> = hasWebGL2 ? ['GPU', 'CPU'] : ['CPU'];

  // Fetch model buffer in parallel with WASM bundle so both are loaded once & cached locally!
  const modelPromise = loadModelBuffer([localModelUrl, CDN_MODEL_URL]);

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

    try {
      for (const delegate of delegates) {
        try {
          (self as unknown as Record<string, unknown>).ModuleFactory = loaded.factory;
          // Pass a fresh view/copy because TFLite may transfer/consume the buffer on init
          const bufCopy = new Uint8Array(modelBuffer);
          landmarker = await PoseLandmarker.createFromOptions(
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
              minPoseDetectionConfidence: 0.5,
              minPosePresenceConfidence: 0.5,
              minTrackingConfidence: 0.5,
            },
          );
          activeDelegate = delegate;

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

function ensureInit(appBaseUrl?: string): Promise<void> {
  if (!initPromise) {
    const resolvedBase = appBaseUrl || new URL('../../', self.location.href).href;
    initPromise = initLandmarker(resolvedBase)
      .then(() => {
        self.postMessage({
          type: 'ready',
          backend: activeDelegate === 'GPU' ? 'worker-gpu' : 'worker-cpu',
        });
      })
      .catch((err) => {
        initPromise = null;
        self.postMessage({ type: 'error', message: String(err) });
      });
  }
  return initPromise;
}

function stopDirectStream(): void {
  streamGeneration++;
  if (activeReader) {
    activeReader.cancel().catch(() => {});
    activeReader = null;
  }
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
  });

  try {
    let lastInferMs = 0;
    while (gen === streamGeneration) {
      const { value: frame, done } = await reader.read();
      if (done || !frame) break;

      const nowLocal = performance.now();
      // Pace MediaPipe inference (~21fps GPU / ~18fps CPU) so integrated GPUs never stall Three.js 60fps!
      const minInterval = activeDelegate === 'CPU' ? 54 : 46;
      if (nowLocal - lastInferMs < minInterval) {
        frame.close();
        continue;
      }
      lastInferMs = nowLocal;

      const captureNowMs = nowLocal + originDeltaMs;
      try {
        if (gen !== streamGeneration || !landmarker) break;
        lastTimestamp = Math.max(lastTimestamp + 1, Math.round(nowLocal));

        const maxW = configuredNumPoses === 2 ? 384 : 256;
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

        const result = landmarker.detectForVideo(source, lastTimestamp);
        self.postMessage({
          type: 'pose',
          time: captureNowMs,
          poses: result.landmarks ?? [],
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
    void ensureInit(typeof data.appBaseUrl === 'string' ? data.appBaseUrl : undefined);
    return;
  }

  if (data.type === 'set-num-poses') {
    const nextNum = data.numPoses === 2 ? 2 : 1;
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
      const result = landmarker.detectForVideo(fallbackCanvas, lastTimestamp);
      self.postMessage({
        type: 'pose',
        time,
        poses: result.landmarks ?? [],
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
