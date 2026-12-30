/** Chinese pentatonic & festive drum/bell Web Audio API procedural SFX synthesizer. */
export class GreatWallAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  muted = false;
  private readonly sfxBoost = 2.1;

  private ensure(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AC) {
        this.ctx = new AC();
        const gain = this.ctx.createGain();
        gain.gain.value = this.sfxBoost;
        const comp = this.ctx.createDynamicsCompressor();
        comp.threshold.value = -8;
        comp.knee.value = 12;
        comp.ratio.value = 4;
        comp.attack.value = 0.004;
        comp.release.value = 0.12;
        gain.connect(comp);
        comp.connect(this.ctx.destination);
        this.masterGain = gain;
      }
    }
    if (this.ctx?.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock(): void {
    this.ensure();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  private tone(
    f0: number,
    f1: number,
    dur: number,
    type: OscillatorType = 'triangle',
    gainPeak = 0.14,
    delay = 0,
  ): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, now);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(this.masterGain ?? ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  /** Crisp golden temple bell when Perfect hold locks in! */
  playPerfectBell(): void {
    this.tone(880, 885, 0.24, 'sine', 0.15);
    this.tone(1318.5, 1320, 0.28, 'triangle', 0.1, 0.04);
    this.tone(1760, 1760, 0.35, 'sine', 0.07, 0.08);
  }

  /** Subtle crisp magnetic snap-click when a limb or full pose clicks into the wall silhouette! */
  playMagnetSnap(fullPose = false): void {
    if (fullPose) {
      this.tone(587.33, 880, 0.09, 'sine', 0.11);
      this.tone(880, 1174.66, 0.11, 'triangle', 0.08, 0.03);
    } else {
      this.tone(523.25, 783.99, 0.065, 'sine', 0.065);
    }
  }

  /** Pass through wall chime (tiered by Good / Great / Perfect). */
  playPass(grade: 0 | 1 | 2): void {
    const notes =
      grade === 2
        ? [523.25, 659.25, 783.99, 1046.5]
        : grade === 1
          ? [523.25, 659.25, 783.99]
          : [440, 587.33];
    notes.forEach((n, i) => this.tone(n, n * 1.01, 0.16, 'triangle', 0.13, i * 0.05));
  }

  /** Ascending magnetic suction whoosh-zip as a parachute star flies toward your palm! */
  playStarMagnetPull(): void {
    this.tone(330, 880, 0.14, 'sine', 0.1);
    this.tone(520, 1240, 0.12, 'triangle', 0.06, 0.02);
  }

  /** Rich sparkling crystalline chime + pop when a magnetized star lands in your hand (ascending pentatonic scale!). */
  playCatchStar(count: number): void {
    const pent = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66];
    const idx = Math.max(0, Math.min(count - 1, pent.length - 1));
    const f = pent[idx];
    // Tactile palm impact pop
    this.tone(240, 115, 0.06, 'sine', 0.16);
    // Main ascending pentatonic chime + glittering octave/fifth harmonics
    this.tone(f, f * 1.02, 0.2, 'triangle', 0.18);
    this.tone(f * 1.5, f * 1.51, 0.18, 'sine', 0.11, 0.035);
    this.tone(f * 2, f * 2.02, 0.24, 'sine', 0.12, 0.065);
  }

  /** Grand golden fanfare when collecting all 6/6 airdrop stars! */
  playStarAllClear(): void {
    [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98].forEach((f, i) => {
      this.tone(f, f * 1.01, 0.28, 'triangle', 0.15, i * 0.055);
      this.tone(f * 2, f * 2, 0.22, 'sine', 0.07, i * 0.055 + 0.02);
    });
  }

  /** Wall landing thud (Chinese war drum beat!). */
  playWallThud(): void {
    this.tone(135, 52, 0.18, 'sine', 0.18);
    this.tone(90, 40, 0.22, 'triangle', 0.12);
  }

  /** Mystery wall reveal pop. */
  playPop(): void {
    this.tone(360, 820, 0.14, 'triangle', 0.14);
    this.tone(620, 1120, 0.12, 'sine', 0.08, 0.05);
  }

  /** Wall crash stumble. */
  playMiss(): void {
    this.tone(190, 68, 0.28, 'sawtooth', 0.14);
    this.tone(130, 52, 0.32, 'triangle', 0.14, 0.03);
  }

  /** Drum parade whistle/beat cue. */
  playParadeCue(): void {
    [220, 220, 330].forEach((f, i) => this.tone(f, f * 0.7, 0.14, 'triangle', 0.16, i * 0.11));
  }

  /** Countdown pips & GO gong. */
  playCountdown(go = false): void {
    if (go) {
      this.tone(523.25, 523.25, 0.12, 'triangle', 0.15);
      this.tone(783.99, 1046.5, 0.32, 'triangle', 0.16, 0.09);
    } else {
      this.tone(440, 440, 0.12, 'sine', 0.12);
    }
  }

  /** Golden Dragon finale fireworks & fanfare! */
  playFinale(): void {
    const chord = [523.25, 587.33, 659.25, 783.99, 1046.5, 1318.5];
    chord.forEach((f, i) => this.tone(f, f * 1.01, 0.38, 'triangle', 0.13, i * 0.07));
  }
}

export interface BgmTrack {
  url: string;
  title: string;
}

export const BGM_TRACKS: BgmTrack[] = [
  { url: `${import.meta.env.BASE_URL}audio/bgm-1.mp3`, title: '曲目 1 · 琵琶电音' },
  { url: `${import.meta.env.BASE_URL}audio/bgm-2.mp3`, title: '曲目 2 · 古筝二胡' },
];

/**
 * Randomized-start, round-robin cycling BGM player:
 * - Each new round picks a random starting track from BGM_TRACKS
 * - When a track finishes, automatically cycles (index + 1) % length continuously
 */
export class GreatWallBgmPlayer {
  private audio: HTMLAudioElement | null = null;
  private currentIndex = 0;
  private muted = false;
  private ducked = false;
  private active = false;
  private readonly baseVolume = 0.24;
  private onTrackChange?: (index: number, track: BgmTrack) => void;

  constructor(onTrackChange?: (index: number, track: BgmTrack) => void) {
    this.onTrackChange = onTrackChange;
    if (typeof window !== 'undefined') {
      this.currentIndex = Math.floor(Math.random() * BGM_TRACKS.length);
      const el = new Audio();
      el.preload = 'auto';
      el.volume = this.baseVolume;
      el.addEventListener('ended', () => {
        if (!this.active) return;
        this.playIndex((this.currentIndex + 1) % BGM_TRACKS.length);
      });
      this.audio = el;
    }
  }

  getCurrentIndex(): number {
    return this.currentIndex;
  }

  private applyVolume(): void {
    if (!this.audio) return;
    this.audio.muted = this.muted;
    this.audio.volume = this.ducked ? 0.1 : this.baseVolume;
  }

  private playIndex(index: number): void {
    if (!this.audio || BGM_TRACKS.length === 0) return;
    this.currentIndex = ((index % BGM_TRACKS.length) + BGM_TRACKS.length) % BGM_TRACKS.length;
    const track = BGM_TRACKS[this.currentIndex];
    this.active = true;
    this.audio.src = track.url;
    this.audio.currentTime = 0;
    this.applyVolume();
    this.onTrackChange?.(this.currentIndex, track);
    this.audio.play().catch(() => {
      // Autoplay guard: will play as soon as user interacts
    });
  }

  /** Unlock HTMLAudioElement synchronously inside a user click gesture (critical for macOS Safari!). */
  unlock(): void {
    if (!this.audio || this.active || BGM_TRACKS.length === 0) return;
    if (!this.audio.src) {
      this.audio.src = BGM_TRACKS[this.currentIndex].url;
    }
    this.audio.muted = true;
    this.audio
      .play()
      .then(() => {
        if (!this.audio) return;
        if (!this.active) {
          this.audio.pause();
          this.audio.currentTime = 0;
        }
        this.applyVolume();
      })
      .catch(() => {
        this.applyVolume();
      });
  }

  /** Pick a fresh random opening track and start cycling from it! */
  startRandomRound(): void {
    const startIdx = Math.floor(Math.random() * BGM_TRACKS.length);
    this.ducked = false;
    this.playIndex(startIdx);
  }

  /** Advance immediately to the next track in round-robin order. */
  nextTrack(): void {
    this.ducked = false;
    this.playIndex((this.currentIndex + 1) % BGM_TRACKS.length);
  }

  pause(): void {
    this.audio?.pause();
  }

  resume(): void {
    if (!this.audio || !this.active) return;
    this.ducked = false;
    this.applyVolume();
    this.audio.play().catch(() => {});
  }

  stop(): void {
    this.active = false;
    if (this.audio) {
      this.audio.pause();
      this.audio.currentTime = 0;
    }
  }

  setDucked(ducked: boolean): void {
    this.ducked = ducked;
    this.applyVolume();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyVolume();
  }

  dispose(): void {
    this.stop();
    if (this.audio) {
      this.audio.src = '';
      this.audio = null;
    }
  }
}
