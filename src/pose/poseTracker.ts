import type { NormalizedLandmark, PoseModelTier } from '../types';

export type MultiPoseCallback = (
  poses: NormalizedLandmark[][],
  worldPoses: NormalizedLandmark[][],
  ignoredPoses: NormalizedLandmark[][],
  nowMs: number,
) => void;

type MediaStreamTrackProcessorCtor = new (init: {
  track: MediaStreamTrack;
  maxBufferSize?: number;
}) => { readable: ReadableStream<VideoFrame> };

export class PoseTracker {
  private worker: Worker | null = null;
  private stream: MediaStream | null = null;
  private workerTrack: MediaStreamTrack | null = null;
  private video: HTMLVideoElement | null = null;
  private onPoses: MultiPoseCallback = () => {};
  private busy = false;
  private stopped = true;
  private directActive = false;
  private rafId = 0;
  private vfcId = 0;
  private lastTick = 0;
  private readyPromise: Promise<void> | null = null;
  private poseTimestamps: number[] = [];
  private activeNumPoses = 2;
  private desiredTier: PoseModelTier = 'full';
  private lockEnabled = true;

  backend: 'direct-gpu' | 'worker-gpu' | 'worker-cpu' | 'none' = 'none';
  modelTier: PoseModelTier = 'full';
  fps = 0;
  latencyMs = 0;

  initWorker(tier?: PoseModelTier): Promise<void> {
    if (tier) this.desiredTier = tier;
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise((resolve, reject) => {
      try {
        const w = new Worker(new URL('./poseWorker.ts', import.meta.url), { type: 'module' });
        this.worker = w;
        const onFirst = (ev: MessageEvent) => {
          const data = ev.data;
          if (data?.type === 'ready') {
            this.backend = data.backend ?? 'worker-gpu';
            this.modelTier = data.modelTier === 'lite' ? 'lite' : 'full';
            w.onmessage = (e) => this.handleWorkerMessage(e);
            resolve();
          } else if (data?.type === 'error') {
            reject(new Error(data.message || 'Pose worker init failed'));
          }
        };
        w.onmessage = onFirst;
        w.onerror = (err) => reject(err);
        const appBaseUrl = new URL(import.meta.env.BASE_URL, window.location.href).href;
        w.postMessage({ type: 'init', appBaseUrl, modelTier: this.desiredTier });
      } catch (err) {
        reject(err);
      }
    });
    return this.readyPromise;
  }

  setModelTier(tier: PoseModelTier): void {
    this.desiredTier = tier;
    if (this.worker) {
      this.worker.postMessage({ type: 'set-model-tier', modelTier: tier });
    }
  }

  setNumPoses(numPoses: number): void {
    const clamped = Math.max(1, Math.min(3, Math.round(numPoses)));
    this.activeNumPoses = clamped;
    if (this.worker) {
      this.worker.postMessage({ type: 'set-num-poses', numPoses: clamped });
    }
  }

  configureLock(enabled: boolean): void {
    this.lockEnabled = enabled;
    this.worker?.postMessage({ type: 'lock-config', enabled });
  }

  resetLock(): void {
    this.worker?.postMessage({ type: 'lock-reset' });
  }

  enrollLock(replace = false): void {
    this.worker?.postMessage({ type: 'lock-enroll', replace });
  }

  activateLock(): void {
    this.worker?.postMessage({ type: 'lock-activate' });
  }

  private handleWorkerMessage(ev: MessageEvent): void {
    const data = ev.data;
    if (data?.type === 'ready') {
      this.backend = data.backend ?? this.backend;
      if (data.modelTier === 'full' || data.modelTier === 'lite') {
        this.modelTier = data.modelTier;
      }
      return;
    }
    if (data?.type === 'direct-started') {
      this.directActive = true;
      this.backend = data.backend ?? 'direct-gpu';
      if (data.modelTier === 'full' || data.modelTier === 'lite') {
        this.modelTier = data.modelTier;
      }
      return;
    }
    if (data?.type === 'direct-failed') {
      this.directActive = false;
      if (!this.stopped) this.startFallbackPump();
      return;
    }
    if (data?.type === 'pose') {
      this.busy = false;
      if (this.stopped) return;
      const now = performance.now();
      const sentAt = typeof data.time === 'number' ? data.time : now;
      const rawLat = Math.max(0, Math.min(250, now - sentAt));
      this.latencyMs = this.latencyMs ? this.latencyMs * 0.75 + rawLat * 0.25 : rawLat;
      if (data.modelTier === 'full' || data.modelTier === 'lite') {
        this.modelTier = data.modelTier;
      }

      this.poseTimestamps.push(now);
      while (this.poseTimestamps.length > 0 && now - this.poseTimestamps[0] > 1000) {
        this.poseTimestamps.shift();
      }
      this.fps = this.poseTimestamps.length;
      const poses: NormalizedLandmark[][] = Array.isArray(data.poses) ? data.poses : [];
      const worldPoses: NormalizedLandmark[][] = Array.isArray(data.worldPoses) ? data.worldPoses : [];
      const ignoredPoses: NormalizedLandmark[][] = Array.isArray(data.ignoredPoses) ? data.ignoredPoses : [];
      this.onPoses(poses, worldPoses, ignoredPoses, now);
    } else if (data?.type === 'error') {
      this.busy = false;
    }
  }

  async startCamera(
    videoEl: HTMLVideoElement,
    numPoses: number,
    onPoses: MultiPoseCallback,
    tier?: PoseModelTier,
  ): Promise<void> {
    this.stop();
    this.video = videoEl;
    this.onPoses = onPoses;
    this.activeNumPoses = Math.max(1, Math.min(3, Math.round(numPoses)));
    if (tier) {
      this.desiredTier = tier;
      if (this.worker) this.worker.postMessage({ type: 'set-model-tier', modelTier: tier });
    }

    // Higher crisp capture resolution (480x360 for 1P, 640x480 for multi-person tracking)
    const idealW = this.activeNumPoses >= 2 ? 640 : 480;
    const idealH = this.activeNumPoses >= 2 ? 480 : 360;
    const maxW = 640;
    const maxH = 480;

    const [, stream] = await Promise.all([
      this.initWorker(this.desiredTier),
      navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: idealW, max: maxW },
          height: { ideal: idealH, max: maxH },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: false,
      }),
    ]);

    this.worker?.postMessage({ type: 'set-num-poses', numPoses: this.activeNumPoses });
    this.worker?.postMessage({ type: 'lock-config', enabled: this.lockEnabled });
    this.worker?.postMessage({ type: 'lock-reset' });
    this.stream = stream;
    videoEl.srcObject = stream;
    videoEl.muted = true;
    videoEl.playsInline = true;
    await videoEl.play();

    this.stopped = false;
    this.busy = false;
    this.directActive = false;

    const Processor = (
      globalThis as unknown as { MediaStreamTrackProcessor?: MediaStreamTrackProcessorCtor }
    ).MediaStreamTrackProcessor;
    const rawTrack = stream.getVideoTracks()[0];

    if (Processor && rawTrack && this.worker) {
      try {
        const clonedTrack = rawTrack.clone();
        this.workerTrack = clonedTrack;
        const processor = new Processor({ track: clonedTrack, maxBufferSize: 1 });
        const readable = processor.readable;
        this.worker.postMessage(
          { type: 'stream', readable, mainTimeOrigin: performance.timeOrigin },
          [readable as unknown as Transferable],
        );
        this.directActive = true;
        return;
      } catch {
        this.workerTrack?.stop();
        this.workerTrack = null;
        this.directActive = false;
      }
    }

    this.startFallbackPump();
  }

  private getFallbackIntervalMs(): number {
    if (this.backend === 'worker-cpu') return 50;
    return this.latencyMs > 0 && this.latencyMs < 20 ? 32 : 42;
  }

  private startFallbackPump(): void {
    const videoEl = this.video;
    if (!videoEl || this.stopped) return;
    const vid = videoEl as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };

    if (typeof vid.requestVideoFrameCallback === 'function') {
      const onFrame = (now: number) => {
        if (this.stopped || this.directActive) return;
        this.vfcId = vid.requestVideoFrameCallback!(onFrame);
        if (now - this.lastTick >= this.getFallbackIntervalMs()) {
          this.lastTick = now;
          void this.sendFallbackFrame();
        }
      };
      this.vfcId = vid.requestVideoFrameCallback(onFrame);
    } else {
      const loop = (t: number) => {
        if (this.stopped || this.directActive) return;
        this.rafId = requestAnimationFrame(loop);
        if (t - this.lastTick >= this.getFallbackIntervalMs()) {
          this.lastTick = t;
          void this.sendFallbackFrame();
        }
      };
      this.rafId = requestAnimationFrame(loop);
    }
  }

  private async sendFallbackFrame(): Promise<void> {
    if (this.stopped || this.directActive || this.busy || !this.video || !this.worker) return;
    if (this.video.readyState < 2 || !this.video.videoWidth) return;

    this.busy = true;
    const now = performance.now();
    try {
      const targetW =
        this.activeNumPoses >= 2
          ? this.modelTier === 'full'
            ? 448
            : 352
          : this.modelTier === 'full'
            ? 384
            : 288;
      const targetH = Math.max(
        144,
        Math.round((this.video.videoHeight / Math.max(1, this.video.videoWidth)) * targetW),
      );
      const bitmap =
        this.video.videoWidth > targetW + 64
          ? await createImageBitmap(this.video, {
              resizeWidth: targetW,
              resizeHeight: targetH,
              resizeQuality: 'low',
            })
          : await createImageBitmap(this.video);
      if (this.stopped || !this.worker) {
        bitmap.close();
        this.busy = false;
        return;
      }
      this.worker.postMessage({ type: 'frame', bitmap, time: now }, [bitmap]);
    } catch {
      this.busy = false;
    }
  }

  stop(): void {
    this.stopped = true;
    this.busy = false;
    this.directActive = false;
    this.worker?.postMessage({ type: 'stop-stream' });

    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    const vid = this.video as (HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }) | null;
    if (this.vfcId && vid?.cancelVideoFrameCallback) {
      vid.cancelVideoFrameCallback(this.vfcId);
      this.vfcId = 0;
    }
    if (this.workerTrack) {
      this.workerTrack.stop();
      this.workerTrack = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
    }
    this.poseTimestamps = [];
    this.fps = 0;
    this.latencyMs = 0;
  }

  dispose(): void {
    this.stop();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.readyPromise = null;
  }
}
