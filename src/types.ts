export type PlayerCount = 1 | 2;

export type ControlMode = 'camera' | 'keyboard';

export type PoseModelTier = 'full' | 'lite';

export type GamePhase =
  | 'lobby'
  | 'calibrating'
  | 'tutorial'
  | 'countdown'
  | 'running'
  | 'paused'
  | 'ended';

export type FramingAdvice =
  | null
  | 'head'
  | 'back'
  | 'closer'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'hands'
  | 'lower';

export type WallSkin =
  | 'redGold'
  | 'bluePorcelain'
  | 'jadeBamboo'
  | 'sunsetSilk'
  | 'imperialGate'
  | 'greatWallBrick'
  | 'festivalBand'
  | 'goldDragon';

export type LegPose =
  | 'stand'
  | 'wide'
  | 'sumo'
  | 'together'
  | 'tuck'
  | 'star'
  | 'tree'
  | 'kick'
  | 'lunge';

export type ArmPoseKey =
  | 'up'
  | 'high'
  | 'out'
  | 'low'
  | 'down'
  | 'flex'
  | 'hang'
  | 'wave'
  | 'ears'
  | 'prayer'
  | 'rocket'
  | 'dab'
  | 'dabShort'
  | 'guard'
  | 'chin'
  | 'flipper'
  | 'over'
  | 'crown';

export type ArmSpec = ArmPoseKey | ArmPoseKey[];

export interface PoseDef {
  id: string;
  name: string;
  enName: string;
  arms: [ArmSpec, ArmSpec] | null;
  legs?: LegPose;
  duck?: number;
  lean?: number;
  jump?: boolean;
  mirror?: boolean;
  flip?: boolean;
  skin: WallSkin;
}

export type Vec2Tuple = [number, number];

export interface StickFigure {
  head: Vec2Tuple;
  s: [Vec2Tuple, Vec2Tuple]; // shoulders [left, right]
  e: [Vec2Tuple, Vec2Tuple]; // elbows [left, right]
  w: [Vec2Tuple, Vec2Tuple]; // wrists [left, right]
  h: [Vec2Tuple, Vec2Tuple]; // hips [left, right]
  k: [Vec2Tuple, Vec2Tuple]; // knees [left, right]
  f: [Vec2Tuple, Vec2Tuple]; // feet [left, right]
}

export interface JointPoint {
  x: number;
  y: number;
  seen: boolean;
}

export interface WorldArmHint {
  ex: number;
  ey: number;
  wx: number;
  wy: number;
  valid: boolean;
}

export interface PlayerBodyInput {
  camera: boolean;
  lean: number;
  duck: number;
  /** Optional real hip-based drop (shoulder-width units) when hips 23/24 are clearly tracked. */
  hipDrop: number | null;
  holdLow: boolean;
  /** Keyboard/debug helper: strike current target pose automatically */
  autoStrike: boolean;
  /** Keyboard/debug helper: trigger jump */
  keyJump: boolean;
  /** Keyboard/debug helper: reach hands up/side to catch kite stars */
  keyCatch: boolean;
  /** True when knees/ankles are clearly visible in webcam frame for real-leg tracking. */
  hasLowerBody: boolean;
  /** Number of visible landmarks out of 33 for live UI telemetry. */
  visibleLandmarkCount: number;
  /** 3D metric worldLandmarks arm vectors (normalized by 3D shoulder width) to resist foreshortening. */
  worldArms: [WorldArmHint, WorldArmHint];
  joints: {
    head: JointPoint;
    shoulders: [JointPoint, JointPoint];
    elbows: [JointPoint, JointPoint];
    wrists: [JointPoint, JointPoint];
    hips: [JointPoint, JointPoint];
    knees: [JointPoint, JointPoint];
    ankles: [JointPoint, JointPoint];
  };
}

export interface PoseVerdict {
  body: boolean;
  arms: [boolean, boolean];
  all: boolean;
}

export interface NormalizedLandmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface PlayerPoseStatus {
  calibrated: boolean;
  calibrationProgress: number;
  advice: FramingAdvice;
  matched: boolean;
  trackedJoints: number;
  fullBody: boolean;
}

export interface PoseTelemetry {
  p1: PlayerPoseStatus;
  p2: PlayerPoseStatus;
  pauseHoldProgress: number;
  fps: number;
  latencyMs: number;
  backend: 'direct-gpu' | 'worker-gpu' | 'worker-cpu' | 'none';
  modelTier: PoseModelTier;
  lockStatus: {
    locked: boolean;
    present: boolean;
    bystanderCount: number;
    statusText: 'locked' | 'waiting' | 'hijack-blocked' | 'unlocked';
  };
}

export interface CalloutEvent {
  id: number;
  text: string;
  tone: 'gold' | 'green' | 'sky' | 'rose';
}

export interface GameStats {
  score: number;
  wallsCleared: number;
  wallsTotal: number;
  perfects: number;
  perfectStreak: number;
  starsCaught: number;
  airdropActive: boolean;
  airdropCaught: number;
  combo: number;
  maxCombo: number;
  hits: number;
  calories: number;
  elapsed: number;
  duration: number;
  stageLabel: string;
  currentPoseName: string;
  currentPoseEn: string;
  holdProgress: number; // 0..1
  verdict: PoseVerdict;
  callout: CalloutEvent | null;
  tutorialIndex: number;
  tutorialTotal: number;
  tutorialHint: string;
  tutorialCompleted: boolean;
}

export type CharacterPresetId =
  | 'classic'
  | 'terracotta'
  | 'wukong'
  | 'ultraman'
  | 'ironman'
  | 'michelle'
  | 'soldier';

export interface CharacterInfo {
  id: string;
  presetId?: CharacterPresetId;
  name: string;
  isCustomGltf: boolean;
  hasHumanoidRig: boolean;
  detectedBones: string[];
  facingOffsetY: number;
  scaleMultiplier: number;
}
