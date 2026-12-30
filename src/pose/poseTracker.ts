import type { NormalizedLandmark, PlayerCount } from '../types';

export type MultiPoseCallback = (poses: NormalizedLandmark[][], nowMs: number) => void;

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
  private activeNumPoses: PlayerCount = 1;

  backend: 'direct-gpu' | 'worker-gpu' | 'worker-cpu' | 'none' = 'none';
  fps = 0;
  latencyMs = 0;

  initWorker(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise((resolve, reject) => {
      try {
        const w = new Worker(new URL('./poseWorker.ts', import.meta.url), { type: 'module' });
        this.worker = w;
        const onFirst = (ev: MessageEvent) => {
          const data = ev.data;
          if (data?.type === 'ready') {
            this.backend = data.backend ?? 'worker-gpu';
            w.onmessage = (e) => this.handleWorkerMessage(e);
            resolve();
          } else if (data?.type === 'error') {
            reject(new Error(data.message || 'Pose worker init failed'));
          }
        };
        w.onmessage = onFirst;
        w.onerror = (err) => reject(err);
        const appBaseUrl = new URL(import.meta.env.BASE_URL, window.location.href).href;
        w.postMessage({ type: 'init', appBaseUrl });
      } catch (err) {
        reject(err);
      }
    });
    return this.readyPromise;
  }

  private handleWorkerMessage(ev: MessageEvent): void {
    const data = ev.data;
    if (data?.type === 'direct-started') {
      this.directActive = true;
      this.backend = data.backend ?? 'direct-gpu';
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

      this.poseTimestamps.push(now);
      while (this.poseTimestamps.length > 0 && now - this.poseTimestamps[0] > 1000) {
        this.poseTimestamps.shift();
      }
      this.fps = this.poseTimestamps.length;
      const poses: NormalizedLandmark[][] = Array.isArray(data.poses) ? data.poses : [];
      this.onPoses(poses, now);
    } else if (data?.type === 'error') {
      this.busy = false;
    }
  }

  async startCamera(
    videoEl: HTMLVideoElement,
    numPoses: PlayerCount,
    onPoses: MultiPoseCallback,
  ): Promise<void> {
    this.stop();
    this.video = videoEl;
    this.onPoses = onPoses;
    this.activeNumPoses = numPoses;

    const idealW = numPoses === 2 ? 480 : 320;
    const idealH = numPoses === 2 ? 360 : 240;
    const maxW = numPoses === 2 ? 640 : 480;
    const maxH = numPoses === 2 ? 480 : 360;

    const [, stream] = await Promise.all([
      this.initWorker(),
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

    this.worker?.postMessage({ type: 'set-num-poses', numPoses });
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
        // Pace fallback capture (~21fps) so Mac Safari main thread stays free for 60fps WebGL!
        if (now - this.lastTick >= 48) {
          this.lastTick = now;
          void this.sendFallbackFrame();
        }
      };
      this.vfcId = vid.requestVideoFrameCallback(onFrame);
    } else {
      const loop = (t: number) => {
        if (this.stopped || this.directActive) return;
        this.rafId = requestAnimationFrame(loop);
        if (t - this.lastTick >= 48) {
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
      // Force low-res bitmap on Mac FaceTime HD cameras (which often ignore ideal constraints and output 720p/1080p!)
      const targetW = this.activeNumPoses === 2 ? 384 : 256;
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
