import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type {
  CalloutEvent,
  CharacterInfo,
  CharacterPresetId,
  GamePhase,
  GameStats,
  PlayerBodyInput,
  PoseDef,
  PoseVerdict,
  StickFigure,
} from '../types';
import {
  ALL_POSES,
  EASY_POSES,
  FINALE_POSE,
  GROUND_Y_UNITS,
  MARCH_SEQUENCES,
  NEUTRAL_FIGURE,
  POSE_HINTS,
  POSE_SCALE,
  POSE_TIERS,
  TUTORIAL_POSES,
  applyMagnetizedPull,
  buildTextbookFigure,
  cloneFigure,
  compensatedShoulderY,
  computeLegs,
  evaluatePoseMatch,
  poseUnitToWorldY,
} from '../pose/poseDefinitions';
import { createEmptyBodyInput } from '../pose/poseInput';
import { GreatWallAudio } from './audio';
import {
  GreatWallArena,
  MOODS,
  buildDrummerGeometry,
  buildParachuteStarGeometry,
  buildWoodenKitePlane,
} from './greatWallArena';
import {
  BUILTIN_CHARACTER_PRESETS,
  type HeroSkinId,
  type IPoseAvatar,
  MixamoPoseAvatar,
  StylizedHeroAvatar,
  getPoseGltfLoader,
} from './character/PoseAvatar';
import { createCurvedBasicMaterial, createStylizedMaterial, worldUniforms } from './shaders';
import { WallBoard, WallKit } from './wallBuilder';

const AIRDROP_SPOTS: Array<[number, number]> = [
  [-1.42, 0.82],
  [1.42, 0.82],
  [-1.62, 0.08],
  [1.62, 0.08],
  [-0.88, 1.32],
  [0.88, 1.32],
];

const CONFETTI_COLORS = [0xef4444, 0xfbbf24, 0x14b8a6, 0x38bdf8, 0xf472b6, 0xffffff];
const COLOR_CACHE = new Map<number, THREE.Color>();
function getCachedColor(hex: number): THREE.Color {
  let c = COLOR_CACHE.get(hex);
  if (!c) {
    c = new THREE.Color(hex);
    COLOR_CACHE.set(hex, c);
  }
  return c;
}
const MAX_PARTICLES = 72;

type WallKind = 'plain' | 'secret' | 'twin' | 'march' | 'final';

interface ActiveWall {
  board: WallBoard;
  pose: PoseDef;
  kind: WallKind;
  due: number;
  at: number;
  start: number;
  from: number;
  swing: number;
  z: number;
  drops: number;
  fallen: number;
  landed: boolean;
  legible: boolean;
  held: number;
  holdDuration: number;
  matchedAt: number;
  jumpedAt: number;
  reachedAt: number;
  result: '' | 'pass' | 'fail';
  after: number;
}

interface AirdropStar {
  live: boolean;
  catchable: boolean;
  x: number;
  y: number;
  from: THREE.Vector3;
  due: number;
  turn: number;
  taken: number;
  magnetSide: -1 | 0 | 1;
  magnetT: number;
  magnetStart: THREE.Vector3;
  catchPos: THREE.Vector3;
}

interface ConfettiParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  color: THREE.Color;
  gravity: number;
}

interface GameCallbacks {
  onStats: (stats: GameStats) => void;
  onCharacterChange: (info: CharacterInfo) => void;
  onRoundEnd: (stats: GameStats) => void;
}

export interface PoseGameOptions {
  playerId?: 1 | 2;
  maxPixelRatio?: number;
}

function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class PoseRushGame {
  readonly audio = new GreatWallAudio();

  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private callbacks: GameCallbacks;
  private playerId: 1 | 2;

  private arena: GreatWallArena;
  private wallKit: WallKit;
  private boards: WallBoard[] = [];
  private walls: ActiveWall[] = [];

  private avatar: IPoseAvatar;
  private avatarAnchor = new THREE.Group();
  private avatarLoadSeq = 0;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private sunburst: THREE.Mesh;

  // Wooden Kite Airdrop + Parachute Stars + Drum Parade
  private kite: { group: THREE.Group; propeller: THREE.Mesh };
  private flightTimer = -1;
  private flightFrom = Infinity;
  private flightDir = 1;
  private treats: AirdropStar[] = Array.from({ length: 6 }, () => ({
    live: false,
    catchable: false,
    x: 0,
    y: 0,
    from: new THREE.Vector3(),
    due: 0,
    turn: 0,
    taken: 0,
    magnetSide: -1,
    magnetT: 0,
    magnetStart: new THREE.Vector3(),
    catchPos: new THREE.Vector3(),
  }));
  private airdropMesh: THREE.InstancedMesh;
  private starRingMesh: THREE.InstancedMesh;
  private starsCaughtInWave = 0;
  private starsDroppedInWave = 0;

  private drummers: THREE.InstancedMesh;
  private parading = false;
  private paradeBlend = 0;
  private marchLeft = 0;
  private marchClean = true;

  // Particles & Fireworks
  private particles: ConfettiParticle[] = [];
  private particleMesh: THREE.InstancedMesh;
  private fireworkCount = 0;

  // Game state
  private phase: GamePhase = 'lobby';
  private duration = 60;
  private matchSeed = 2026;
  private rng: () => number = Math.random;

  private input: PlayerBodyInput = createEmptyBodyInput();
  private rawBody: StickFigure = cloneFigure(NEUTRAL_FIGURE);
  private displayFigure: StickFigure = cloneFigure(NEUTRAL_FIGURE);
  private pullState = { drawnIn: 0, armPull: [0, 0] as [number, number], out: cloneFigure(NEUTRAL_FIGURE) };
  private verdict: PoseVerdict = { body: false, arms: [false, false], all: false };
  private judgedWall: ActiveWall | null = null;
  private homeDriftX = 0;

  private tau = 0;
  private clock = 0;
  private elapsed = 0;
  private haste = 1;
  private metres = 0;
  private speed = 0;
  private tierLevel = 0;
  private finalSent = false;
  private nextIdeaTime = 11;
  private nextMarchTime = 36;
  private ideaQueue: Array<'plane' | 'secret' | 'twins'> = [];
  private lastPoseId = '';
  private poseBags: PoseDef[][] = [[], [], [], []];

  // Avatar juice
  private daze = 0;
  private bounce = 0;
  private whirl = 0;
  private snapPopL = 0;
  private snapPopR = 0;
  private snapPopBody = 0;
  private prevSnapArms: [boolean, boolean] = [false, false];
  private prevSnapAll = false;
  private party = false;
  private shake = 0;
  private fovKick = 0;
  private keyJumpHeight = 0;
  private keyJumpVy = 0;

  // Stats & callouts
  private score = 0;
  private wallsCleared = 0;
  private wallsTotal = 0;
  private perfects = 0;
  private perfectStreak = 0;
  private starsCaught = 0;
  private combo = 0;
  private maxCombo = 0;
  private hits = 0;
  private moves = 0;
  private calloutId = 0;
  private activeCallout: CalloutEvent | null = null;
  private calloutClearAt = 0;
  private lastStatsPush = 0;
  private tutorialIndex = 0;
  private tutorialCompleted = false;
  private tutorialNextAt = 0;
  private avgFrameMs = 16.6;
  private lowFpsDuration = 0;
  private currentPixelRatio = 1;
  private turboMode = false;
  private lastSentStatsKey = '';

  private rafId = 0;
  private lastFrameMs = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;
  private readonly tmpObj = new THREE.Object3D();
  private readonly tmpHand = new THREE.Vector3();

  constructor(container: HTMLElement, callbacks: GameCallbacks, opts: PoseGameOptions = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.playerId = opts.playerId ?? 1;

    this.scene = new THREE.Scene();
    const fog = new THREE.Fog(MOODS.dawn.haze, 34, 92);
    this.scene.fog = fog;

    this.camera = new THREE.PerspectiveCamera(
      58,
      container.clientWidth / Math.max(1, container.clientHeight),
      0.15,
      260,
    );
    this.camera.position.set(0, 3.45, 4.9);
    this.camera.lookAt(0, 1.35, -6);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    const dpr = window.devicePixelRatio || 1;
    // Cap Retina (2x+) displays to 1.0 by default so older Macs render 60fps smoothly without blurring!
    const defaultCap = dpr >= 1.9 ? 1.0 : 1.25;
    this.currentPixelRatio = Math.min(dpr, opts.maxPixelRatio ?? defaultCap, defaultCap);
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    const hemiLight = new THREE.HemisphereLight(MOODS.dawn.hemiSky, MOODS.dawn.hemiGround, 0.95);
    const sunLight = new THREE.DirectionalLight(MOODS.dawn.key, MOODS.dawn.keyPower);
    sunLight.position.set(-6, 10, 8);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(512, 512);
    sunLight.shadow.camera.near = 2;
    sunLight.shadow.camera.far = 42;
    const sc = 9;
    sunLight.shadow.camera.left = -sc;
    sunLight.shadow.camera.right = sc;
    sunLight.shadow.camera.top = sc;
    sunLight.shadow.camera.bottom = -sc;
    sunLight.shadow.bias = -0.0006;
    this.scene.add(hemiLight, sunLight, sunLight.target);
    sunLight.target.position.set(0, 0.8, -3);

    this.arena = new GreatWallArena(this.scene, sunLight, hemiLight, fog);
    this.wallKit = new WallKit();
    this.wallKit.warmAllPoses();

    for (let i = 0; i < 6; i++) {
      const b = new WallBoard(this.wallKit, EASY_POSES[0]);
      this.boards.push(b);
      this.scene.add(b.group);
    }

    // Default Hero: Iconic Original Pose Rush Athlete ('classic') with super-clear bold arms!
    this.avatar = new StylizedHeroAvatar('classic', this.playerId);
    this.avatarAnchor.add(this.avatar.group);
    this.scene.add(this.avatarAnchor);
    this.callbacks.onCharacterChange(this.avatar.getInfo());

    // Golden Sunburst behind Golden Dragon Finale wall
    this.sunburst = this.createSunburstMesh();
    this.sunburst.visible = false;
    this.scene.add(this.sunburst);

    // Wooden Kite Airship + 6 Parachute Stars
    this.kite = buildWoodenKitePlane();
    this.kite.group.visible = false;
    this.scene.add(this.kite.group);

    const solidMat = createStylizedMaterial(0xffffff, {
      vertexColors: true,
      useVertexFinish: true,
      rim: 0.35,
      glowAmount: 0.25,
    });
    this.airdropMesh = new THREE.InstancedMesh(buildParachuteStarGeometry(), solidMat, 6);
    this.airdropMesh.frustumCulled = false;
    this.airdropMesh.visible = false;
    this.scene.add(this.airdropMesh);

    // Glowing golden target rings shown when stars enter reachable hand-catch range!
    const starRingMat = createCurvedBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    this.starRingMesh = new THREE.InstancedMesh(new THREE.TorusGeometry(0.56, 0.048, 8, 22), starRingMat, 6);
    this.starRingMesh.frustumCulled = false;
    this.starRingMesh.visible = false;
    this.starRingMesh.renderOrder = 3;
    this.scene.add(this.starRingMesh);

    // Drum Parade Drummers (8 drummers flanking Great Wall battlements)
    this.drummers = new THREE.InstancedMesh(buildDrummerGeometry(), solidMat, 8);
    this.drummers.frustumCulled = false;
    this.drummers.visible = false;
    this.scene.add(this.drummers);

    // Confetti & Firework Spark Particles
    this.particleMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.18, 0.14, 0.04),
      createCurvedBasicMaterial({ color: 0xffffff }),
      MAX_PARTICLES,
    );
    this.particleMesh.frustumCulled = false;
    this.scene.add(this.particleMesh);

    this.resetMatch(true);

    window.addEventListener('resize', this.handleResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.container);
    }

    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  private createSunburstMesh(): THREE.Mesh {
    const pos: number[] = [];
    const col: number[] = [];
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const w = i % 2 ? 0.11 : 0.18;
      const len = i % 2 ? 0.8 : 1.0;
      pos.push(0, 0, 0, Math.cos(a - w) * len, Math.sin(a - w) * len, 0, Math.cos(a + w) * len, Math.sin(a + w) * len, 0);
      col.push(1, 0.92, 0.4, 0, 0, 0, 0, 0, 0);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const mat = createCurvedBasicMaterial({
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = -5;
    return m;
  }

  private handleResize = (): void => {
    if (this.disposed) return;
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  // --- Character Studio API ---
  async loadPresetCharacter(presetId: CharacterPresetId): Promise<CharacterInfo> {
    const seq = ++this.avatarLoadSeq;
    const preset = BUILTIN_CHARACTER_PRESETS.find((p) => p.id === presetId);
    if (!preset || !preset.url) {
      const skin: HeroSkinId =
        presetId === 'terracotta' ||
        presetId === 'wukong' ||
        presetId === 'ultraman' ||
        presetId === 'ironman'
          ? presetId
          : 'classic';
      const next = new StylizedHeroAvatar(skin, this.playerId);
      this.swapAvatar(next);
      return next.getInfo();
    }
    const gltf = await getPoseGltfLoader().loadAsync(preset.url);
    if (this.disposed || seq !== this.avatarLoadSeq) {
      return this.avatar.getInfo();
    }
    const next = new MixamoPoseAvatar(gltf, preset.label, preset.id);
    this.swapAvatar(next);
    return next.getInfo();
  }

  async loadCustomGltfFile(file: File): Promise<CharacterInfo> {
    const seq = ++this.avatarLoadSeq;
    const url = URL.createObjectURL(file);
    try {
      const gltf = await getPoseGltfLoader().loadAsync(url);
      if (this.disposed || seq !== this.avatarLoadSeq) {
        return this.avatar.getInfo();
      }
      const next = new MixamoPoseAvatar(gltf, file.name);
      this.swapAvatar(next);
      return next.getInfo();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  resetDefaultAvatar(): Promise<CharacterInfo> {
    return this.loadPresetCharacter('classic');
  }

  private ensureEnvMap(needed: boolean): void {
    if (!needed) {
      this.scene.environment = null;
      return;
    }
    if (!this.envRenderTarget) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.envRenderTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
      pmrem.dispose();
    }
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.65;
  }

  private swapAvatar(next: IPoseAvatar): void {
    this.avatarAnchor.remove(this.avatar.group);
    this.avatar.dispose();
    this.avatar = next;
    this.avatarAnchor.add(this.avatar.group);
    const info = next.getInfo();
    // Only pay PBR cubemap environment cost when metallic or realistic GLB character is active!
    const needsEnv =
      info.isCustomGltf ||
      info.presetId === 'michelle' ||
      info.presetId === 'soldier' ||
      info.presetId === 'ironman' ||
      info.presetId === 'ultraman';
    this.ensureEnvMap(needsEnv);
    this.callbacks.onCharacterChange(info);
  }

  setAvatarFacing(rad: number): void {
    this.avatar.setFacingOffsetY(rad);
    this.callbacks.onCharacterChange(this.avatar.getInfo());
  }

  setAvatarScale(scale: number): void {
    this.avatar.setScaleMultiplier(scale);
    this.callbacks.onCharacterChange(this.avatar.getInfo());
  }

  setPerformanceMode(turbo: boolean): void {
    this.turboMode = turbo;
    this.renderer.shadowMap.enabled = !turbo;
    this.arena.setPerformanceMode(turbo);
    for (const b of this.boards) b.setMirrorVisible(!turbo);
    const dpr = window.devicePixelRatio || 1;
    this.currentPixelRatio = turbo ? 0.85 : Math.min(dpr, dpr >= 1.9 ? 1.0 : 1.25);
    this.renderer.setPixelRatio(this.currentPixelRatio);
  }

  // --- Match Control ---
  setSeed(seed: number): void {
    this.matchSeed = seed;
  }

  setDuration(seconds: number): void {
    this.duration = seconds;
  }

  /** Cleanly finish an Unlimited/Endless session and emit final stats for the scoreboard! */
  finishNow(): GameStats {
    this.phase = 'ended';
    const finalStats = this.buildStats();
    this.callbacks.onStats(finalStats);
    return finalStats;
  }

  setInput(next: PlayerBodyInput): void {
    this.input = next;
  }

  setPhase(next: GamePhase): void {
    const prev = this.phase;
    this.phase = next;
    if (next === 'lobby' && prev !== 'lobby') {
      this.resetMatch(true);
    } else if (next === 'tutorial') {
      this.startTutorial();
    } else if (next === 'calibrating' || next === 'countdown') {
      this.resetMatch(false);
    } else if (next === 'running' && prev !== 'paused') {
      this.resetMatch(false);
    }
  }

  /** Start interactive 24-pose Beginner Tutorial with stationary pressure-free cutout walls! */
  startTutorial(): void {
    this.resetMatch(false);
    for (const w of this.walls) w.board.hide();
    this.walls = [];
    this.phase = 'tutorial';
    this.tutorialIndex = 0;
    this.tutorialCompleted = false;
    this.tutorialNextAt = 0;
    this.spawnTutorialWall(0);
    this.emitCallout('新手指引 · 摆出当前墙面招式！', 'sky');
    this.pushStats(true);
  }

  skipTutorialPose(): void {
    if (this.phase !== 'tutorial' || this.tutorialCompleted) return;
    const front = this.walls.find((w) => !w.result);
    if (front) {
      front.result = 'pass';
      front.after = 0;
    }
    this.advanceTutorialStep(true);
  }

  private spawnTutorialWall(index: number): void {
    const pose = TUTORIAL_POSES[index];
    if (!pose) return;
    const board = this.boards.find((b) => !this.walls.some((w) => w.board === b)) ?? this.boards[0];
    const shaped: PoseDef = { ...pose, flip: false };
    board.configure(shaped, false);
    board.group.visible = true;
    const wall: ActiveWall = {
      board,
      pose: shaped,
      kind: index === TUTORIAL_POSES.length - 1 ? 'final' : 'plain',
      due: Infinity,
      at: 3.8,
      start: 0,
      from: 0,
      swing: 0,
      z: -3.8,
      drops: 0,
      fallen: 0,
      landed: false,
      legible: true,
      held: 0,
      holdDuration: 0.52,
      matchedAt: -9,
      jumpedAt: -9,
      reachedAt: 0,
      result: '',
      after: 0,
    };
    this.walls.push(wall);
    this.pushStats(true);
  }

  private advanceTutorialStep(skipped = false): void {
    this.tutorialIndex++;
    if (this.tutorialIndex >= TUTORIAL_POSES.length) {
      this.tutorialCompleted = true;
      this.arena.transitionMood(MOODS.finale, 0.9);
      this.fireworkCount = 7;
      this.party = true;
      this.audio.playFinale();
      this.emitCallout('🎉 24 招全通关！随时可以开始实战！', 'gold');
    } else {
      this.tutorialNextAt = this.clock + (skipped ? 0.45 : 0.78);
    }
    this.pushStats(true);
  }

  private resetMatch(isDemo: boolean): void {
    this.rng = isDemo ? Math.random : createSeededRng(this.matchSeed);

    for (const w of this.walls) w.board.hide();
    this.walls = [];
    for (const t of this.treats) {
      t.live = false;
      t.catchable = false;
      t.taken = 0;
      t.magnetSide = -1;
      t.magnetT = 0;
    }
    this.airdropMesh.visible = false;
    this.starRingMesh.visible = false;
    this.kite.group.visible = false;
    this.drummers.visible = false;
    this.sunburst.visible = false;

    this.tau = 0;
    this.elapsed = 0;
    this.haste = 1;
    this.metres = 0;
    this.speed = 0;
    this.tierLevel = 0;
    this.finalSent = false;
    this.flightTimer = -1;
    this.flightFrom = Infinity;
    this.parading = false;
    this.paradeBlend = 0;
    this.marchLeft = 0;
    this.marchClean = true;

    this.nextIdeaTime = isDemo ? 7.5 : 10.5;
    this.nextMarchTime = this.duration === 0 ? 45 : this.duration > 80 ? 48 : this.duration * 0.56;
    this.ideaQueue = [];
    this.poseBags = [[], [], [], []];
    this.lastPoseId = '';

    this.score = 0;
    this.wallsCleared = 0;
    this.wallsTotal = 0;
    this.perfects = 0;
    this.perfectStreak = 0;
    this.starsCaught = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.hits = 0;
    this.moves = 0;
    this.activeCallout = null;
    this.judgedWall = null;
    this.verdict = { body: false, arms: [false, false], all: false };
    this.daze = 0;
    this.bounce = 0;
    this.whirl = 0;
    this.party = false;
    this.shake = 0;
    this.fovKick = 0;
    this.fireworkCount = 0;
    this.particles = [];
    this.rawBody = cloneFigure(NEUTRAL_FIGURE);
    this.displayFigure = cloneFigure(NEUTRAL_FIGURE);

    this.arena.transitionMood(MOODS.dawn, 0.5);

    // Spawn immediate welcoming opening wall!
    const first = this.sendWall(EASY_POSES[0], 3.4, 'plain', false);
    first.landed = true;
    first.legible = true;
    first.fallen = 9;
    first.drops = 0;
    first.board.group.visible = true;

    this.pushStats(true);
  }

  private emitCallout(text: string, tone: CalloutEvent['tone']): void {
    this.activeCallout = { id: ++this.calloutId, text, tone };
    this.calloutClearAt = this.clock + 1.35;
    this.pushStats(true);
  }

  private shuffle<T>(arr: T[]): T[] {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  private pickPose(tier: number): PoseDef {
    const isRunning = this.phase === 'running';
    const bag = this.poseBags[isRunning ? tier : 3];
    if (bag.length === 0) {
      bag.push(...this.shuffle(isRunning ? POSE_TIERS[tier] : ALL_POSES));
    }
    if (bag[bag.length - 1].id === this.lastPoseId && bag.length > 1) {
      bag.unshift(bag.pop()!);
    }
    const chosen = bag.pop()!;
    this.lastPoseId = chosen.id;
    return chosen;
  }

  private sendWall(pose: PoseDef, gapSec: number, kind: WallKind, flip = !!pose.mirror && this.rng() < 0.5): ActiveWall {
    const shaped: PoseDef = flip
      ? {
          ...pose,
          arms: pose.arms ? [pose.arms[1], pose.arms[0]] : null,
          lean: -(pose.lean ?? 0) || 0,
          flip: true,
        }
      : { ...pose, flip: false };

    const prev = this.walls[this.walls.length - 1];
    const startTau = Math.max(prev?.due ?? this.tau, this.tau);
    const startDist = prev && prev.due >= this.tau ? prev.at : this.metres;
    const progress =
      this.duration > 0 ? Math.min(1, this.elapsed / this.duration) : Math.min(1, this.elapsed / 180);
    const pace = THREE.MathUtils.lerp(8.8, 11.6, progress);
    const swing = THREE.MathUtils.clamp((gapSec - 0.8) * 0.4, 0.12, 0.72);
    const targetDist = startDist + (gapSec * pace) / (1 + swing);

    const board = this.boards.find((b) => !this.walls.some((w) => w.board === b)) ?? this.boards[0];
    const due = startTau + gapSec;

    const wall: ActiveWall = {
      board,
      pose: shaped,
      kind,
      due,
      at: targetDist,
      start: startTau,
      from: startDist,
      swing,
      z: this.metres - targetDist,
      drops: Math.max(
        this.tau,
        kind === 'march' || kind === 'twin' ? due - 2.4 : Math.min(startTau + 0.12, due - 2.2),
        due - 3.3,
      ),
      fallen: 0,
      landed: false,
      legible: false,
      held: 0,
      holdDuration: kind === 'plain' || kind === 'final' ? 1.05 : 0.62,
      matchedAt: -9,
      jumpedAt: -9,
      reachedAt: 0,
      result: '',
      after: 0,
    };

    board.configure(shaped, kind === 'secret');
    board.group.visible = false;
    this.walls.push(wall);
    return wall;
  }

  private planAhead(): boolean {
    const isRunning = this.phase === 'running';
    const last = this.walls[this.walls.length - 1];
    const queuedSec = Math.max(0, (last?.due ?? this.tau) - this.tau);
    const futureTime = this.elapsed + queuedSec;
    const progress = isRunning
      ? this.duration > 0
        ? Math.min(1, futureTime / this.duration)
        : Math.min(1, futureTime / 180)
      : 0.35;
    const tier =
      this.duration > 0
        ? progress < 0.34
          ? 0
          : progress < 0.68
            ? 1
            : 2
        : futureTime < 35
          ? 0
          : futureTime < 80
            ? 1
            : 2;
    const timeLeft = isRunning && this.duration > 0 ? this.duration - futureTime - 4.6 : 99;
    const baseGap = THREE.MathUtils.lerp(3.5, 2.55, progress);
    const gap = THREE.MathUtils.clamp(timeLeft, Math.max(0.8 * baseGap, 2.0), baseGap);

    if (timeLeft < gap) return false;

    const timeline = isRunning ? futureTime : this.clock + queuedSec;

    // 1. Drum Parade Beat (5 fast rhythmic walls + 8 drummers!)
    if (isRunning && timeline > this.nextMarchTime && timeLeft > 11) {
      this.nextMarchTime = timeline + 48;
      this.nextIdeaTime = Math.max(this.nextIdeaTime, timeline + 15);
      const seq = MARCH_SEQUENCES[Math.floor(this.rng() * MARCH_SEQUENCES.length)];
      [seq[0], seq[1], seq[0], seq[1], seq[2]].forEach((p, idx) => {
        this.sendWall(p, idx === 0 ? Math.max(gap, 3.0) : 1.65, 'march', false);
      });
      this.marchLeft = 5;
      this.marchClean = true;
      return true;
    }

    // 2. Special Show Ideas: Wooden Kite Star Airdrop / Secret Mystery Box / Twin Mirror Walls
    if (timeline > this.nextIdeaTime && timeLeft > 7.5) {
      this.nextIdeaTime = timeline + 12 + this.rng() * 3.5;
      if (this.ideaQueue.length === 0) {
        this.ideaQueue = this.shuffle(['plane', 'secret', 'twins']);
      }
      const idea = isRunning ? this.ideaQueue.pop()! : 'plane';
      if (idea === 'plane') {
        this.launchKiteAirdrop(tier);
      } else if (idea === 'secret') {
        this.sendWall(this.pickPose(tier), gap + 0.55, 'secret');
      } else {
        const candidates = POSE_TIERS[tier].filter((p) => p.mirror);
        const twinPose = candidates[Math.floor(this.rng() * candidates.length)] ?? this.pickPose(tier);
        const flipFirst = this.rng() < 0.5;
        this.sendWall(twinPose, gap, 'plain', flipFirst);
        this.sendWall(twinPose, 1.75, 'twin', !flipFirst);
      }
      return true;
    }

    this.sendWall(this.pickPose(tier), gap, 'plain');
    return true;
  }

  private launchKiteAirdrop(tier: number): void {
    const prev = this.walls[this.walls.length - 1];
    const startTau = Math.max(prev?.due ?? this.tau, this.tau) + 0.2;
    this.starsCaughtInWave = 0;
    this.starsDroppedInWave = 0;
    const order = this.shuffle([0, 2, 4]);
    const parity = this.rng() < 0.5 ? 0 : 1;

    this.treats.forEach((t, i) => {
      const [sx, sy] = AIRDROP_SPOTS[order[Math.floor(i / 2)] + ((i + parity) % 2)];
      t.x = sx;
      t.y = sy;
      t.live = true;
      t.catchable = false;
      t.taken = 0;
      t.magnetSide = -1;
      t.magnetT = 0;
      t.turn = this.rng() * 6;
      t.due = startTau + 2.05 + 0.42 * i;
    });
    this.flightFrom = startTau;
    this.flightDir = this.rng() < 0.5 ? 1 : -1;
    const nextWall = this.sendWall(this.pickPose(tier), 6.6, 'plain');
    nextWall.drops = startTau + 3.6;
  }

  private emitParticles(
    x: number,
    y: number,
    z: number,
    count: number,
    colors = CONFETTI_COLORS,
    speed = 6.5,
    size = 0.35,
    life = 0.85,
    gravity = 7.5,
  ): void {
    const actualCount = this.turboMode ? Math.max(3, Math.ceil(count * 0.5)) : count;
    for (let i = 0; i < actualCount; i++) {
      if (this.particles.length >= MAX_PARTICLES) {
        this.particles[0] = this.particles[this.particles.length - 1];
        this.particles.pop();
      }
      const ang = Math.random() * Math.PI * 2;
      const spd = speed * (0.45 + Math.random() * 0.7);
      this.particles.push({
        x: x + (Math.random() - 0.5) * 0.4,
        y: y + (Math.random() - 0.5) * 0.3,
        z: z + (Math.random() - 0.5) * 0.3,
        vx: Math.cos(ang) * spd,
        vy: Math.abs(Math.sin(ang)) * spd + 1.8,
        vz: (Math.random() - 0.5) * spd * 0.5,
        life,
        maxLife: life,
        size: size * (0.7 + Math.random() * 0.6),
        color: getCachedColor(colors[i % colors.length]),
        gravity,
      });
    }
  }

  private tick = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);

    const rawFrameMs = nowMs - this.lastFrameMs;
    const dt = Math.min(0.05, Math.max(0.001, rawFrameMs / 1000));
    this.lastFrameMs = nowMs;

    // Adaptive GPU resolution & Turbo guard: automatically drops heavy effects if frame time exceeds 23ms (<43fps)
    if (rawFrameMs > 2 && rawFrameMs < 180) {
      this.avgFrameMs = this.avgFrameMs * 0.92 + rawFrameMs * 0.08;
      if (this.avgFrameMs > 23) {
        this.lowFpsDuration += dt;
        if (this.lowFpsDuration > 1.2) {
          this.lowFpsDuration = 0;
          if (!this.turboMode) {
            this.setPerformanceMode(true);
          } else if (this.currentPixelRatio > 0.72) {
            this.currentPixelRatio = Math.max(0.7, +(this.currentPixelRatio - 0.1).toFixed(2));
            this.renderer.setPixelRatio(this.currentPixelRatio);
          }
        }
      } else {
        this.lowFpsDuration = Math.max(0, this.lowFpsDuration - dt);
      }
    }

    if (this.phase === 'paused') {
      this.renderer.render(this.scene, this.camera);
      return;
    }

    this.clock += dt;
    worldUniforms.uTime.value = this.clock;

    const isRunning = this.phase === 'running';
    const isDemo = this.phase === 'lobby';
    const isTutorial = this.phase === 'tutorial';
    const active = isRunning || isDemo;

    if (isTutorial && !this.tutorialCompleted && this.tutorialNextAt > 0 && this.clock >= this.tutorialNextAt) {
      this.tutorialNextAt = 0;
      this.spawnTutorialWall(this.tutorialIndex);
    }

    if (isRunning) {
      this.elapsed += dt;
      // 3-stage sky mood progression: Dawn -> Sunset -> Starlight Lantern Festival (cycles smoothly in Endless mode!)
      const prog = this.duration > 0 ? Math.min(1, this.elapsed / this.duration) : (this.elapsed % 120) / 120;
      const nextTier = prog < 0.34 ? 0 : prog < 0.68 ? 1 : 2;
      if (this.duration > 0 ? nextTier > this.tierLevel : nextTier !== this.tierLevel) {
        this.tierLevel = nextTier;
        const mood = nextTier === 0 ? MOODS.dawn : nextTier === 1 ? MOODS.sunset : MOODS.lantern;
        this.arena.transitionMood(mood, 3.2);
        const calloutText =
          nextTier === 0
            ? '晨曦重现 · 无尽征程！'
            : nextTier === 1
              ? '落日雄关 · 难度升级！'
              : '星空灯会 · 终极挑战！';
        this.emitCallout(calloutText, 'gold');
      }

      // Send Golden Dragon Finale Wall near end of timed match
      if (this.duration > 0 && !this.finalSent && this.duration - this.elapsed <= 5.8) {
        this.finalSent = true;
        const last = this.walls[this.walls.length - 1];
        const gap = Math.max(2.5, this.duration - this.elapsed - 1.8 - Math.max(0, (last?.due ?? this.tau) - this.tau));
        this.sendWall(FINALE_POSE, gap, 'final', false);
      }

      if (this.duration > 0 && this.elapsed >= this.duration + 1.4) {
        this.phase = 'ended';
        const finalStats = this.buildStats();
        this.callbacks.onStats(finalStats);
        this.callbacks.onRoundEnd(finalStats);
      }
    }

    if (active) {
      while (!this.finalSent && (this.walls[this.walls.length - 1]?.due ?? this.tau) - this.tau < 4.8 && this.walls.length < 4) {
        if (!this.planAhead()) break;
      }
    }

    const frontWall = this.walls.find((w) => !w.result) ?? null;
    const graceSlowMo = this.walls.some((w) => w.reachedAt > 0 && !w.result);
    const earlyLocked =
      !!frontWall &&
      !frontWall.pose.jump &&
      frontWall.kind !== 'march' &&
      frontWall.kind !== 'final' &&
      frontWall.held >= 1;

    this.haste += ((earlyLocked ? 1.5 : 1.0) - this.haste) * Math.min(1, 6 * dt);
    if (active) {
      this.tau += dt * (graceSlowMo ? 0.25 : this.haste);
    }

    const stepMetres = active ? this.advanceTrack(dt) : 0;
    this.speed += ((dt > 0 ? stepMetres / dt : 0) - this.speed) * Math.min(1, 10 * dt);
    this.arena.scroll(stepMetres);

    this.input.holdLow = !!frontWall?.pose.duck;
    this.updatePlayerAndJudging(dt, frontWall, isDemo);
    this.updateWalls(dt, stepMetres);
    this.updateKiteAndStars(dt, isDemo);
    this.updateDrumParade(dt);
    this.updateParticlesAndFireworks(dt);
    this.arena.update(dt, this.clock);
    this.updateCamera(dt);

    this.renderer.render(this.scene, this.camera);

    if (this.activeCallout && this.clock > this.calloutClearAt) {
      this.activeCallout = null;
    }

    if (nowMs - this.lastStatsPush > 125) {
      this.lastStatsPush = nowMs;
      this.pushStats(false);
    }
  };

  private advanceTrack(dt: number): number {
    const nextWall = this.walls.find((w) => this.tau < w.due);
    const prevM = this.metres;
    if (nextWall) {
      const t = THREE.MathUtils.clamp((this.tau - nextWall.start) / Math.max(0.01, nextWall.due - nextWall.start), 0, 1);
      this.metres = Math.max(
        prevM,
        nextWall.from + (nextWall.at - nextWall.from) * (t + (nextWall.swing * Math.sin(t * Math.PI * 2)) / (2 * Math.PI)),
      );
    } else {
      this.metres += Math.max(3, this.speed * (1 - 0.8 * dt)) * dt;
    }
    return this.metres - prevM;
  }

  private updatePlayerAndJudging(dt: number, frontWall: ActiveWall | null, isDemo: boolean): void {
    const legibleWall = frontWall?.legible ? frontWall : null;

    const isLiveControl = this.phase === 'running' || this.phase === 'tutorial';

    // 1. Build rawBody from either live webcam 7-joints, Demo Auto-Pilot, or Keyboard Quick-Pose!
    if (this.input.camera && !isDemo && isLiveControl) {
      this.readWebcamJoints(dt);
    } else if (isDemo) {
      this.runAutoPilot(frontWall);
    } else if (isLiveControl) {
      this.runKeyboardPose(dt, frontWall);
    } else {
      this.rawBody = cloneFigure(NEUTRAL_FIGURE);
    }

    if (frontWall !== this.judgedWall) {
      this.verdict.body = false;
      this.verdict.arms = [false, false];
      this.verdict.all = false;
      this.prevSnapArms = [false, false];
      this.prevSnapAll = false;
      this.judgedWall = frontWall;
    }

    const jointsOk =
      !this.input.camera ||
      isDemo ||
      (this.input.joints.shoulders[0].seen && this.input.joints.shoulders[1].seen);

    const matchedNow =
      !!frontWall &&
      jointsOk &&
      evaluatePoseMatch(
        frontWall.pose,
        this.rawBody,
        this.verdict,
        this.homeDriftX,
        this.input.camera && !isDemo ? this.input.worldArms : undefined,
        this.input.camera && !isDemo ? this.input.hipDrop : null,
      );

    if (!frontWall || !jointsOk) {
      this.verdict.body = false;
      this.verdict.arms = [false, false];
      this.verdict.all = false;
    }

    if (frontWall && matchedNow) {
      frontWall.matchedAt = this.clock;
    }
    if (frontWall?.pose.jump && jointsOk && compensatedShoulderY(this.rawBody) >= 0.16) {
      frontWall.jumpedAt = this.clock;
    }

    const fullyGood =
      matchedNow && (!frontWall!.pose.jump || this.clock - frontWall!.jumpedAt < 0.45);
    this.verdict.all = fullyGood;

    // Tactile Magnetic Snap Trigger: fire crisp click + limb pop + micro-sparks on lock-in!
    if (legibleWall && (this.phase === 'running' || this.phase === 'tutorial')) {
      const snapL = this.verdict.arms[0] && !this.prevSnapArms[0];
      const snapR = this.verdict.arms[1] && !this.prevSnapArms[1];
      const snapAll = fullyGood && !this.prevSnapAll;

      if (snapAll) {
        this.snapPopBody = 1;
        this.snapPopL = Math.max(this.snapPopL, 0.85);
        this.snapPopR = Math.max(this.snapPopR, 0.85);
        this.audio.playMagnetSnap(true);
        this.emitParticles(this.avatar.getWorldX(), 1.35, -0.1, 10, [0x22c55e, 0xfbbf24, 0xffffff], 4.2, 0.2, 0.42, 3);
      } else {
        if (snapL) {
          this.snapPopL = 1;
          this.audio.playMagnetSnap(false);
          this.avatar.getHandWorldPosition(0, this.tmpHand);
          this.emitParticles(this.tmpHand.x, this.tmpHand.y, this.tmpHand.z, 6, [0x22c55e, 0x86efac], 3.2, 0.16, 0.32, 2);
        }
        if (snapR) {
          this.snapPopR = 1;
          if (!snapL) this.audio.playMagnetSnap(false);
          this.avatar.getHandWorldPosition(1, this.tmpHand);
          this.emitParticles(this.tmpHand.x, this.tmpHand.y, this.tmpHand.z, 6, [0x22c55e, 0x86efac], 3.2, 0.16, 0.32, 2);
        }
      }
      this.prevSnapArms[0] = this.verdict.arms[0];
      this.prevSnapArms[1] = this.verdict.arms[1];
      this.prevSnapAll = fullyGood;
    }

    // Early Hold Progress -> PERFECT Bell (and instant pass + next pose in Beginner Tutorial!)
    if (legibleWall && !legibleWall.pose.jump) {
      const prevHeld = legibleWall.held;
      legibleWall.held = THREE.MathUtils.clamp(
        legibleWall.held + (matchedNow ? dt / legibleWall.holdDuration : -1.25 * dt),
        0,
        1,
      );
      if (prevHeld < 1 && legibleWall.held >= 1) {
        if (this.phase === 'tutorial' && !legibleWall.result) {
          legibleWall.result = 'pass';
          legibleWall.after = 0;
          this.bounce = 1;
          this.whirl = 1;
          this.fovKick = 3.2;
          this.audio.playPass(2);
          this.emitCallout(`✓ 掌握：${legibleWall.pose.name}！`, 'gold');
          this.emitParticles(this.avatar.getWorldX(), 1.5, -0.2, 26, CONFETTI_COLORS, 7.5, 0.34, 0.9, 6.5);
          this.advanceTutorialStep(false);
        } else {
          if (!isDemo) this.audio.playPerfectBell();
          this.bounce = Math.max(this.bounce, 0.55);
        }
      }
    } else if (legibleWall) {
      legibleWall.held = fullyGood ? 1 : 0;
      if (this.phase === 'tutorial' && fullyGood && !legibleWall.result) {
        legibleWall.result = 'pass';
        legibleWall.after = 0;
        this.bounce = 1;
        this.whirl = 1;
        this.fovKick = 3.2;
        this.audio.playPass(2);
        this.emitCallout(`✓ 掌握：${legibleWall.pose.name}！`, 'gold');
        this.emitParticles(this.avatar.getWorldX(), 1.5, -0.2, 26, CONFETTI_COLORS, 7.5, 0.34, 0.9, 6.5);
        this.advanceTutorialStep(false);
      }
    }

    // 85% Magnetized Pose Pull-In!
    const timeToWall = frontWall ? frontWall.due - this.tau : 9;
    const pulled = applyMagnetizedPull(
      dt,
      this.rawBody,
      legibleWall?.pose ?? null,
      timeToWall,
      this.verdict,
      this.pullState,
    );

    // Smoothly blend legs:
    // - When locked into a wall pose (`fullyGood`), snap cleanly into the wall cutout's textbook legs.
    // - Otherwise, if real lower-body landmarks (hips/knees/ankles) are tracked in camera, blend REAL legs live!
    const shMidX = (pulled.s[0][0] + pulled.s[1][0]) / 2;
    const shMidY = (pulled.s[0][1] + pulled.s[1][1]) / 2;
    const legStyle = fullyGood && frontWall ? frontWall.pose.legs ?? 'stand' : shMidY > 0.18 ? 'tuck' : 'stand';
    const targetLegs = computeLegs(shMidX, shMidY, legStyle, frontWall?.pose.flip ? -1 : 1);

    if (this.input.camera && !isDemo && isLiveControl && this.input.hasLowerBody && !fullyGood) {
      const j = this.input.joints;
      const realBlend = 0.82 * (1 - this.pullState.drawnIn * 0.7);
      for (const side of [0, 1] as const) {
        if (j.hips[side].seen) {
          targetLegs.h[side][0] = THREE.MathUtils.lerp(targetLegs.h[side][0], this.rawBody.h[side][0], realBlend * 0.8);
          targetLegs.h[side][1] = THREE.MathUtils.lerp(targetLegs.h[side][1], this.rawBody.h[side][1], realBlend * 0.75);
        }
        if (j.knees[side].seen) {
          targetLegs.k[side][0] = THREE.MathUtils.lerp(targetLegs.k[side][0], this.rawBody.k[side][0], realBlend);
          targetLegs.k[side][1] = THREE.MathUtils.lerp(
            targetLegs.k[side][1],
            Math.max(GROUND_Y_UNITS + 0.35, this.rawBody.k[side][1]),
            realBlend,
          );
        }
        if (j.ankles[side].seen) {
          targetLegs.f[side][0] = THREE.MathUtils.lerp(targetLegs.f[side][0], this.rawBody.f[side][0], realBlend);
          targetLegs.f[side][1] = THREE.MathUtils.lerp(
            targetLegs.f[side][1],
            Math.max(GROUND_Y_UNITS, this.rawBody.f[side][1]),
            realBlend,
          );
        }
      }
    }

    const smooth = Math.min(1, 32 * dt);
    const easePt = (dst: [number, number], src: [number, number]) => {
      dst[0] += (src[0] - dst[0]) * smooth;
      dst[1] += (src[1] - dst[1]) * smooth;
    };
    easePt(this.displayFigure.head, pulled.head);
    for (const s of [0, 1] as const) {
      easePt(this.displayFigure.s[s], pulled.s[s]);
      easePt(this.displayFigure.e[s], pulled.e[s]);
      easePt(this.displayFigure.w[s], pulled.w[s]);
      easePt(this.displayFigure.h[s], targetLegs.h[s]);
      easePt(this.displayFigure.k[s], targetLegs.k[s]);
      easePt(this.displayFigure.f[s], targetLegs.f[s]);
    }

    this.daze = Math.max(0, this.daze - dt * 1.6);
    this.bounce = Math.max(0, this.bounce - dt * 2.5);
    this.whirl = Math.max(0, this.whirl - dt * 1.8);
    this.snapPopL = Math.max(0, this.snapPopL - dt * 5.2);
    this.snapPopR = Math.max(0, this.snapPopR - dt * 5.2);
    this.snapPopBody = Math.max(0, this.snapPopBody - dt * 4.8);

    this.avatar.update(dt, {
      figure: this.displayFigure,
      verdict: legibleWall ? this.verdict : null,
      holdProgress: legibleWall?.held ?? 0,
      time: this.clock,
      speed: this.speed,
      party: this.party,
      daze: this.daze,
      bounce: this.bounce,
      whirl: this.whirl,
      snapPopL: this.snapPopL,
      snapPopR: this.snapPopR,
      snapPopBody: this.snapPopBody,
    });
  }

  private readWebcamJoints(dt: number): void {
    const j = this.input.joints;
    const lean = this.input.lean;
    const duck = -this.input.duck;

    for (const side of [0, 1] as const) {
      const sign = side ? 1 : -1;
      if (j.shoulders[side].seen) {
        this.rawBody.s[side] = [j.shoulders[side].x, j.shoulders[side].y];
      } else {
        this.rawBody.s[side] = [lean + 0.5 * sign, duck];
      }
      if (j.elbows[side].seen) {
        this.rawBody.e[side] = [j.elbows[side].x, j.elbows[side].y];
      } else {
        this.rawBody.e[side] = [this.rawBody.s[side][0] + 0.2 * sign, this.rawBody.s[side][1] - 0.75];
      }
      if (j.wrists[side].seen) {
        this.rawBody.w[side] = [j.wrists[side].x, j.wrists[side].y];
      } else {
        this.rawBody.w[side] = [this.rawBody.e[side][0], this.rawBody.e[side][1] - 0.75];
      }
    }

    if (j.head.seen) {
      this.rawBody.head = [j.head.x, j.head.y + 0.14];
    } else {
      this.rawBody.head = [lean, duck + 0.75];
    }

    // Real lower-body joint mapping (hips, knees, ankles) when visible in webcam frame!
    for (const side of [0, 1] as const) {
      const sign = side ? 1 : -1;
      if (j.hips[side].seen) {
        this.rawBody.h[side] = [j.hips[side].x, j.hips[side].y];
      } else {
        this.rawBody.h[side] = [lean + 0.3 * sign, duck - 1.08];
      }
      if (j.knees[side].seen) {
        this.rawBody.k[side] = [j.knees[side].x, j.knees[side].y];
      } else {
        this.rawBody.k[side] = [this.rawBody.h[side][0] + 0.12 * sign, (this.rawBody.h[side][1] + GROUND_Y_UNITS) / 2];
      }
      if (j.ankles[side].seen) {
        this.rawBody.f[side] = [j.ankles[side].x, j.ankles[side].y];
      } else {
        this.rawBody.f[side] = [this.rawBody.k[side][0] + 0.08 * sign, GROUND_Y_UNITS];
      }
    }

    // Amplify horizontal sidestep shift slightly (matching Pose Rush `+= f` feel!)
    const shMidX = (this.rawBody.s[0][0] + this.rawBody.s[1][0]) / 2;
    this.rawBody.head[0] += shMidX * 0.75;
    for (const part of ['s', 'e', 'w', 'h', 'k', 'f'] as const) {
      this.rawBody[part][0][0] += shMidX * 0.75;
      this.rawBody[part][1][0] += shMidX * 0.75;
    }

    if (!this.judgedWall?.pose.lean) {
      this.homeDriftX = THREE.MathUtils.clamp(
        this.homeDriftX + (shMidX - this.homeDriftX) * dt * 0.5,
        -1,
        1,
      );
    }
  }

  private runAutoPilot(frontWall: ActiveWall | null): void {
    const dtDue = frontWall ? frontWall.due - this.tau : 9;
    const pose = frontWall && frontWall.landed && dtDue < (frontWall.pose.jump ? 0.95 : 1.65) ? frontWall.pose : null;
    const goal = pose ? buildTextbookFigure(pose, false) : NEUTRAL_FIGURE;
    const jumpDelayDrop = pose?.jump && dtDue > 0.36 ? -0.75 - 0.25 * THREE.MathUtils.clamp((0.95 - dtDue) * 3, 0, 1) : 0;

    this.rawBody.head = [goal.head[0], goal.head[1] + jumpDelayDrop];
    for (const part of ['s', 'e', 'w'] as const) {
      for (const s of [0, 1] as const) {
        this.rawBody[part][s] = [goal[part][s][0], goal[part][s][1] + jumpDelayDrop];
      }
    }

    if (pose) return;
    // Reach out for falling parachute stars in demo mode!
    for (const side of [0, 1] as const) {
      const sign = side ? 1 : -1;
      const star = this.treats.find((t) => t.live && !t.taken && t.x * sign > 0 && t.due - this.tau < 0.55);
      if (star) {
        this.rawBody.w[side] = [star.x, star.y];
        this.rawBody.e[side] = [(star.x + this.rawBody.s[side][0]) / 2, (star.y + this.rawBody.s[side][1]) / 2 - 0.15];
      }
    }
  }

  private runKeyboardPose(dt: number, frontWall: ActiveWall | null): void {
    // Simple jump arc for keyboard jump button
    if (this.input.keyJump && this.keyJumpHeight <= 0.01) {
      this.keyJumpVy = 4.6;
      this.input.keyJump = false;
    }
    if (this.keyJumpHeight > 0 || this.keyJumpVy > 0) {
      this.keyJumpVy -= 14 * dt;
      this.keyJumpHeight = Math.max(0, this.keyJumpHeight + this.keyJumpVy * dt);
      if (this.keyJumpHeight === 0) this.keyJumpVy = 0;
    }

    if (this.input.autoStrike && frontWall?.legible) {
      const goal = buildTextbookFigure(frontWall.pose, false);
      const jumpY = frontWall.pose.jump ? (this.keyJumpHeight > 0.1 ? 0 : -0.75) : 0;
      this.rawBody.head = [goal.head[0], goal.head[1] + jumpY];
      for (const part of ['s', 'e', 'w'] as const) {
        for (const s of [0, 1] as const) {
          this.rawBody[part][s] = [goal[part][s][0], goal[part][s][1] + jumpY];
        }
      }
      return;
    }

    // Otherwise allow manual lean/squat/jump + reach for kite stars
    const cx = this.input.lean * 2.1;
    const cy = this.keyJumpHeight > 0.05 ? this.keyJumpHeight : -this.input.duck * 0.95;
    this.rawBody.head = [cx, cy + 0.75];
    for (const side of [0, 1] as const) {
      const sign = side ? 1 : -1;
      this.rawBody.s[side] = [cx + 0.5 * sign, cy];
      this.rawBody.e[side] = [cx + 0.75 * sign, cy - 0.65];
      this.rawBody.w[side] = [cx + 0.85 * sign, cy - 1.35];
    }

    if (this.input.keyCatch || this.input.autoStrike) {
      for (const side of [0, 1] as const) {
        const sign = side ? 1 : -1;
        const star = this.treats.find((t) => t.live && !t.taken && t.x * sign > 0 && t.due - this.tau < 0.7);
        if (star) {
          this.rawBody.w[side] = [star.x, star.y];
          this.rawBody.e[side] = [(star.x + this.rawBody.s[side][0]) / 2, (star.y + this.rawBody.s[side][1]) / 2 - 0.15];
        }
      }
    }
  }

  private updateWalls(dt: number, stepMetres: number): void {
    const front = this.walls.find((w) => !w.result) ?? null;

    for (let i = this.walls.length - 1; i >= 0; i--) {
      const w = this.walls[i];
      const grp = w.board.group;

      if (this.phase === 'tutorial') {
        w.z = w.result === 'pass' ? w.z + 5.5 * dt : -3.8;
      } else if (w.result === 'fail') {
        w.z = w.after < 0.3 ? Math.min(w.z, -0.5) - 1.5 * dt : w.z + stepMetres;
      } else if (w.result === 'pass') {
        w.z += stepMetres;
      } else {
        w.z = this.metres - w.at;
      }

      // Drop new wall from the sky with squash-and-stretch bounce!
      if (!w.landed && this.tau >= w.drops && this.phase !== 'calibrating' && this.phase !== 'countdown') {
        if (w.kind === 'final' && w.fallen === 0) {
          this.emitCallout('金龙终局墙 · 长城巨星！', 'gold');
        }
        grp.visible = true;
        w.fallen += dt;
        const t = Math.min(1, w.fallen / 0.36);
        grp.position.y = 8 * (1 - t * t);
        if (t >= 1) {
          w.landed = true;
          w.fallen = 0;
          w.legible = w.kind !== 'secret';
          if (this.phase === 'running') this.audio.playWallThud();
          this.shake = Math.max(this.shake, 0.16);
          for (const ox of [-1.8, 0, 1.8]) {
            this.emitParticles(ox, 0.2, w.z + 0.3, 4, [0xfff8e7, 0xd6d3d1], 2.5, 0.22, 0.38, 2);
          }
          if (w.kind === 'march' && !this.parading) {
            this.parading = true;
            if (this.phase === 'running') this.audio.playParadeCue();
            this.emitCallout('长城鼓乐仪仗 · 连续摆拍！', 'gold');
          }
        }
      }

      // Perspective scale boost as wall approaches
      const approachT = THREE.MathUtils.clamp((-w.z - 1.2) / 8.5, 0, 1);
      const s = THREE.MathUtils.lerp(1.05, 1.55, approachT * approachT * (3 - 2 * approachT));
      grp.scale.setScalar(s);
      grp.position.z = w.z;

      if (w.landed) {
        w.fallen += dt;
        const jelly = Math.exp(-9 * w.fallen) * Math.cos(26 * w.fallen) * 0.15;
        grp.scale.set(s * (1 + 0.5 * jelly), s * (1 - jelly), s);
        grp.position.y = 0;
      }

      // Secret Mystery Box shake & reveal pop!
      if (w.kind === 'secret' && w.landed && !w.legible && !w.result) {
        const rem = w.due - this.tau;
        grp.rotation.z = 0.015 * Math.sin(38 * this.clock) * THREE.MathUtils.clamp(3 - rem, 0, 1);
        if (rem <= 1.75) {
          grp.rotation.z = 0;
          w.board.revealSecret();
          w.legible = true;
          if (this.phase === 'running') this.audio.playPop();
          this.emitParticles(0, 1.8, w.z + 0.4, 24, [0x9333ea, 0xfde047, 0xef4444], 7, 0.32, 0.75, 7);
        }
      }

      // Golden Finale Sunburst behind wall
      if (w.kind === 'final') {
        const showRay = w.landed && !w.result ? Math.min(1, 1.6 * w.fallen) : 0;
        this.sunburst.visible = showRay > 0;
        this.sunburst.position.set(0, 2.6, w.z - 1.2);
        this.sunburst.rotation.z = 0.35 * this.clock;
        this.sunburst.scale.setScalar(6.5 * showRay);
      }

      const isFront = w === front;
      w.board.updateVisuals(dt, this.clock, isFront && w.legible && this.verdict.all ? 1 : 0, isFront ? w.held : 0);

      // Arrival Resolution! (disabled in tutorial — tutorial passes only on pose hold/jump!)
      if (this.phase !== 'tutorial' && !w.result && this.tau >= w.due - 0.02) {
        this.resolveWall(w);
      }

      if (w.result) {
        w.after += dt;
        if (w.result === 'pass') w.board.animatePassOpen(dt);
        else w.board.animateFailFall(dt);

        if (w.z > 7 || w.after > 1.15) {
          w.board.hide();
          this.walls.splice(i, 1);
        }
      }
    }
  }

  private resolveWall(w: ActiveWall): void {
    const isJump = !!w.pose.jump;
    const passed = isJump
      ? this.clock - w.jumpedAt < 1.2 && w.matchedAt > w.jumpedAt - 0.5
      : this.clock - w.matchedAt < 0.32;

    if (!passed && isJump) {
      if (!w.reachedAt) w.reachedAt = this.clock;
      if (this.clock - w.reachedAt < 0.35) return; // 0.35s slow-mo jump grace window!
    }

    w.result = passed ? 'pass' : 'fail';
    const isRunning = this.phase === 'running';
    if (isRunning) this.wallsTotal++;

    if (passed) {
      const grade: 0 | 1 | 2 = isJump
        ? this.clock - w.jumpedAt < 0.65
          ? 2
          : 1
        : w.held >= 1
          ? 2
          : w.held >= 0.45
            ? 1
            : 0;

      if (isRunning) {
        this.wallsCleared++;
        this.combo++;
        this.maxCombo = Math.max(this.maxCombo, this.combo);
        this.moves += w.pose.duck || w.pose.jump ? 2 : 1;
        if (grade === 2) {
          this.perfects++;
          this.perfectStreak++;
        } else {
          this.perfectStreak = 0;
        }
        const basePts = [80, 100, 125][grade] + Math.min(40, this.combo * 5);
        const mult = w.kind === 'secret' ? 1.5 : w.kind === 'final' ? 2.5 : 1;
        this.score += Math.round(basePts * mult);
        this.audio.playPass(grade);
      }

      if (w.kind === 'final') {
        this.arena.transitionMood(MOODS.finale, 0.7);
        this.fireworkCount = 8;
        this.party = true;
        if (isRunning) this.audio.playFinale();
        this.emitCallout('长城巨星 · 完美收官！+300', 'gold');
      } else {
        const label =
          grade === 2
            ? this.perfectStreak >= 3
              ? `PERFECT ×${this.perfectStreak}!`
              : 'PERFECT!'
            : grade === 1
              ? 'GREAT!'
              : !isJump && w.held < 0.2
                ? 'PHEW! 险过!'
                : 'GOOD!';
        this.emitCallout(label, grade === 2 ? 'gold' : grade === 1 ? 'green' : 'sky');
      }

      this.bounce = 1;
      if (grade === 2) this.whirl = 1;
      this.fovKick = 3.5 + grade * 1.5;
      this.emitParticles(this.avatar.getWorldX(), 1.5, -0.2, 24 + grade * 10, CONFETTI_COLORS, 7.5, 0.34, 0.9, 6.5);
    } else {
      if (isRunning) {
        this.hits++;
        this.combo = 0;
        this.perfectStreak = 0;
        this.audio.playMiss();
      }
      if (w.kind === 'march') this.marchClean = false;
      this.daze = 1;
      this.shake = 0.55;
      this.emitCallout('差一点！再接再厉', 'rose');
      this.emitParticles(this.avatar.getWorldX(), 1.4, 0, 18, [0xfbbf24, 0xffffff, 0xef4444], 5, 0.26, 0.7, 9);
    }

    if (w.kind === 'march' && --this.marchLeft <= 0) {
      this.parading = false;
      if (this.marchClean && isRunning) {
        this.score += 120;
        this.emitCallout('鼓乐连墙全通！+120', 'gold');
      }
    }
  }

  private updateKiteAndStars(dt: number, isDemo: boolean): void {
    // Launch Wooden Kite Airship!
    if (this.tau >= this.flightFrom) {
      this.flightFrom = Infinity;
      this.flightTimer = 0;
      if (!isDemo) this.audio.playPerfectBell();
      this.emitCallout('木鸢空投 · 挥手磁吸福星！', 'gold');
    }

    this.kite.group.visible = this.flightTimer >= 0;
    if (this.flightTimer >= 0) {
      this.flightTimer += dt;
      if (this.flightTimer > 4.4) {
        this.flightTimer = -1;
      } else {
        const b = this.flightTimer;
        const d = this.flightDir;
        const enter = (1 - Math.min(1, b / 0.8)) ** 2;
        const exit = THREE.MathUtils.clamp((b - 3.2) / 1.2, 0, 1) ** 2;
        const wave = 2.3 * b;
        this.kite.group.position.set(
          d * (1.25 * Math.sin(wave) + 1.6 * enter + 5 * exit),
          2.65 + 3.4 * enter + 10 * exit + 0.12 * Math.sin(2.4 * this.clock),
          -5.5 + 13 * enter - 16 * exit,
        );
        this.kite.group.rotation.set(
          d * Math.cos(wave) * 0.32,
          Math.PI / 2 - d * (0.4 * Math.cos(wave) * (1 - enter) + 0.5 * exit),
          0.65 * exit - 0.3 * enter,
          'YZX',
        );
        this.kite.propeller.rotation.x = 32 * this.clock;
      }
    }

    // Update 6 Parachute Stars, Magnetic Suction Flight, Target Rings & Impact Shockwaves!
    let liveCount = 0;
    let ringCount = 0;
    for (let i = 0; i < this.treats.length; i++) {
      const t = this.treats[i];
      if (!t.live) {
        this.tmpObj.position.set(0, -100, 0);
        this.tmpObj.scale.setScalar(0.001);
        this.tmpObj.updateMatrix();
        this.airdropMesh.setMatrixAt(i, this.tmpObj.matrix);
        this.starRingMesh.setMatrixAt(i, this.tmpObj.matrix);
        continue;
      }

      const rem = t.due - this.tau;
      if (rem > 1.25 && t.magnetSide === -1 && t.taken === 0) {
        t.from.copy(this.kite.group.position);
      }

      const frac = THREE.MathUtils.clamp(rem / 1.25, 0, 1);
      const q = frac * frac;
      let sx = THREE.MathUtils.lerp(t.x * POSE_SCALE, t.from.x, q) + 0.05 * Math.sin(2.2 * this.clock + t.turn);
      let sy =
        THREE.MathUtils.lerp(poseUnitToWorldY(t.y) - 0.1, t.from.y + 0.5, q) +
        0.85 * Math.sin(frac * Math.PI);
      let sz = THREE.MathUtils.lerp(0.05, t.from.z + 1.1, q);

      let scale = 1;
      let spinBoost = 1.1;
      let showRing = false;
      let ringScale = 1;
      let ringX = sx;
      let ringY = sy;
      let ringZ = sz + 0.05;

      if (t.taken > 0) {
        // STAGE 2: IMPACT CELEBRATION! Star pops & rockets up from palm while golden shockwave ring bursts outward!
        t.taken += dt;
        if (t.taken > 0.42) {
          t.live = false;
          t.catchable = false;
          this.starsDroppedInWave++;
          if (this.starsDroppedInWave >= 6 && !isDemo) {
            if (this.starsCaughtInWave >= 6) {
              this.score += 80;
              this.audio.playStarAllClear();
              this.emitCallout('★ 福星全收！完美 +80', 'gold');
            } else if (this.starsCaughtInWave > 0) {
              this.emitCallout(`空投结束 · 摘得 ${this.starsCaughtInWave}/6 颗福星！`, 'sky');
            }
          }
          this.pushStats(true);
          continue;
        }
        const p = t.taken / 0.42;
        sx = t.catchPos.x;
        sy = t.catchPos.y + p * 1.45;
        sz = t.catchPos.z;
        scale = p < 0.28 ? 1.15 + p * 2.2 : Math.max(0.01, (1 - p) * 2.45);
        spinBoost = 18;
        // Expanding golden shockwave ring right at your palm!
        showRing = p < 0.72;
        ringX = t.catchPos.x;
        ringY = t.catchPos.y;
        ringZ = t.catchPos.z + 0.08;
        ringScale = 0.75 + p * 3.0;
      } else if (t.magnetSide !== -1) {
        // STAGE 1: MAGNETIC SUCTION FLIGHT! Star visibly zips straight into your palm with sparkle trail!
        t.magnetT = Math.min(1, t.magnetT + dt / 0.16);
        const ease = t.magnetT * t.magnetT * (3 - 2 * t.magnetT);
        this.avatar.getHandWorldPosition(t.magnetSide, this.tmpHand);
        sx = THREE.MathUtils.lerp(t.magnetStart.x, this.tmpHand.x, ease);
        sy = THREE.MathUtils.lerp(t.magnetStart.y, this.tmpHand.y, ease) + Math.sin(ease * Math.PI) * 0.28;
        sz = THREE.MathUtils.lerp(t.magnetStart.z, this.tmpHand.z, ease);
        scale = 1.05 + 0.25 * ease;
        spinBoost = 14;
        showRing = true;
        ringX = sx;
        ringY = sy;
        ringZ = sz + 0.06;
        ringScale = 1.1 - 0.5 * ease;

        // Golden trail sparkles while zipping into your hand
        if (Math.random() < 0.75) {
          this.emitParticles(sx, sy, sz, 2, [0xfde047, 0xffffff], 1.8, 0.16, 0.28, 1.5);
        }

        if (t.magnetT >= 1) {
          t.taken = 0.001;
          t.catchPos.copy(this.tmpHand);
          this.starsCaughtInWave++;
          if (t.magnetSide === 0) this.snapPopL = 1;
          else this.snapPopR = 1;
          this.bounce = Math.max(this.bounce, 0.55);
          this.fovKick = Math.max(this.fovKick, 2.4);
          if (!isDemo) {
            this.starsCaught++;
            this.score += 25;
            this.moves++;
            this.audio.playCatchStar(this.starsCaughtInWave);
            this.emitCallout(`★ 磁吸摘星！+25 (${this.starsCaughtInWave}/6)`, 'gold');
          }
          this.emitParticles(
            this.tmpHand.x,
            this.tmpHand.y,
            this.tmpHand.z + 0.08,
            24,
            [0xfde047, 0xfbbf24, 0xffffff, 0x22c55e],
            7.0,
            0.3,
            0.72,
            4.5,
          );
          this.pushStats(true);
        }
      } else {
        // Hovering / Parachuting state — wide magnetic capture field!
        scale = THREE.MathUtils.clamp((1.25 - rem) * 4, 0, 1);
        t.catchable = rem < 0.85 && rem > -1.55;
        if (rem < -1.55) {
          // MISSED animation: clearly drops down and fades out
          const missP = -(rem + 1.55) * 2.2;
          sy -= missP * 1.2;
          scale = Math.max(0, 1 - missP);
          if (scale === 0) {
            t.live = false;
            t.catchable = false;
            this.starsDroppedInWave++;
            if (this.starsDroppedInWave >= 6 && !isDemo && this.starsCaughtInWave > 0) {
              this.emitCallout(`空投结束 · 摘得 ${this.starsCaughtInWave}/6 颗福星！`, 'sky');
            }
            this.pushStats(true);
            continue;
          }
        }

        // Wide Magnetic Capture Detection: raising or waving a hand anywhere toward the star snaps it in!
        if (t.catchable && this.phase !== 'calibrating' && this.phase !== 'countdown') {
          const fig = this.input.camera && !isDemo ? this.rawBody : this.displayFigure;
          let bestSide: -1 | 0 | 1 = -1;
          let bestScore = Infinity;

          for (const side of [0, 1] as const) {
            const [shX, shY] = fig.s[side];
            const [ex, ey] = fig.e[side];
            const [wx, wy] = fig.w[side];
            const len = Math.hypot(wx - ex, wy - ey) || 1;
            const tipX = wx + ((wx - ex) / len) * 0.35;
            const tipY = wy + ((wy - ey) / len) * 0.35;
            const dist = Math.min(
              Math.hypot(tipX - t.x, tipY - t.y),
              Math.hypot(wx - t.x, wy - t.y),
              Math.hypot(ex - t.x, ey - t.y),
            );

            // Check if player raised or extended this arm out (not resting straight down)
            const handLifted = wy > shY - 0.35 || Math.abs(wx - shX) > 0.65;
            const sameSide = (side === 0 && t.x < 0) || (side === 1 && t.x > 0);
            const magnetRadius = sameSide && handLifted ? 2.25 : 1.72;

            if (dist < magnetRadius && dist < bestScore) {
              bestScore = dist;
              bestSide = side;
            }
          }

          if (bestSide !== -1) {
            t.magnetSide = bestSide;
            t.magnetT = 0.001;
            t.catchable = false;
            t.magnetStart.set(sx, sy, sz);
            if (!isDemo) this.audio.playStarMagnetPull();
          }
        }

        if (t.catchable) {
          showRing = true;
          ringX = sx;
          ringY = sy;
          ringZ = sz + 0.05;
          ringScale = 0.96 + 0.18 * Math.sin(12 * this.clock + i);
        }
      }

      liveCount++;
      const pulse = t.catchable ? 1.08 + 0.1 * Math.sin(14 * this.clock + i) : 1;
      this.tmpObj.position.set(sx, sy, sz);
      this.tmpObj.rotation.set(0, t.turn + spinBoost * this.clock, 0.14 * Math.sin(2.5 * this.clock + t.turn));
      this.tmpObj.scale.setScalar(0.96 * scale * pulse);
      this.tmpObj.updateMatrix();
      this.airdropMesh.setMatrixAt(i, this.tmpObj.matrix);

      if (showRing) {
        ringCount++;
        this.tmpObj.position.set(ringX, ringY, ringZ);
        this.tmpObj.rotation.set(0, 0, this.clock * (t.taken > 0 ? 9 : 2.8));
        this.tmpObj.scale.setScalar(ringScale);
        this.tmpObj.updateMatrix();
        this.starRingMesh.setMatrixAt(i, this.tmpObj.matrix);
      } else {
        this.tmpObj.position.set(0, -100, 0);
        this.tmpObj.scale.setScalar(0.001);
        this.tmpObj.updateMatrix();
        this.starRingMesh.setMatrixAt(i, this.tmpObj.matrix);
      }
    }

    this.airdropMesh.visible = liveCount > 0;
    this.starRingMesh.visible = ringCount > 0;
    if (liveCount > 0) this.airdropMesh.instanceMatrix.needsUpdate = true;
    if (ringCount > 0) this.starRingMesh.instanceMatrix.needsUpdate = true;
  }

  private updateDrumParade(dt: number): void {
    const target = this.parading ? 1 : 0;
    if (this.paradeBlend === 0 && target === 0) {
      this.drummers.visible = false;
      return;
    }
    this.paradeBlend = THREE.MathUtils.clamp(this.paradeBlend + (target ? 1.4 : -1.5) * dt, 0, 1);
    this.drummers.visible = this.paradeBlend > 0.01;

    const beat = this.clock * Math.PI * 2.5;
    for (let i = 0; i < 8; i++) {
      const side = i % 2 ? 1 : -1;
      const rank = Math.floor(i / 2);
      const f = THREE.MathUtils.clamp(1.8 * this.paradeBlend - 0.18 * rank, 0, 1);
      const hop = 1.4 * Math.sin(f * Math.PI);
      const x = side * THREE.MathUtils.lerp(5.2, 3.25, f);
      const y = hop + 0.08 * Math.abs(Math.sin(beat + i));
      const z = -1.0 - rank * 3.2;

      this.tmpObj.position.set(x, y, z);
      this.tmpObj.rotation.set(0, -side * 0.85, 0.06 * Math.sin(beat + i));
      this.tmpObj.scale.setScalar(f > 0 ? 1.0 : 0.001);
      this.tmpObj.updateMatrix();
      this.drummers.setMatrixAt(i, this.tmpObj.matrix);
    }
    this.drummers.instanceMatrix.needsUpdate = true;
  }

  private updateParticlesAndFireworks(dt: number): void {
    if (this.fireworkCount > 0) {
      const prev = Math.floor(this.fireworkCount);
      this.fireworkCount = Math.max(0, this.fireworkCount - 2.6 * dt);
      if (Math.floor(this.fireworkCount) < prev) {
        const fx = (prev % 2 ? 1 : -1) * (2.5 + Math.random() * 4);
        const fy = 4.2 + Math.random() * 2.2;
        const fz = -12 - Math.random() * 5;
        this.emitParticles(fx, fy, fz, 26, [CONFETTI_COLORS[prev % CONFETTI_COLORS.length], 0xffd23f, 0xffffff], 8, 0.42, 1.0, 3.5);
        if (this.phase === 'running') this.audio.playPop();
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy -= p.gravity * dt;
      p.x += p.vx * dt;
      p.y = Math.max(0.05, p.y + p.vy * dt);
      p.z += p.vz * dt;
    }

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (p) {
        const s = p.size * (p.life / p.maxLife);
        this.tmpObj.position.set(p.x, p.y, p.z);
        this.tmpObj.rotation.set(p.life * 8, p.life * 6, p.life * 4);
        this.tmpObj.scale.setScalar(Math.max(0.001, s));
        this.tmpObj.updateMatrix();
        this.particleMesh.setMatrixAt(i, this.tmpObj.matrix);
        this.particleMesh.setColorAt(i, p.color);
      } else {
        this.tmpObj.position.set(0, -100, 0);
        this.tmpObj.scale.setScalar(0.001);
        this.tmpObj.updateMatrix();
        this.particleMesh.setMatrixAt(i, this.tmpObj.matrix);
      }
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
  }

  private updateCamera(dt: number): void {
    const portrait = this.camera.aspect < 0.95;
    const baseY = portrait ? 3.85 : 3.45;
    const baseZ = portrait ? 5.25 : 4.8;
    const baseLookY = portrait ? 1.45 : 1.3;

    this.shake = Math.max(0, this.shake - dt * 2.2);
    this.fovKick += (0 - this.fovKick) * Math.min(1, dt * 5);

    const sx = this.shake > 0 ? (Math.random() - 0.5) * 0.35 * this.shake : 0;
    const sy = this.shake > 0 ? (Math.random() - 0.5) * 0.28 * this.shake : 0;

    const e = Math.min(1, 6 * dt);
    const shMidY = THREE.MathUtils.clamp((this.displayFigure.s[0][1] + this.displayFigure.s[1][1]) / 2, -1, 1);
    this.camera.position.x += (0.34 * this.avatar.getWorldX() + sx - this.camera.position.x) * e;
    this.camera.position.y += (baseY + 0.16 * shMidY + sy - this.camera.position.y) * e;
    this.camera.position.z = baseZ;
    this.camera.lookAt(0.55 * this.camera.position.x, baseLookY, -6);

    const baseFov = portrait ? 70 : 56;
    const nextFov = baseFov + this.fovKick;
    if (Math.abs(nextFov - this.camera.fov) > 0.02) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
  }

  private buildStats(): GameStats {
    const front = this.walls.find((w) => !w.result);
    const moodLabel = this.party
      ? MOODS.finale.label
      : [MOODS.dawn.label, MOODS.sunset.label, MOODS.lantern.label][this.tierLevel];

    const airdropActive = this.flightTimer >= 0 || this.treats.some((t) => t.live);
    return {
      score: Math.round(this.score),
      wallsCleared: this.wallsCleared,
      wallsTotal: this.wallsTotal,
      perfects: this.perfects,
      perfectStreak: this.perfectStreak,
      starsCaught: this.starsCaught,
      airdropActive,
      airdropCaught: this.starsCaughtInWave,
      combo: this.combo,
      maxCombo: this.maxCombo,
      hits: this.hits,
      calories: this.elapsed * 0.11 + this.moves * 0.42,
      elapsed: this.elapsed,
      duration: this.duration,
      stageLabel: moodLabel,
      currentPoseName: front?.legible
        ? front.pose.name
        : airdropActive
          ? '★ 挥手磁吸福星！'
          : front?.kind === 'secret'
            ? '神秘锦盒墙 ?'
            : '准备接招',
      currentPoseEn: front?.legible
        ? front.pose.enName
        : airdropActive
          ? 'WAVE HANDS TO MAGNET-CATCH'
          : front?.kind === 'secret'
            ? 'MYSTERY WALL'
            : 'GET READY',
      holdProgress: front?.held ?? 0,
      verdict: {
        body: this.verdict.body,
        arms: [this.verdict.arms[0], this.verdict.arms[1]],
        all: this.verdict.all,
      },
      callout: this.activeCallout,
      tutorialIndex: this.tutorialIndex,
      tutorialTotal: TUTORIAL_POSES.length,
      tutorialHint: front?.pose ? POSE_HINTS[front.pose.id] ?? '模仿墙面剪影摆出相同姿势！' : '',
      tutorialCompleted: this.tutorialCompleted,
    };
  }

  private pushStats(force: boolean): void {
    if (!force && this.phase !== 'running' && this.phase !== 'tutorial' && this.phase !== 'ended') return;
    const s = this.buildStats();
    const timeTick = s.duration > 0 ? Math.ceil(s.duration - s.elapsed) : Math.floor(s.elapsed);
    const key = `${s.score}|${timeTick}|${s.currentPoseName}|${Math.round(s.holdProgress * 20)}|${s.verdict.body ? 1 : 0}${s.verdict.arms[0] ? 1 : 0}${s.verdict.arms[1] ? 1 : 0}|${s.callout?.id ?? 0}|${s.stageLabel}|${s.airdropActive ? 1 : 0}:${s.airdropCaught}|${s.tutorialIndex}:${s.tutorialCompleted ? 1 : 0}`;
    if (!force && key === this.lastSentStatsKey) return;
    this.lastSentStatsKey = key;
    this.callbacks.onStats(s);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.avatar.dispose();
    this.envRenderTarget?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
