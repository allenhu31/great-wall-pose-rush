import type {
  ArmPoseKey,
  ArmSpec,
  LegPose,
  PoseDef,
  PoseVerdict,
  StickFigure,
  Vec2Tuple,
  WorldArmHint,
} from '../types';

/** Shoulder shrug compensation constant (when raising arms overhead, shoulders naturally lift). */
export const SHRUG_COMP = 0.12;
/** World meters per shoulder-width unit. */
export const POSE_SCALE = 0.36;
export const GROUND_Y_UNITS = -3.72;

export function poseUnitToWorldY(unitY: number): number {
  return (unitY - GROUND_Y_UNITS) * POSE_SCALE;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Standard arm pose targets: [elbowOffset, wristOffset] relative to shoulder (for right side +X; left mirrors X). */
export const ARM_TARGETS: Record<ArmPoseKey, [Vec2Tuple, Vec2Tuple]> = {
  up: [[0.2, 0.75], [0.3, 1.5]],
  high: [[0.55, 0.55], [1.1, 1.1]],
  out: [[0.75, 0], [1.5, 0]],
  low: [[0.55, -0.55], [1.1, -1.05]],
  down: [[0.2, -0.75], [0.25, -1.5]],
  flex: [[0.8, 0.05], [0.7, 0.85]],
  hang: [[0.8, 0], [0.85, -0.75]],
  wave: [[0.6, 0.5], [0.75, 1.3]],
  ears: [[0.65, 0.45], [-0.1, 0.9]],
  prayer: [[0.4, 0.75], [-0.42, 1.4]],
  rocket: [[0.12, 0.8], [-0.4, 1.5]],
  dab: [[-0.45, 0.6], [-1.15, 0.95]],
  dabShort: [[-0.4, 0.3], [-0.95, 0.5]],
  guard: [[0.15, -0.7], [-0.4, -0.3]],
  chin: [[0.3, -0.55], [-0.3, 0.35]],
  flipper: [[0.3, -0.75], [0.7, -1.3]],
  over: [[-0.25, 0.75], [-1.0, 1.25]],
  crown: [[0.45, 0.6], [0, 1.3]],
};

/** Slightly exaggerated / readable silhouette targets used for wall cutouts & textbook poses. */
export const WALL_ARM_TARGETS: Partial<Record<ArmPoseKey, [Vec2Tuple, Vec2Tuple]>> = {
  up: [[0.5, 0.7], [0.78, 1.6]],
  ears: [[1.1, 0.55], [0.42, 1.55]],
  flex: [[0.98, 0], [1.08, 0.95]],
  hang: [[0.85, -0.04], [0.9, -0.92]],
  prayer: [[0.85, 0.85], [-0.36, 1.95]],
  rocket: [[0.62, 1.0], [-0.34, 2.05]],
  over: [[0.42, 1.2], [-0.85, 1.95]],
  crown: [[0.95, 0.72], [0.05, 1.8]],
  guard: [[0.6, -0.55], [0.2, 0.05]],
  chin: [[0.65, -0.45], [0.25, 0.3]],
};

/** 7 Easy Great Wall Poses */
export const EASY_POSES: PoseDef[] = [
  { id: 'stars', name: '揽月摘星', enName: 'REACH FOR STARS', arms: [['high', 'up'], ['high', 'up']], legs: 'wide', skin: 'redGold' },
  { id: 'panda', name: '功夫熊猫抱', enName: 'PANDA HUG', arms: [['out', 'low'], ['out', 'low']], legs: 'wide', skin: 'jadeBamboo' },
  { id: 'wave', name: '烽火挥手', enName: 'WAVE HELLO', arms: [['down', 'flipper'], ['wave', 'up', 'high']], mirror: true, skin: 'redGold' },
  { id: 'strong', name: '大侠霸气', enName: 'SUPERSTRONG', arms: [['flex', 'wave'], ['flex', 'wave']], skin: 'imperialGate' },
  { id: 'robot', name: '机关木偶', enName: 'ROBOT DANCE', arms: [['hang', 'low', 'flipper'], ['flex', 'wave']], mirror: true, skin: 'sunsetSilk' },
  { id: 'frog', name: '灵蛙深蹲', enName: 'FROG SQUAT', arms: null, duck: 0.95, skin: 'bluePorcelain' },
  { id: 'dodge', name: '凌波闪避', enName: 'DODGE STEP', arms: null, lean: 1, mirror: true, skin: 'jadeBamboo' },
];

/** 8 Medium Great Wall Poses */
export const MEDIUM_POSES: PoseDef[] = [
  { id: 'tada', name: '大展宏图', enName: 'TA-DA!', arms: [['low', 'flipper'], ['low', 'flipper']], legs: 'together', skin: 'jadeBamboo' },
  { id: 'bunny', name: '玉兔竖耳', enName: 'BUNNY EARS', arms: [['ears', 'crown', 'flex'], ['ears', 'crown', 'flex']], skin: 'sunsetSilk' },
  { id: 'dab', name: '长城炫舞', enName: 'PARTY DAB', arms: [['high', 'up'], ['dab', 'dabShort', 'over']], mirror: true, skin: 'sunsetSilk' },
  { id: 'jumpjoy', name: '御风起跳', enName: 'JUMP FOR JOY!', arms: null, jump: true, legs: 'tuck', skin: 'redGold' },
  { id: 'penguin', name: '企鹅摇摆', enName: 'PENGUIN WADDLE', arms: [['flipper', 'low'], ['flipper', 'low']], lean: 1, legs: 'together', mirror: true, skin: 'bluePorcelain' },
  { id: 'crane', name: '白鹤亮翅', enName: 'AIRPLANE', arms: [['high', 'up', 'out'], ['low', 'flipper', 'down']], mirror: true, skin: 'imperialGate' },
  { id: 'crab', name: '铁桥马步', enName: 'CRAB SQUAT', arms: [['out', 'low'], ['out', 'low']], duck: 0.95, legs: 'wide', skin: 'bluePorcelain' },
  { id: 'yay', name: '欢呼飞跃', enName: 'SAY YAY!', arms: [['up', 'high'], ['up', 'high']], jump: true, legs: 'tuck', skin: 'redGold' },
];

/** 8 Hard Great Wall Poses */
export const HARD_POSES: PoseDef[] = [
  { id: 'tree', name: '金鸡独立', enName: 'YOGA TREE', arms: [['prayer', 'rocket', 'up'], ['prayer', 'rocket', 'up']], legs: 'tree', mirror: true, skin: 'jadeBamboo' },
  { id: 'kick', name: '旋风侧踢', enName: 'KARATE KICK', arms: [['guard', 'chin', 'flex'], ['out', 'high', 'low']], legs: 'kick', mirror: true, skin: 'imperialGate' },
  { id: 'sumo', name: '力拔山河', enName: 'SUMO STOMP', arms: [['low', 'flipper', 'out'], ['low', 'flipper', 'out']], duck: 0.95, legs: 'sumo', skin: 'greatWallBrick' },
  { id: 'ninja', name: '踏雪弓步', enName: 'NINJA SLIDE', arms: null, duck: 0.6, lean: 1, legs: 'lunge', mirror: true, skin: 'bluePorcelain' },
  { id: 'disco', name: '一指乾坤', enName: 'DISCO POINT', arms: [['down', 'flipper', 'hang'], ['high', 'up', 'wave']], lean: -1, mirror: true, skin: 'redGold' },
  { id: 'starjump', name: '星耀长空', enName: 'STAR JUMP!', arms: [['high', 'up'], ['high', 'up']], jump: true, legs: 'star', skin: 'sunsetSilk' },
  { id: 'rocket', name: '冲天一跃', enName: 'ROCKET LAUNCH', arms: [['rocket', 'prayer', 'up'], ['rocket', 'prayer', 'up']], duck: 0.95, skin: 'greatWallBrick' },
  { id: 'rainbow', name: '长虹贯日', enName: 'RAINBOW', arms: [['over', 'prayer', 'up'], ['crown', 'ears', 'up']], mirror: true, skin: 'sunsetSilk' },
];

/** Golden Finale Pose (#24) */
export const FINALE_POSE: PoseDef = {
  id: 'superstar',
  name: '长城巨星',
  enName: 'GREAT WALL SUPERSTAR',
  arms: [['high', 'up'], ['high', 'up']],
  legs: 'wide',
  skin: 'goldDragon',
};

export const POSE_TIERS: PoseDef[][] = [EASY_POSES, MEDIUM_POSES, HARD_POSES];
export const ALL_POSES: PoseDef[] = [...EASY_POSES, ...MEDIUM_POSES, ...HARD_POSES];
export const TUTORIAL_POSES: PoseDef[] = [...ALL_POSES, FINALE_POSE];

/** Concise Chinese coaching hints for every pose in Beginner Tutorial mode (matching wall cutout left/right). */
export const POSE_HINTS: Record<string, string> = {
  stars: '站直，双手高举向斜上方张开（像摘星星一样）',
  panda: '站直，双臂向身体左右两侧大大张开（T 字大拥抱）',
  wave: '左手自然放下，右手举高挥手打招呼！',
  strong: '双臂向两侧平举并屈肘向上握拳，展示大力士肌肉！',
  robot: '保持站直！左臂平伸并向下弯 90°，右臂平伸并向上弯 90°（与墙面同侧）',
  frog: '保持双手放松，身体向下深蹲！',
  dodge: '保持站直，身体向右侧大幅跨步或侧倾躲闪',
  tada: '站直，双臂向斜下方 45° 张开（亮相定格）',
  bunny: '双手抬到头顶两侧，屈肘比出兔子耳朵',
  dab: '左臂向左上伸直，右臂向左上方斜举过额头（酷炫 Dab！）',
  jumpjoy: '双脚轻盈向上起跳离开地面！',
  penguin: '双手斜下微张像企鹅翅膀，同时身体向右侧倾斜',
  crane: '左臂向左上高举，右臂向右下斜伸（白鹤亮翅）',
  crab: '向下深蹲的同时，双臂向两侧水平打开！',
  yay: '双手高举过头顶的同时向上起跳欢呼！',
  tree: '双手在头顶合十（像树尖），单腿视觉会自动配合！',
  kick: '左臂收于胸前护架，右臂向右平伸出拳（自动配侧踢腿）',
  sumo: '双臂斜下撑开，身体用力向下深蹲（相扑扎马步）',
  ninja: '一边向下半蹲，一边向右侧跨步闪避！',
  disco: '左臂放下，右臂指向右上方，同时身体向左侧倾斜',
  starjump: '双手向斜上方大张开，同时向上起跳！',
  rocket: '向下深蹲蓄力，同时双手高举过头顶并拢（火箭发射）',
  rainbow: '双臂举过头顶一起偏向右侧，划出一道彩虹弧线',
  superstar: '终极绝招！双手高举斜上大张开，光芒万丈！',
};

/** Rhythmic Drum Parade sequences (A-B-A-B-C) */
export const MARCH_SEQUENCES: PoseDef[][] = [
  [EASY_POSES[0], EASY_POSES[1], EASY_POSES[3]],
  [EASY_POSES[3], MEDIUM_POSES[0], EASY_POSES[0]],
  [EASY_POSES[1], EASY_POSES[3], EASY_POSES[0]],
  [MEDIUM_POSES[0], EASY_POSES[0], EASY_POSES[1]],
].map((seq) => seq.map((p) => ({ ...p, skin: 'festivalBand' })));

export function computeLegs(
  centerX: number,
  shoulderY: number,
  legPose: LegPose = 'stand',
  dir = 1,
): Pick<StickFigure, 'h' | 'k' | 'f'> {
  const hipY = shoulderY - 1.08;
  const squatFactor = clamp(-shoulderY / 0.9, 0, 1);
  const activeSide = dir > 0 ? 1 : 0;

  const h: [Vec2Tuple, Vec2Tuple] = [[0, 0], [0, 0]];
  const k: [Vec2Tuple, Vec2Tuple] = [[0, 0], [0, 0]];
  const f: [Vec2Tuple, Vec2Tuple] = [[0, 0], [0, 0]];

  for (const side of [0, 1] as const) {
    const sign = side ? 1 : -1;
    h[side] = [centerX + 0.3 * sign, hipY];

    const setLeg = (kx: number, ky: number, fx: number, fy: number) => {
      k[side] = [kx, ky];
      f[side] = [fx, fy];
    };
    const grounded = (footSpread: number, kneeOut = 0.3 * squatFactor) =>
      setLeg(
        (h[side][0] + centerX + sign * footSpread) / 2 + sign * kneeOut,
        (hipY + GROUND_Y_UNITS) / 2,
        centerX + sign * footSpread,
        GROUND_Y_UNITS,
      );

    if (legPose === 'wide') grounded(1.3 + 0.1 * squatFactor);
    else if (legPose === 'sumo') grounded(1.45, 0.25 + 0.35 * squatFactor);
    else if (legPose === 'together') grounded(0.2, 0.15 * squatFactor);
    else if (legPose === 'tuck') setLeg(centerX + 0.55 * sign, hipY - 0.55, centerX + 0.35 * sign, hipY - 1.3);
    else if (legPose === 'star') setLeg(centerX + 0.9 * sign, hipY - 1.05, centerX + 1.5 * sign, hipY - 2.05);
    else if (legPose === 'tree' && side === activeSide) setLeg(centerX + 1.25 * dir, hipY - 0.95, centerX + 0.05 * dir, hipY - 1.4);
    else if (legPose === 'tree') grounded(0.12);
    else if (legPose === 'kick' && side === activeSide) setLeg(centerX + 1.35 * dir, hipY - 0.05, centerX + 2.45 * dir, hipY + 0.2);
    else if (legPose === 'kick') grounded(0.3);
    else if (legPose === 'lunge' && side === activeSide) setLeg(centerX + 0.95 * dir, (hipY + GROUND_Y_UNITS) / 2 + 0.3, centerX + 0.6 * dir, GROUND_Y_UNITS);
    else if (legPose === 'lunge') setLeg(centerX - 1.1 * dir, (hipY + GROUND_Y_UNITS) / 2, centerX - 2.1 * dir, GROUND_Y_UNITS);
    else grounded(0.45 + 0.25 * squatFactor);
  }

  return { h, k, f };
}

export function buildTextbookFigure(pose: PoseDef | null, forWall = false): StickFigure {
  const cx = (pose?.lean ?? 0) * 1.1 * 2;
  const sy = pose?.jump ? 0.75 : -(pose?.duck ?? 0);
  const s: [Vec2Tuple, Vec2Tuple] = [
    [cx - 0.5, sy],
    [cx + 0.5, sy],
  ];

  const getJoint = (side: 0 | 1, idx: 0 | 1): Vec2Tuple => {
    const spec = pose?.arms ? pose.arms[side] : 'down';
    const key: ArmPoseKey = Array.isArray(spec) ? spec[0] : spec;
    const [dx, dy] = ((forWall && WALL_ARM_TARGETS[key]) || ARM_TARGETS[key])[idx];
    return [s[side][0] + (side ? dx : -dx), s[side][1] + dy];
  };

  return {
    head: [cx, sy + 0.75],
    s,
    e: [getJoint(0, 0), getJoint(1, 0)],
    w: [getJoint(0, 1), getJoint(1, 1)],
    ...computeLegs(cx, sy, pose?.legs ?? 'stand', pose?.flip ? -1 : 1),
  };
}

export function cloneFigure(src: StickFigure): StickFigure {
  return {
    head: [src.head[0], src.head[1]],
    s: [[src.s[0][0], src.s[0][1]], [src.s[1][0], src.s[1][1]]],
    e: [[src.e[0][0], src.e[0][1]], [src.e[1][0], src.e[1][1]]],
    w: [[src.w[0][0], src.w[0][1]], [src.w[1][0], src.w[1][1]]],
    h: [[src.h[0][0], src.h[0][1]], [src.h[1][0], src.h[1][1]]],
    k: [[src.k[0][0], src.k[0][1]], [src.k[1][0], src.k[1][1]]],
    f: [[src.f[0][0], src.f[0][1]], [src.f[1][0], src.f[1][1]]],
  };
}

export const NEUTRAL_FIGURE = buildTextbookFigure(null, false);

/** Shrug-compensated average shoulder Y: raising arms overhead won't falsely register as a jump! */
export function compensatedShoulderY(fig: StickFigure): number {
  let shrug = 0;
  for (const side of [0, 1] as const) {
    shrug += (SHRUG_COMP / 2) * clamp((fig.w[side][1] - fig.s[side][1]) / 1.2, 0, 1);
  }
  return (fig.s[0][1] + fig.s[1][1]) / 2 - shrug;
}

/** Measures wrist-to-target distance in both 2D torso-rotated & 3D metric world space. */
function evalArmKeyError(
  localX: number,
  localY: number,
  elLocalX: number,
  elLocalY: number,
  key: ArmPoseKey,
): number {
  const distTo = (pt: Vec2Tuple) => Math.hypot(localX - pt[0], localY - pt[1]);
  let err = Math.min(distTo(ARM_TARGETS[key][1]), distTo((WALL_ARM_TARGETS[key] ?? ARM_TARGETS[key])[1]));
  // Anatomical 90°-bent elbow assist for ROBOT DANCE ('hang' / 'flex') & SUPERSTRONG
  if (key === 'hang' && elLocalX > 0.3 && elLocalY > -0.5 && localY < elLocalY - 0.22 && localX > 0.2) {
    err = Math.min(err, 0.42);
  } else if (
    key === 'flex' &&
    elLocalX > 0.3 &&
    elLocalY > -0.45 &&
    elLocalY < 0.85 &&
    localY > elLocalY + 0.25 &&
    localX > 0.05
  ) {
    err = Math.min(err, 0.42);
  }
  return err;
}

function armPoseError(
  fig: StickFigure,
  side: 0 | 1,
  spec: ArmSpec,
  tilt: number,
  worldArm?: WorldArmHint,
): number {
  const dx = fig.w[side][0] - fig.s[side][0];
  const dy = fig.w[side][1] - fig.s[side][1];
  const edx = fig.e[side][0] - fig.s[side][0];
  const edy = fig.e[side][1] - fig.s[side][1];
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  const sign = side ? 1 : -1;
  const localX = (dx * cos + dy * sin) * sign;
  const localY = dy * cos - dx * sin;
  const elLocalX = (edx * cos + edy * sin) * sign;
  const elLocalY = edy * cos - edx * sin;

  const evalSpec = (lx: number, ly: number, elx: number, ely: number): number => {
    if (!Array.isArray(spec)) return evalArmKeyError(lx, ly, elx, ely, spec);
    let best = Infinity;
    for (const k of spec) best = Math.min(best, evalArmKeyError(lx, ly, elx, ely, k));
    return best;
  };

  let best = evalSpec(localX, localY, elLocalX, elLocalY);
  // Fuse 3D metric worldLandmarks arm vector (immune to 2D perspective foreshortening!)
  if (worldArm?.valid) {
    const err3d = evalSpec(worldArm.wx, worldArm.wy, worldArm.ex, worldArm.ey) * 1.04;
    if (err3d < best) best = err3d;
  }
  return best;
}

/**
 * Exact Pose Rush pose evaluation:
 * - Evaluates squat/duck depth (fused with real hip drop when visible), sidestep lean,
 *   and arm vectors in 2D world, 2D tilted, and 3D metric worldLandmarks frames
 * - Applies sticky hysteresis (±0.15) once matched so poses don't flicker
 */
export function evaluatePoseMatch(
  pose: PoseDef,
  fig: StickFigure,
  verdict: PoseVerdict,
  homeOffsetX = 0,
  worldArms?: [WorldArmHint, WorldArmHint],
  realHipDrop: number | null = null,
): boolean {
  const [ls, rs] = fig.s;
  const tilt = clamp(Math.atan2(rs[1] - ls[1], rs[0] - ls[0]), -0.8, 0.8);
  const lean = (ls[0] + rs[0]) / 2;
  const hipLean = lean + 2.9 * Math.sin(tilt);
  const shoulderDrop = -compensatedShoulderY(fig);
  const effectiveSquatDrop =
    realHipDrop !== null ? Math.max(shoulderDrop, realHipDrop * 0.95) : shoulderDrop;
  const standingDrop = shoulderDrop - 1.45 * (1 - Math.cos(tilt));
  const effectiveStandingDrop =
    realHipDrop !== null ? Math.min(standingDrop, realHipDrop + 0.12) : standingDrop;

  const duckTarget = pose.duck ?? 0;
  const leanTarget = pose.lean ?? 0;
  const hyst = verdict.body ? 0.15 : 0;

  const heightOk =
    !!pose.jump ||
    (duckTarget >= 0.9
      ? effectiveSquatDrop >= 0.36 - hyst
      : duckTarget > 0
        ? effectiveSquatDrop >= 0.18 - hyst
        : effectiveStandingDrop <= 0.68 + hyst);

  const sideOk = leanTarget
    ? Math.max(leanTarget * lean, leanTarget * hipLean, leanTarget * (lean - homeOffsetX)) >=
      0.86 - hyst
    : Math.min(Math.abs(lean), Math.abs(hipLean)) <= 1.68 + hyst;

  verdict.body = heightOk && sideOk;

  let worldArmsOk = true;
  let tiltedArmsOk = true;
  for (const side of [0, 1] as const) {
    const tol = 0.78 + (verdict.arms[side] ? 0.15 : 0);
    const wa = worldArms?.[side];
    const wOk = !pose.arms || armPoseError(fig, side, pose.arms[side], 0, wa) < tol;
    const tOk = !pose.arms || armPoseError(fig, side, pose.arms[side], tilt, wa) < tol;
    verdict.arms[side] = pose.arms ? wOk || tOk : verdict.body;
    worldArmsOk = worldArmsOk && wOk;
    tiltedArmsOk = tiltedArmsOk && tOk;
  }

  verdict.all = verdict.body && (worldArmsOk || tiltedArmsOk);
  return verdict.all;
}

/**
 * Continuous Proximity + Snappy Magnetic Pose Pull-In ("磁吸感"):
 * - Even BEFORE full match, arms entering the magnetic capture cone (err < 1.28) gently gravitate toward the wall silhouette.
 * - The instant a limb or torso matches, it SNAPS cleanly up to 94% into the exact textbook cutout with crisp fast response!
 */
export function applyMagnetizedPull(
  dt: number,
  rawBody: StickFigure,
  targetPose: PoseDef | null,
  timeUntilArrival: number,
  verdict: PoseVerdict,
  state: { drawnIn: number; armPull: [number, number]; out: StickFigure },
): StickFigure {
  const { out, armPull } = state;
  const textbook = targetPose ? buildTextbookFigure(targetPose, true) : null;

  const [ls, rs] = rawBody.s;
  const tilt = clamp(Math.atan2(rs[1] - ls[1], rs[0] - ls[0]), -0.8, 0.8);

  // Body magnetic attraction: starts early as wall approaches and snaps hard (0.94) on full match!
  let desiredBodyPull = 0;
  if (targetPose && textbook) {
    if (targetPose.jump) {
      desiredBodyPull = verdict.all ? 0.94 : 0;
    } else if (verdict.all) {
      desiredBodyPull = 0.94;
    } else if (verdict.body) {
      desiredBodyPull = 0.45 + 0.45 * clamp((2.8 - timeUntilArrival) / 1.8, 0, 1);
    } else {
      // Gentle proximity pull when close to the horizontal target zone
      const rawMidX = (ls[0] + rs[0]) / 2;
      const goalMidX = (textbook.s[0][0] + textbook.s[1][0]) / 2;
      const distX = Math.abs(rawMidX - goalMidX);
      if (distX < 1.2) {
        desiredBodyPull = 0.25 * (1 - distX / 1.2);
      }
    }
  }

  const bodyRate = desiredBodyPull > state.drawnIn ? 20 : 12;
  state.drawnIn += (desiredBodyPull - state.drawnIn) * Math.min(1, bodyRate * dt);

  const shiftX = textbook
    ? ((textbook.s[0][0] + textbook.s[1][0] - rawBody.s[0][0] - rawBody.s[1][0]) / 2) * state.drawnIn
    : 0;
  const shiftY = textbook
    ? ((textbook.s[0][1] + textbook.s[1][1] - rawBody.s[0][1] - rawBody.s[1][1]) / 2) * state.drawnIn
    : 0;

  out.head[0] = rawBody.head[0] + shiftX;
  out.head[1] = rawBody.head[1] + shiftY;

  for (const side of [0, 1] as const) {
    const hasArmGuide = !!(targetPose?.arms && textbook);
    let desiredArm = 0;
    if (hasArmGuide && targetPose?.arms) {
      if (verdict.arms[side]) {
        // Hard magnetic lock-in (94%!)
        desiredArm = 0.94;
      } else {
        // Smooth magnetic capture cone before full match so user FEELS the pull!
        const err = Math.min(
          armPoseError(rawBody, side, targetPose.arms[side], 0),
          armPoseError(rawBody, side, targetPose.arms[side], tilt),
        );
        if (err < 1.32) {
          const prox = clamp((1.32 - err) / 0.62, 0, 1);
          desiredArm = 0.52 * prox * prox;
        }
      }
    }

    const armRate = desiredArm > armPull[side] ? 24 : 13;
    armPull[side] += (desiredArm - armPull[side]) * Math.min(1, armRate * dt);

    const [sx, sy] = rawBody.s[side];
    out.s[side][0] = sx + shiftX;
    out.s[side][1] = sy + shiftY;

    for (const part of ['e', 'w'] as const) {
      const [px, py] = rawBody[part][side];
      if (hasArmGuide && textbook) {
        const goalX = sx + textbook[part][side][0] - textbook.s[side][0];
        const goalY = sy + textbook[part][side][1] - textbook.s[side][1];
        out[part][side][0] = shiftX + lerp(px, goalX, armPull[side]);
        out[part][side][1] = shiftY + lerp(py, goalY, armPull[side]);
      } else {
        out[part][side][0] = px + shiftX;
        out[part][side][1] = py + shiftY;
      }
    }
  }

  return out;
}
