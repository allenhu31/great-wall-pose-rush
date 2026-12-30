import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { CharacterInfo, CharacterPresetId, PoseVerdict, StickFigure } from '../../types';
import { POSE_SCALE, poseUnitToWorldY } from '../../pose/poseDefinitions';
import { createStylizedMaterial } from '../shaders';

export interface CharacterPreset {
  id: CharacterPresetId;
  label: string;
  subtitle: string;
  badge?: string;
  category: 'hero' | 'realistic';
  url: string | null;
}

export const BUILTIN_CHARACTER_PRESETS: CharacterPreset[] = [
  {
    id: 'classic',
    label: '原版体感健将',
    subtitle: '原汁原味 · 手臂清晰醒目',
    badge: '默认',
    category: 'hero',
    url: null,
  },
  {
    id: 'terracotta',
    label: '秦始皇兵马俑',
    subtitle: '鱼鳞战甲 · 秦俑偏髻披膊',
    category: 'hero',
    url: null,
  },
  {
    id: 'wukong',
    label: '齐天大圣 · 孙悟空',
    subtitle: '紫金冠翎羽 · 金甲虎皮裙金箍棒',
    category: 'hero',
    url: null,
  },
  {
    id: 'ultraman',
    label: '光之巨人 · 奥特曼',
    subtitle: '红银金属战衣 · 头冠背鳍计时器',
    category: 'hero',
    url: null,
  },
  {
    id: 'ironman',
    label: '漫威钢铁侠 · Mk85',
    subtitle: '红金纳米战甲 · 掌心炮反应堆',
    category: 'hero',
    url: null,
  },
  {
    id: 'michelle',
    label: '写实健将 · Michelle',
    subtitle: '3D 写实骨骼人体 (.glb)',
    category: 'realistic',
    url: `${import.meta.env.BASE_URL}models/Michelle.glb`,
  },
  {
    id: 'soldier',
    label: '写实卫士 · Soldier',
    subtitle: '3D 写实战甲士兵 (.glb)',
    category: 'realistic',
    url: `${import.meta.env.BASE_URL}models/Soldier.glb`,
  },
];

export type HeroSkinId = 'classic' | 'terracotta' | 'wukong' | 'ultraman' | 'ironman';

export interface AvatarRuntimeState {
  figure: StickFigure;
  verdict: PoseVerdict | null;
  holdProgress: number; // 0..1
  time: number;
  speed: number;
  party: boolean;
  daze: number;
  bounce: number;
  whirl: number;
  snapPopL?: number;
  snapPopR?: number;
  snapPopBody?: number;
}

export interface IPoseAvatar {
  readonly group: THREE.Group;
  getInfo(): CharacterInfo;
  setFacingOffsetY(rad: number): void;
  setScaleMultiplier(scale: number): void;
  update(dt: number, state: AvatarRuntimeState): void;
  getWorldX(): number;
  getHandWorldPosition(side: 0 | 1, out: THREE.Vector3): THREE.Vector3;
  dispose(): void;
}

/** Shared ShaderMaterial radial progress ring under the player's feet (Green -> Gold on Perfect!). */
function createFloorHoldRing(): {
  mesh: THREE.Mesh;
  uniforms: { uFull: { value: number }; uShow: { value: number }; uLock: { value: number } };
} {
  const uniforms = {
    uFull: { value: 0 },
    uShow: { value: 0 },
    uLock: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 at;
      void main() {
        at = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uFull, uShow, uLock;
      varying vec2 at;
      void main() {
        float r = length(at);
        float turn = fract(atan(at.x, -at.y) / 6.2831853 + 0.5);
        float band = smoothstep(0.68, 0.72, r) * smoothstep(0.92, 0.88, r);
        float inner = smoothstep(0.72, 0.76, r) * smoothstep(0.88, 0.84, r);
        float on = step(turn, uFull);
        vec3 tone = mix(vec3(0.14, 0.94, 0.42), vec3(1.0, 0.78, 0.14), uLock);
        vec3 c = mix(vec3(1.0), tone, on * inner);
        float a = band * mix(0.45, 1.0, on) + uLock * 0.36 * smoothstep(0.95, 0.18, r);
        gl_FragColor = vec4(mix(c, tone, step(r, 0.68)), a * uShow);
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 2.4).rotateX(-Math.PI / 2), mat);
  mesh.position.y = 0.025;
  mesh.renderOrder = 2;
  return { mesh, uniforms };
}

/** Creates a bold, smooth rounded limb segment from y = -0.5 to +0.5 for crisp readability. */
function createChunkyLimbGeo(rBot: number, rMid: number, rTop: number, segs = 14): THREE.LatheGeometry {
  const pts = [
    new THREE.Vector2(0.004, -0.5),
    new THREE.Vector2(rBot * 0.86, -0.45),
    new THREE.Vector2(rBot, -0.32),
    new THREE.Vector2(rMid, 0.0),
    new THREE.Vector2(rTop, 0.34),
    new THREE.Vector2(rTop * 0.86, 0.46),
    new THREE.Vector2(0.004, 0.5),
  ];
  return new THREE.LatheGeometry(pts, segs);
}

const UP = new THREE.Vector3(0, 1, 0);
const tmpDir = new THREE.Vector3();
const tmpMid = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();

function placeLimbSegment(mesh: THREE.Object3D, a: THREE.Vector3, b: THREE.Vector3, radiusScale = 1): void {
  tmpMid.addVectors(a, b).multiplyScalar(0.5);
  tmpDir.subVectors(b, a);
  const len = Math.max(0.04, tmpDir.length());
  tmpDir.divideScalar(len);
  tmpQuat.setFromUnitVectors(UP, tmpDir);
  mesh.position.copy(tmpMid);
  mesh.quaternion.copy(tmpQuat);
  mesh.scale.set(radiusScale, len * 1.05, radiusScale);
}

interface HeroPalette {
  name: string;
  torso: number;
  upperArm: number;
  foreArm: number;
  cuff: number;
  hand: number;
  pants: number;
  boot: number;
  accent: number;
  roughness: number;
  metalness: number;
}

function getHeroPalette(skin: HeroSkinId, playerId: 1 | 2): HeroPalette {
  switch (skin) {
    case 'terracotta':
      return {
        name: '秦始皇兵马俑',
        torso: 0x8f4e32,
        upperArm: 0xc98159,
        foreArm: 0xd9956c,
        cuff: 0xb91c1c,
        hand: 0xe3ac86,
        pants: 0x6b3e28,
        boot: 0x472a1c,
        accent: 0xd4a259,
        roughness: 0.72,
        metalness: 0.06,
      };
    case 'wukong':
      return {
        name: '齐天大圣 · 孙悟空',
        torso: 0xeab308,
        upperArm: 0xf59e0b,
        foreArm: 0xdc2626,
        cuff: 0xfef08a,
        hand: 0xf6c28b,
        pants: 0xb91c1c,
        boot: 0x1f2937,
        accent: 0xfde047,
        roughness: 0.36,
        metalness: 0.32,
      };
    case 'ultraman':
      return {
        name: '光之巨人 · 奥特曼',
        torso: 0xdc2626,
        upperArm: 0xdc2626,
        foreArm: 0xe2e8f0,
        cuff: 0xdc2626,
        hand: 0xf1f5f9,
        pants: 0xe2e8f0,
        boot: 0xdc2626,
        accent: 0x38bdf8,
        roughness: 0.28,
        metalness: 0.42,
      };
    case 'ironman':
      return {
        name: '漫威钢铁侠 · Mk85',
        torso: 0xb91c1c,
        upperArm: 0xf59e0b,
        foreArm: 0xb91c1c,
        cuff: 0xfbbf24,
        hand: 0xdc2626,
        pants: 0xb91c1c,
        boot: 0xf59e0b,
        accent: 0x38bdf8,
        roughness: 0.22,
        metalness: 0.62,
      };
    case 'classic':
    default:
      return playerId === 1
        ? {
            name: '原版体感健将 (P1)',
            torso: 0x14b8a6,
            upperArm: 0x2dd4bf,
            foreArm: 0x5eead4,
            cuff: 0xffffff,
            hand: 0xffd5b0,
            pants: 0x253551,
            boot: 0xef4444,
            accent: 0xfbbf24,
            roughness: 0.46,
            metalness: 0.04,
          }
        : {
            name: '原版体感健将 (P2)',
            torso: 0xf97316,
            upperArm: 0xfb923c,
            foreArm: 0xfdba74,
            cuff: 0xffffff,
            hand: 0xffd5b0,
            pants: 0x1e293b,
            boot: 0x38bdf8,
            accent: 0xfde047,
            roughness: 0.46,
            metalness: 0.04,
          };
  }
}

/**
 * Bold, Ultra-Readable Full-Body IK Hero Avatar supporting 5 Selectable Skins:
 * - 'classic' (Default): Original Pose Rush chunky athletic hero with unmistakably clear arms
 * - 'terracotta': Qin Dynasty Terracotta Warrior (鱼鳞甲 / 偏髻 / 披膊)
 * - 'wukong': Sun Wukong (紫金冠双翎羽 / 锁子黄金甲 / 虎皮裙 / 红披风 / 金箍棒)
 * - 'ultraman': Ultraman (红银金属战衣 / 银色头冠与背鳍 / 彩色计时器)
 * - 'ironman': Iron Man Mark 85 (红金纳米战甲 / 背部飞行翼 / 方舟反应堆 & 掌心炮)
 */
export class StylizedHeroAvatar implements IPoseAvatar {
  readonly group = new THREE.Group();
  private bodyGroup = new THREE.Group();
  private ring = createFloorHoldRing();

  private skinId: HeroSkinId;
  private playerId: 1 | 2;

  private bodyMat: THREE.MeshStandardMaterial;
  private leftUpperMat: THREE.MeshStandardMaterial;
  private leftForeMat: THREE.MeshStandardMaterial;
  private rightUpperMat: THREE.MeshStandardMaterial;
  private rightForeMat: THREE.MeshStandardMaterial;
  private handMatL: THREE.MeshStandardMaterial;
  private handMatR: THREE.MeshStandardMaterial;
  private allMats: THREE.MeshStandardMaterial[] = [];

  private torsoGroup = new THREE.Group();
  private headGroup = new THREE.Group();
  private dynamicAccents: Array<{ obj: THREE.Object3D; baseRotX: number; baseRotZ: number; phase: number; amp: number }> = [];

  private shoulderCap: [THREE.Mesh, THREE.Mesh];
  private upperArm: [THREE.Mesh, THREE.Mesh];
  private elbowCap: [THREE.Mesh, THREE.Mesh];
  private foreArm: [THREE.Mesh, THREE.Mesh];
  private wristBand: [THREE.Mesh, THREE.Mesh];
  private hand: [THREE.Group, THREE.Group];
  private thigh: [THREE.Mesh, THREE.Mesh];
  private kneeCap: [THREE.Mesh, THREE.Mesh];
  private shin: [THREE.Mesh, THREE.Mesh];
  private foot: [THREE.Group, THREE.Group];

  private auraBody = 0;
  private auraL = 0;
  private auraR = 0;
  private auraLock = 0;
  private facingOffsetY = 0;
  private scaleMultiplier = 1;
  private currentX = 0;

  private readonly pHead = new THREE.Vector3();
  private readonly pS: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pE: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pW: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pH: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pK: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pF: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly tmpHipMid = new THREE.Vector3();
  private readonly tmpColGreen = new THREE.Color(0x22c55e);
  private readonly tmpColGold = new THREE.Color(0xfbbf24);
  private readonly tmpGlowCol = new THREE.Color();

  constructor(skinId: HeroSkinId = 'classic', playerId: 1 | 2 = 1) {
    this.skinId = skinId;
    this.playerId = playerId;
    const pal = getHeroPalette(skinId, playerId);
    this.group.add(this.bodyGroup, this.ring.mesh);

    const makeMat = (hex: number, rough = pal.roughness, metal = pal.metalness, rim = 0.34) => {
      const m = createStylizedMaterial(hex, { roughness: rough, metalness: metal, rim, glowAmount: 0.24 });
      m.envMapIntensity = metal > 0.25 ? 1.15 : 0.65;
      this.allMats.push(m);
      return m;
    };

    this.bodyMat = makeMat(pal.torso);
    this.leftUpperMat = makeMat(pal.upperArm);
    this.leftForeMat = makeMat(pal.foreArm);
    this.rightUpperMat = makeMat(pal.upperArm);
    this.rightForeMat = makeMat(pal.foreArm);
    this.handMatL = makeMat(pal.hand, skinId === 'ironman' || skinId === 'ultraman' ? 0.28 : 0.52, skinId === 'ironman' ? 0.55 : skinId === 'ultraman' ? 0.4 : 0);
    this.handMatR = makeMat(pal.hand, skinId === 'ironman' || skinId === 'ultraman' ? 0.28 : 0.52, skinId === 'ironman' ? 0.55 : skinId === 'ultraman' ? 0.4 : 0);

    const cuffMat = makeMat(pal.cuff, 0.38, skinId === 'ironman' || skinId === 'wukong' ? 0.45 : 0.05);
    const pantsMat = makeMat(pal.pants, skinId === 'ironman' ? 0.24 : 0.62, skinId === 'ironman' ? 0.6 : skinId === 'ultraman' ? 0.4 : 0.02);
    const bootMat = makeMat(pal.boot, skinId === 'ironman' ? 0.24 : 0.52, skinId === 'ironman' ? 0.6 : 0.05);
    const accentMat = makeMat(pal.accent, 0.3, 0.35);
    const soleMat = makeMat(0xffffff, 0.7, 0);

    const shadow = <T extends THREE.Object3D>(m: T): T => {
      if (m instanceof THREE.Mesh) {
        m.castShadow = true;
        m.receiveShadow = true;
      }
      return m;
    };

    // Build Hero-Specific Torso + Head!
    this.buildTorso(skinId, pal, accentMat, cuffMat, shadow);
    this.buildHead(skinId, pal, accentMat, cuffMat, shadow);
    this.bodyGroup.add(this.torsoGroup, this.headGroup);

    // Bold, High-Contrast Chunky Articulated Arms & Legs (100% readable against every wall!)
    const upperArmGeo = createChunkyLimbGeo(0.082, 0.092, 0.094);
    const foreArmGeo = createChunkyLimbGeo(0.072, 0.082, 0.084);
    const thighGeo = createChunkyLimbGeo(0.082, 0.098, 0.106);
    const shinGeo = createChunkyLimbGeo(0.068, 0.082, 0.084);

    const shoulderGeo =
      skinId === 'terracotta' || skinId === 'wukong' || skinId === 'ironman'
        ? new THREE.SphereGeometry(0.115, 14, 10).scale(1.15, 0.95, 1.05)
        : new THREE.SphereGeometry(0.092, 12, 10);
    const elbowGeo = new THREE.SphereGeometry(0.08, 12, 10);
    const kneeGeo = new THREE.SphereGeometry(0.082, 12, 10);
    const wristGeo = new THREE.TorusGeometry(0.076, 0.024, 8, 16);
    wristGeo.rotateX(Math.PI / 2);

    const buildHand = (side: 0 | 1) => {
      const g = new THREE.Group();
      const mat = side === 0 ? this.handMatL : this.handMatR;
      const palm = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 10), mat));
      palm.scale.set(0.95, 1.12, 0.82);
      g.add(palm);

      // Iron Man glowing cyan Repulsor Palm on front & rim!
      if (skinId === 'ironman') {
        const repMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
        this.allMats.push(repMat as unknown as THREE.MeshStandardMaterial);
        const core = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 12), repMat);
        core.rotation.x = Math.PI / 2;
        core.position.z = -0.065;
        g.add(core);
      }
      return g;
    };

    const buildFoot = () => {
      const g = new THREE.Group();
      const upper = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.15, 0.12, 0.27, 2, 0.045), bootMat));
      upper.position.set(0, 0.015, -0.04);
      const sole = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.155, 0.036, 0.28, 2, 0.015), soleMat));
      sole.position.set(0, -0.045, -0.04);
      g.add(upper, sole);
      return g;
    };

    this.shoulderCap = [
      shadow(new THREE.Mesh(shoulderGeo, this.leftUpperMat)),
      shadow(new THREE.Mesh(shoulderGeo, this.rightUpperMat)),
    ];
    this.upperArm = [
      shadow(new THREE.Mesh(upperArmGeo, this.leftUpperMat)),
      shadow(new THREE.Mesh(upperArmGeo, this.rightUpperMat)),
    ];
    this.elbowCap = [
      shadow(new THREE.Mesh(elbowGeo, this.leftForeMat)),
      shadow(new THREE.Mesh(elbowGeo, this.rightForeMat)),
    ];
    this.foreArm = [
      shadow(new THREE.Mesh(foreArmGeo, this.leftForeMat)),
      shadow(new THREE.Mesh(foreArmGeo, this.rightForeMat)),
    ];
    this.wristBand = [
      shadow(new THREE.Mesh(wristGeo, cuffMat)),
      shadow(new THREE.Mesh(wristGeo, cuffMat)),
    ];
    this.hand = [buildHand(0), buildHand(1)];
    this.thigh = [
      shadow(new THREE.Mesh(thighGeo, pantsMat)),
      shadow(new THREE.Mesh(thighGeo, pantsMat)),
    ];
    this.kneeCap = [
      shadow(new THREE.Mesh(kneeGeo, skinId === 'ironman' || skinId === 'wukong' ? accentMat : pantsMat)),
      shadow(new THREE.Mesh(kneeGeo, skinId === 'ironman' || skinId === 'wukong' ? accentMat : pantsMat)),
    ];
    this.shin = [
      shadow(new THREE.Mesh(shinGeo, skinId === 'ultraman' ? bootMat : pantsMat)),
      shadow(new THREE.Mesh(shinGeo, skinId === 'ultraman' ? bootMat : pantsMat)),
    ];
    this.foot = [buildFoot(), buildFoot()];

    this.bodyGroup.add(
      ...this.shoulderCap,
      ...this.upperArm,
      ...this.elbowCap,
      ...this.foreArm,
      ...this.wristBand,
      ...this.hand,
      ...this.thigh,
      ...this.kneeCap,
      ...this.shin,
      ...this.foot,
    );
  }

  private buildTorso(
    skin: HeroSkinId,
    pal: HeroPalette,
    accentMat: THREE.MeshStandardMaterial,
    cuffMat: THREE.MeshStandardMaterial,
    shadow: <T extends THREE.Object3D>(m: T) => T,
  ): void {
    const makeExtra = (hex: number, rough = 0.5, metal = 0.1) => {
      const m = createStylizedMaterial(hex, { roughness: rough, metalness: metal, rim: 0.3, glowAmount: 0.2 });
      m.envMapIntensity = metal > 0.25 ? 1.15 : 0.65;
      this.allMats.push(m);
      return m;
    };

    // Base athletic torso
    const core = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.46, 0.56, 0.28, 3, 0.11), this.bodyMat));
    this.torsoGroup.add(core);

    if (skin === 'classic') {
      // Sporty white chest/back stripe + golden belt trim + neck
      const neck = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.095, 0.14, 12), makeExtra(pal.hand, 0.52, 0)));
      neck.position.y = 0.32;
      const stripe = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.475, 0.08, 0.295, 2, 0.025), cuffMat));
      stripe.position.y = 0.08;
      const belt = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.475, 0.085, 0.295, 2, 0.03), accentMat));
      belt.position.y = -0.2;
      this.torsoGroup.add(neck, stripe, belt);
    } else if (skin === 'terracotta') {
      // Layered Qin Lamellar Armor Plates (鱼鳞甲) + Crimson Lacing + Armored Skirt
      const plateMat = makeExtra(0x7c4228, 0.76, 0.08);
      const cordMat = makeExtra(0xc82828, 0.55, 0.02);
      const neck = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.105, 0.14, 12), makeExtra(0xc98159, 0.7, 0)));
      neck.position.y = 0.32;
      this.torsoGroup.add(neck);
      for (const py of [0.16, 0.02, -0.12]) {
        const plate = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.49, 0.11, 0.31, 2, 0.025), plateMat));
        plate.position.y = py;
        this.torsoGroup.add(plate);
      }
      // Crossed crimson armor straps on back & front
      for (const s of [-1, 1]) {
        const strap = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.055, 0.54, 0.325, 2, 0.015), cordMat));
        strap.position.set(0.11 * s, 0.03, 0);
        strap.rotation.z = 0.18 * s;
        this.torsoGroup.add(strap);
      }
      const belt = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.5, 0.08, 0.32, 2, 0.025), cordMat));
      belt.position.y = -0.22;
      const buckle = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.12, 0.095, 0.335, 2, 0.02), accentMat));
      buckle.position.y = -0.22;
      const skirt = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.46, 0.24, 0.3, 2, 0.04), plateMat));
      skirt.position.y = -0.35;
      this.torsoGroup.add(belt, buckle, skirt);
    } else if (skin === 'wukong') {
      // Sun Wukong: Golden Lock-Chain Armor + Tiger-Skin Skirt + Red Hero Cape + Ruyi Jingu Bang on back!
      const redCapeMat = makeExtra(0xdc2626, 0.5, 0.05);
      const tigerYellow = makeExtra(0xfbbf24, 0.65, 0);
      const tigerBlack = makeExtra(0x1f1916, 0.75, 0);
      const goldMat = makeExtra(0xfde047, 0.24, 0.58);

      // Collar & gold armor chest plates
      const collar = shadow(new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.04, 8, 16), redCapeMat));
      collar.rotation.x = Math.PI / 2;
      collar.position.y = 0.28;
      this.torsoGroup.add(collar);

      // Flowing crimson cape on back (+Z)
      const capeGeo = new RoundedBoxGeometry(0.44, 0.58, 0.035, 2, 0.015);
      capeGeo.translate(0, -0.29, 0);
      const cape = shadow(new THREE.Mesh(capeGeo, redCapeMat));
      cape.position.set(0, 0.25, 0.16);
      cape.rotation.x = 0.24;
      this.torsoGroup.add(cape);
      this.dynamicAccents.push({ obj: cape, baseRotX: 0.24, baseRotZ: 0, phase: 0, amp: 0.12 });

      // Tiger-skin waist skirt (虎皮裙)
      const skirt = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.48, 0.24, 0.31, 2, 0.04), tigerYellow));
      skirt.position.y = -0.33;
      this.torsoGroup.add(skirt);
      for (const sx of [-0.14, 0, 0.14]) {
        const stripe = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.05, 0.2, 0.325, 2, 0.01), tigerBlack));
        stripe.position.set(sx, -0.33, 0);
        stripe.rotation.z = 0.28;
        this.torsoGroup.add(stripe);
      }

      // Golden Ruyi Jingu Bang (金箍棒) strapped diagonally across back (+Z)!
      const staffGroup = new THREE.Group();
      const shaft = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 1.12, 10), redCapeMat));
      const tipT = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.22, 10), goldMat));
      tipT.position.y = 0.46;
      const tipB = tipT.clone();
      tipB.position.y = -0.46;
      staffGroup.add(shaft, tipT, tipB);
      staffGroup.position.set(0, 0.04, 0.21);
      staffGroup.rotation.z = -0.68;
      this.torsoGroup.add(staffGroup);
    } else if (skin === 'ultraman') {
      // Ultraman: Silver dorsal spine fin + V-pattern silver armor trim + glowing Color Timer!
      const silverMat = makeExtra(0xe2e8f0, 0.26, 0.48);
      const cyanGlow = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
      this.allMats.push(cyanGlow as unknown as THREE.MeshStandardMaterial);

      // Iconic silver back dorsal fin (+Z)
      const dorsalFin = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.075, 0.48, 0.09, 2, 0.025), silverMat));
      dorsalFin.position.set(0, 0.03, 0.155);
      // Iconic silver V-shaped back/chest markings
      for (const s of [-1, 1]) {
        const vBar = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.09, 0.36, 0.3, 2, 0.02), silverMat));
        vBar.position.set(0.14 * s, 0.08, 0);
        vBar.rotation.z = -0.35 * s;
        this.torsoGroup.add(vBar);
      }
      const waistSilver = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.47, 0.16, 0.295, 2, 0.04), silverMat));
      waistSilver.position.y = -0.2;
      // Glowing Color Timer on chest (-Z) & back power node (+Z)
      const timerRing = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.05, 16), silverMat));
      timerRing.rotation.x = Math.PI / 2;
      timerRing.position.set(0, 0.08, -0.145);
      const timerCore = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.054, 0.06, 16), cyanGlow);
      timerCore.rotation.x = Math.PI / 2;
      timerCore.position.set(0, 0.08, -0.15);
      this.torsoGroup.add(dorsalFin, waistSilver, timerRing, timerCore);
    } else if (skin === 'ironman') {
      // Iron Man Mark 85: Gold armor accents + twin back flight flaps + glowing cyan Arc Reactor & Spine Core!
      const goldMat = makeExtra(0xf59e0b, 0.22, 0.65);
      const cyanGlow = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
      this.allMats.push(cyanGlow as unknown as THREE.MeshStandardMaterial);

      // Gold angled rib/waist plates
      const waistGold = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.475, 0.14, 0.295, 2, 0.03), goldMat));
      waistGold.position.y = -0.14;
      // Twin Back Flight Stabilizer Flaps (+Z)
      for (const s of [-1, 1]) {
        const flap = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.17, 0.28, 0.045, 2, 0.015), goldMat));
        flap.position.set(0.15 * s, 0.11, 0.165);
        flap.rotation.set(0.24, -0.22 * s, -0.18 * s);
        this.torsoGroup.add(flap);
      }
      // Glowing Cyan Spine Power Strip (+Z) so Iron Man looks iconic from behind!
      const spineCore = new THREE.Mesh(new RoundedBoxGeometry(0.065, 0.32, 0.04, 2, 0.015), cyanGlow);
      spineCore.position.set(0, 0.05, 0.15);
      // Glowing Cyan Chest Arc Reactor (-Z)
      const reactor = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.05, 6), cyanGlow);
      reactor.rotation.x = Math.PI / 2;
      reactor.position.set(0, 0.1, -0.145);
      this.torsoGroup.add(waistGold, spineCore, reactor);
    }
  }

  private buildHead(
    skin: HeroSkinId,
    pal: HeroPalette,
    accentMat: THREE.MeshStandardMaterial,
    cuffMat: THREE.MeshStandardMaterial,
    shadow: <T extends THREE.Object3D>(m: T) => T,
  ): void {
    const makeExtra = (hex: number, rough = 0.5, metal = 0.1) => {
      const m = createStylizedMaterial(hex, { roughness: rough, metalness: metal, rim: 0.3, glowAmount: 0.2 });
      m.envMapIntensity = metal > 0.25 ? 1.15 : 0.65;
      this.allMats.push(m);
      return m;
    };

    if (skin === 'classic') {
      const skinMat = makeExtra(pal.hand, 0.52, 0);
      const hairMat = makeExtra(0x3f2414, 0.5, 0.04);
      const bandMat = makeExtra(pal.boot, 0.45, 0);

      const skull = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.21, 18, 14), skinMat));
      const hair = shadow(
        new THREE.Mesh(new THREE.SphereGeometry(0.222, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), hairMat),
      );
      hair.position.y = 0.025;
      const bun = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 10), hairMat));
      bun.position.set(0, 0.23, 0.05);
      const band = shadow(new THREE.Mesh(new THREE.TorusGeometry(0.216, 0.028, 8, 20), bandMat));
      band.rotation.x = Math.PI / 2;
      band.position.y = 0.055;
      const pony = shadow(new THREE.Mesh(createChunkyLimbGeo(0.03, 0.068, 0.05, 10), hairMat));
      pony.scale.set(1, 0.32, 1);
      pony.position.set(0, -0.02, 0.23);
      pony.rotation.x = 0.42;
      this.headGroup.add(skull, hair, bun, band, pony);
      this.dynamicAccents.push({ obj: pony, baseRotX: 0.42, baseRotZ: 0, phase: 0, amp: 0.14 });
    } else if (skin === 'terracotta') {
      // Qin Terracotta Warrior Head + Off-center Officer Topknot Bun (偏髻) + Crimson Ribbon Cap!
      const clayMat = makeExtra(0xd4926a, 0.72, 0.04);
      const hairMat = makeExtra(0x4a2c1d, 0.7, 0);
      const cordMat = makeExtra(0xc82828, 0.55, 0);

      const skull = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.205, 16, 12), clayMat));
      skull.scale.set(0.95, 1.05, 0.96);
      const hair = shadow(
        new THREE.Mesh(new THREE.SphereGeometry(0.215, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.62), hairMat),
      );
      hair.position.y = 0.02;
      // Signature Qin off-center tilted bun (偏髻)
      const qinBun = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.075, 0.15, 10), hairMat));
      qinBun.position.set(0.06, 0.24, 0.02);
      qinBun.rotation.z = -0.25;
      const capTie = shadow(new THREE.Mesh(new THREE.TorusGeometry(0.21, 0.024, 8, 18), cordMat));
      capTie.rotation.x = Math.PI / 2;
      capTie.position.y = 0.06;
      const capPlate = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.18, 0.09, 0.22, 2, 0.02), accentMat));
      capPlate.position.set(0, 0.22, 0.03);
      capPlate.rotation.x = -0.15;
      this.headGroup.add(skull, hair, qinBun, capTie, capPlate);
    } else if (skin === 'wukong') {
      // Sun Wukong Head + Monkey Ears + Golden Tightening Fillet + Phoenix Crown + TWO SWEEPING PHEASANT FEATHERS!
      const furMat = makeExtra(0xd97706, 0.55, 0.05);
      const faceMat = makeExtra(0xf6c28b, 0.5, 0);
      const goldMat = makeExtra(0xfde047, 0.22, 0.62);
      const featherRed = makeExtra(0xef4444, 0.4, 0.1);

      const skull = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.205, 16, 12), furMat));
      const muzzle = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), faceMat));
      muzzle.position.set(0, -0.02, -0.08);
      for (const s of [-1, 1]) {
        const ear = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 8), faceMat));
        ear.scale.set(0.45, 1.0, 0.75);
        ear.position.set(0.21 * s, 0.01, 0);
        this.headGroup.add(ear);
      }
      // Golden Tightening Fillet (紧箍咒) & Phoenix Crown (紫金冠)
      const fillet = shadow(new THREE.Mesh(new THREE.TorusGeometry(0.212, 0.026, 8, 22), goldMat));
      fillet.rotation.x = Math.PI / 2;
      fillet.position.y = 0.075;
      const crown = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.12, 0.15, 8), goldMat));
      crown.position.set(0, 0.24, 0.01);
      this.headGroup.add(skull, muzzle, fillet, crown);

      // Iconic Twin Sweeping Pheasant Tail Feathers (长雉鸡翎)!
      for (const s of [-1, 1]) {
        const curve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(0.05 * s, 0.28, 0.02),
          new THREE.Vector3(0.22 * s, 0.62, 0.16),
          new THREE.Vector3(0.42 * s, 0.84, 0.42),
          new THREE.Vector3(0.56 * s, 0.72, 0.68),
        ]);
        const featherPivot = new THREE.Group();
        const featherMesh = shadow(new THREE.Mesh(new THREE.TubeGeometry(curve, 14, 0.024, 6, false), featherRed));
        const tipGlow = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 6), goldMat));
        tipGlow.position.set(0.56 * s, 0.72, 0.68);
        featherPivot.add(featherMesh, tipGlow);
        this.headGroup.add(featherPivot);
        this.dynamicAccents.push({ obj: featherPivot, baseRotX: 0, baseRotZ: 0, phase: s > 0 ? 0 : 1.1, amp: 0.1 });
      }
    } else if (skin === 'ultraman') {
      // Ultraman: Gleaming Silver Dome + Iconic Central Head Crest Fin + Luminous Yellow Oval Eyes!
      const silverMat = makeExtra(0xe2e8f0, 0.22, 0.55);
      const eyeGlow = new THREE.MeshBasicMaterial({ color: 0xfef08a });
      this.allMats.push(eyeGlow as unknown as THREE.MeshStandardMaterial);

      const skull = shadow(new THREE.Mesh(new THREE.SphereGeometry(0.205, 18, 14), silverMat));
      skull.scale.set(0.92, 1.12, 1.0);
      // Signature Ultraman Silver Head Crest Fin running front-to-back!
      const crest = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.048, 0.16, 0.36, 2, 0.02), silverMat));
      crest.position.set(0, 0.21, 0.01);
      // Silver side ear pods
      for (const s of [-1, 1]) {
        const pod = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.06, 10), silverMat));
        pod.rotation.z = Math.PI / 2;
        pod.position.set(0.19 * s, 0.0, 0);
        // Luminous Oval Eyes on front (-Z)
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), eyeGlow);
        eye.scale.set(1.2, 0.8, 0.4);
        eye.position.set(0.075 * s, 0.02, -0.185);
        eye.rotation.z = 0.22 * s;
        this.headGroup.add(pod, eye);
      }
      this.headGroup.add(skull, crest);
    } else if (skin === 'ironman') {
      // Iron Man Mark 85 Helmet: Crimson Shell + Gold Faceplate + Glowing Cyan Eyes!
      const redMat = makeExtra(0xb91c1c, 0.2, 0.68);
      const goldMat = makeExtra(0xf59e0b, 0.2, 0.68);
      const cyanGlow = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
      this.allMats.push(cyanGlow as unknown as THREE.MeshStandardMaterial);

      const helmet = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.35, 0.41, 0.37, 3, 0.13), redMat));
      const goldCrown = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.24, 0.12, 0.38, 2, 0.04), goldMat));
      goldCrown.position.set(0, 0.13, 0.0);
      const faceplate = shadow(new THREE.Mesh(new RoundedBoxGeometry(0.26, 0.31, 0.08, 2, 0.03), goldMat));
      faceplate.position.set(0, -0.01, -0.165);
      for (const s of [-1, 1]) {
        const slit = new THREE.Mesh(new RoundedBoxGeometry(0.085, 0.028, 0.04, 1, 0.008), cyanGlow);
        slit.position.set(0.07 * s, 0.035, -0.2);
        const earBolt = shadow(new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 12), goldMat));
        earBolt.rotation.z = Math.PI / 2;
        earBolt.position.set(0.18 * s, -0.02, 0);
        this.headGroup.add(slit, earBolt);
      }
      this.headGroup.add(helmet, goldCrown, faceplate);
    }
    void cuffMat;
  }

  getInfo(): CharacterInfo {
    const pal = getHeroPalette(this.skinId, this.playerId);
    return {
      id: `hero-${this.skinId}-p${this.playerId}`,
      presetId: this.skinId,
      name: pal.name,
      isCustomGltf: false,
      hasHumanoidRig: true,
      detectedBones: ['Head', 'Torso', 'LeftArm', 'LeftForeArm', 'RightArm', 'RightForeArm', 'Legs'],
      facingOffsetY: this.facingOffsetY,
      scaleMultiplier: this.scaleMultiplier,
    };
  }

  setFacingOffsetY(rad: number): void {
    this.facingOffsetY = rad;
  }

  setScaleMultiplier(scale: number): void {
    this.scaleMultiplier = scale;
    this.bodyGroup.scale.setScalar(scale);
  }

  getWorldX(): number {
    return this.currentX;
  }

  getHandWorldPosition(side: 0 | 1, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.pW[side]);
  }

  update(dt: number, state: AvatarRuntimeState): void {
    const {
      figure,
      verdict,
      holdProgress,
      time,
      party,
      daze,
      bounce,
      whirl,
      snapPopL = 0,
      snapPopR = 0,
      snapPopBody = 0,
    } = state;

    const to3 = (dst: THREE.Vector3, pt: [number, number], zOff = 0) =>
      dst.set(pt[0] * POSE_SCALE, Math.max(0.05, poseUnitToWorldY(pt[1])), zOff);

    const midX = (figure.s[0][0] + figure.s[1][0]) / 2;
    this.currentX = midX * POSE_SCALE;

    const dazeJitter = daze > 0.02 ? 0.07 * Math.sin(42 * time) : 0;
    const partyHop = party ? 0.14 * Math.abs(Math.sin(7 * time)) : 0;
    const cheerLift = bounce * 0.16;

    to3(this.pHead, figure.head, 0);
    this.pHead.x += dazeJitter;
    this.pHead.y += partyHop + cheerLift;

    for (const s of [0, 1] as const) {
      to3(this.pS[s], figure.s[s], 0);
      to3(this.pE[s], figure.e[s], -0.05);
      to3(this.pW[s], figure.w[s], -0.1);
      to3(this.pH[s], figure.h[s], 0);
      to3(this.pK[s], figure.k[s], -0.07);
      to3(this.pF[s], figure.f[s], 0);

      for (const v of [this.pS[s], this.pE[s], this.pW[s], this.pH[s], this.pK[s], this.pF[s]]) {
        v.x += dazeJitter;
        v.y += partyHop + cheerLift;
      }
    }

    const shMid = tmpMid.addVectors(this.pS[0], this.pS[1]).multiplyScalar(0.5);
    const hipMid = this.tmpHipMid.addVectors(this.pH[0], this.pH[1]).multiplyScalar(0.5);
    const torsoTilt = Math.atan2(this.pS[1].y - this.pS[0].y, this.pS[1].x - this.pS[0].x);
    const bodyPopScale = 1 + snapPopBody * 0.08;

    this.torsoGroup.position.lerpVectors(shMid, hipMid, 0.52);
    this.torsoGroup.rotation.set(0, whirl * Math.PI * 2 + this.facingOffsetY, torsoTilt * 0.8);
    this.torsoGroup.scale.setScalar(bodyPopScale);

    this.headGroup.position.copy(this.pHead);
    this.headGroup.rotation.set(0, whirl * Math.PI * 2 + this.facingOffsetY, torsoTilt * 0.45);

    for (const acc of this.dynamicAccents) {
      acc.obj.rotation.x = acc.baseRotX + Math.sin(time * 6.5 + acc.phase) * acc.amp;
      acc.obj.rotation.z = acc.baseRotZ + Math.cos(time * 5.2 + acc.phase) * (acc.amp * 0.65) - torsoTilt * 0.4;
    }

    for (const s of [0, 1] as const) {
      const armPop = 1 + (s === 0 ? snapPopL : snapPopR) * 0.16;
      this.shoulderCap[s].position.copy(this.pS[s]);
      this.shoulderCap[s].scale.setScalar(armPop);
      placeLimbSegment(this.upperArm[s], this.pE[s], this.pS[s], armPop);
      this.elbowCap[s].position.copy(this.pE[s]);
      this.elbowCap[s].scale.setScalar(armPop);
      placeLimbSegment(this.foreArm[s], this.pW[s], this.pE[s], armPop);

      // Place wrist band cleanly near the wrist along the forearm axis
      this.wristBand[s].position.lerpVectors(this.pE[s], this.pW[s], 0.84);
      this.wristBand[s].quaternion.copy(this.foreArm[s].quaternion);
      this.wristBand[s].scale.setScalar(armPop);

      this.hand[s].position.copy(this.pW[s]);
      this.hand[s].scale.setScalar(armPop);

      placeLimbSegment(this.thigh[s], this.pK[s], this.pH[s], 1);
      this.kneeCap[s].position.copy(this.pK[s]);
      placeLimbSegment(this.shin[s], this.pF[s], this.pK[s], 1);
      this.foot[s].position.set(this.pF[s].x, Math.max(0.06, this.pF[s].y), this.pF[s].z);
    }

    // Per-Limb High-Contrast Emerald -> Blazing Gold Feedback!
    const blend = Math.min(1, dt * 18);
    const allOk = verdict?.all ? 1 : 0;
    const locked = holdProgress >= 1 && allOk ? 1 : 0;
    this.auraL += ((verdict?.arms[0] ? 1 : 0) - this.auraL) * blend;
    this.auraR += ((verdict?.arms[1] ? 1 : 0) - this.auraR) * blend;
    this.auraBody += (allOk - this.auraBody) * blend;
    this.auraLock += (locked - this.auraLock) * blend;

    const glowCol = this.tmpGlowCol.copy(this.tmpColGreen).lerp(this.tmpColGold, this.auraLock);

    const glowL = this.auraL * (0.48 + 0.52 * this.auraLock) + snapPopL * 0.35;
    const glowR = this.auraR * (0.48 + 0.52 * this.auraLock) + snapPopR * 0.35;
    const glowB = this.auraBody * (0.36 + 0.56 * this.auraLock) + snapPopBody * 0.3 + daze * 0.4;

    this.leftUpperMat.emissive.copy(glowCol);
    this.leftUpperMat.emissiveIntensity = glowL;
    this.leftForeMat.emissive.copy(glowCol);
    this.leftForeMat.emissiveIntensity = glowL * 1.1;
    this.handMatL.emissive.copy(glowCol);
    this.handMatL.emissiveIntensity = glowL * 0.7;

    this.rightUpperMat.emissive.copy(glowCol);
    this.rightUpperMat.emissiveIntensity = glowR;
    this.rightForeMat.emissive.copy(glowCol);
    this.rightForeMat.emissiveIntensity = glowR * 1.1;
    this.handMatR.emissive.copy(glowCol);
    this.handMatR.emissiveIntensity = glowR * 0.7;

    this.bodyMat.emissive.copy(glowCol);
    this.bodyMat.emissiveIntensity = glowB;

    const u = this.ring.uniforms;
    u.uFull.value = holdProgress;
    u.uShow.value += ((verdict ? 1 : 0) - u.uShow.value) * Math.min(1, 8 * dt);
    u.uLock.value += (locked - u.uLock.value) * blend;
    this.ring.mesh.position.x = this.currentX;
    this.ring.mesh.scale.setScalar(1 + 0.05 * u.uLock.value * Math.sin(12 * time) + 0.22 * bounce + 0.08 * snapPopBody);
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry?.dispose();
    });
    for (const m of this.allMats) m.dispose();
    (this.ring.mesh.material as THREE.Material).dispose();
  }
}

// ---------- Realistic PBR Rigged Humanoid Full-Body Real-Time 3D Skeleton IK Avatar (.glb) ----------

let sharedGltfLoader: GLTFLoader | null = null;
export function getPoseGltfLoader(): GLTFLoader {
  if (!sharedGltfLoader) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
    sharedGltfLoader = new GLTFLoader();
    sharedGltfLoader.setDRACOLoader(draco);
  }
  return sharedGltfLoader;
}

interface ControlledBone {
  bone: THREE.Bone;
  restLocalQuat: THREE.Quaternion;
  restLocalDir: THREE.Vector3;
  smoothQuat: THREE.Quaternion;
}

interface FullBodyRig {
  hips: THREE.Bone | null;
  spine: ControlledBone | null;
  spine1: ControlledBone | null;
  head: ControlledBone | null;
  armL: ControlledBone | null;
  foreL: ControlledBone | null;
  armR: ControlledBone | null;
  foreR: ControlledBone | null;
  upLegL: ControlledBone | null;
  legL: ControlledBone | null;
  upLegR: ControlledBone | null;
  legR: ControlledBone | null;
  handL: THREE.Bone | null;
  handR: THREE.Bone | null;
  footL: THREE.Bone | null;
  footR: THREE.Bone | null;
}

function findBone(bones: THREE.Bone[], patterns: RegExp[]): THREE.Bone | null {
  for (const re of patterns) {
    const found = bones.find((b) => re.test(b.name));
    if (found) return found;
  }
  return null;
}

function makeControlledBone(bone: THREE.Bone | null, child: THREE.Bone | null): ControlledBone | null {
  if (!bone) return null;
  const dir = new THREE.Vector3(0, 1, 0);
  if (child && child.parent === bone && child.position.lengthSq() > 1e-6) {
    dir.copy(child.position).normalize();
  } else {
    const firstBoneChild = bone.children.find(
      (c): c is THREE.Bone => c instanceof THREE.Bone && c.position.lengthSq() > 1e-6,
    );
    if (firstBoneChild) {
      dir.copy(firstBoneChild.position).normalize();
    }
  }
  return {
    bone,
    restLocalQuat: bone.quaternion.clone(),
    restLocalDir: dir,
    smoothQuat: bone.quaternion.clone(),
  };
}

export class MixamoPoseAvatar implements IPoseAvatar {
  readonly group = new THREE.Group();
  private wrapper = new THREE.Group();
  private model: THREE.Object3D;
  private ring = createFloorHoldRing();
  private wristAura: [THREE.Mesh, THREE.Mesh];
  private wristAuraMat: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial];
  private rig: FullBodyRig;
  private detectedBoneNames: string[] = [];
  private materials: THREE.MeshStandardMaterial[] = [];

  private name: string;
  private presetId?: CharacterPresetId;
  private baseScale = 1;
  private scaleMultiplier = 1;
  private facingOffsetY = Math.PI;
  private currentX = 0;
  private auraL = 0;
  private auraR = 0;
  private auraBody = 0;
  private auraLock = 0;

  private readonly pHead = new THREE.Vector3();
  private readonly pS: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pE: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pW: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pH: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pK: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly pF: [THREE.Vector3, THREE.Vector3] = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly tmpHipMid = new THREE.Vector3();
  private readonly tmpColGreen = new THREE.Color(0x22c55e);
  private readonly tmpColGold = new THREE.Color(0xfbbf24);
  private readonly tmpGlowCol = new THREE.Color();

  private readonly tmpParentQ = new THREE.Quaternion();
  private readonly tmpWorldRestQ = new THREE.Quaternion();
  private readonly tmpCurDir = new THREE.Vector3();
  private readonly tmpTargetDir = new THREE.Vector3();
  private readonly tmpDeltaQ = new THREE.Quaternion();
  private readonly tmpDesiredLocalQ = new THREE.Quaternion();
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();

  constructor(gltf: GLTF, name: string, presetId?: CharacterPresetId) {
    this.name = name;
    this.presetId = presetId;
    this.model = gltf.scene;
    this.group.add(this.wrapper, this.ring.mesh);
    this.wrapper.add(this.model);

    const ringGeo = new THREE.TorusGeometry(0.12, 0.022, 8, 20);
    this.wristAuraMat = [
      new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0, depthWrite: false }),
      new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0, depthWrite: false }),
    ];
    this.wristAura = [new THREE.Mesh(ringGeo, this.wristAuraMat[0]), new THREE.Mesh(ringGeo, this.wristAuraMat[1])];
    this.wristAura[0].renderOrder = 3;
    this.wristAura[1].renderOrder = 3;
    this.group.add(this.wristAura[0], this.wristAura[1]);

    const bones: THREE.Bone[] = [];
    this.model.traverse((o) => {
      if (o instanceof THREE.Bone) bones.push(o);
      if (o instanceof THREE.Mesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.frustumCulled = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial && !this.materials.includes(m)) {
            m.envMapIntensity = Math.max(m.envMapIntensity ?? 1, 0.95);
            this.materials.push(m);
          }
        }
      }
    });

    this.model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.model);
    const sz = new THREE.Vector3();
    const ctr = new THREE.Vector3();
    box.getSize(sz);
    box.getCenter(ctr);
    this.baseScale = 1.88 / (sz.y > 0.05 ? sz.y : 1.88);
    this.model.position.set(-ctr.x, -box.min.y, -ctr.z);
    this.wrapper.scale.setScalar(this.baseScale);
    this.wrapper.updateMatrixWorld(true);

    const hips = findBone(bones, [/hips$/i, /pelvis$/i]);
    const spine = findBone(bones, [/spine$/i, /spine_?01$/i]);
    const spine1 = findBone(bones, [/spine1$/i, /spine2$/i, /chest$/i]);
    const neck = findBone(bones, [/neck$/i]);
    const head = findBone(bones, [/head$/i]);
    const headEnd = findBone(bones, [/headtop/i, /head_end/i]);

    const armL = findBone(bones, [/left.?arm$/i, /upper.?arm.?l/i, /arm\.?l$/i]);
    const foreL = findBone(bones, [/left.?fore.?arm$/i, /lower.?arm.?l/i, /forearm\.?l$/i]);
    const handL = findBone(bones, [/left.?hand$/i, /hand\.?l$/i]);

    const armR = findBone(bones, [/right.?arm$/i, /upper.?arm.?r/i, /arm\.?r$/i]);
    const foreR = findBone(bones, [/right.?fore.?arm$/i, /lower.?arm.?r/i, /forearm\.?r$/i]);
    const handR = findBone(bones, [/right.?hand$/i, /hand\.?r$/i]);

    const upLegL = findBone(bones, [/left.?up.?leg$/i, /thigh.?l$/i, /upper.?leg.?l$/i]);
    const legL = findBone(bones, [/left.?leg$/i, /shin.?l$/i, /calf.?l$/i, /lower.?leg.?l$/i]);
    const footL = findBone(bones, [/left.?foot$/i, /foot\.?l$/i]);

    const upLegR = findBone(bones, [/right.?up.?leg$/i, /thigh.?r$/i, /upper.?leg.?r$/i]);
    const legR = findBone(bones, [/right.?leg$/i, /shin.?r$/i, /calf.?r$/i, /lower.?leg.?r$/i]);
    const footR = findBone(bones, [/right.?foot$/i, /foot\.?r$/i]);

    if (armL && armR) {
      const pL = armL.getWorldPosition(new THREE.Vector3());
      const pR = armR.getWorldPosition(new THREE.Vector3());
      this.facingOffsetY = pL.x > pR.x ? Math.PI : 0;
    } else {
      this.facingOffsetY = Math.PI;
    }
    this.wrapper.rotation.y = this.facingOffsetY;
    this.wrapper.updateMatrixWorld(true);

    this.rig = {
      hips,
      spine: makeControlledBone(spine, spine1 ?? neck),
      spine1: makeControlledBone(spine1, neck ?? head),
      head: makeControlledBone(head, headEnd),
      armL: makeControlledBone(armL, foreL),
      foreL: makeControlledBone(foreL, handL),
      armR: makeControlledBone(armR, foreR),
      foreR: makeControlledBone(foreR, handR),
      upLegL: makeControlledBone(upLegL, legL),
      legL: makeControlledBone(legL, footL),
      upLegR: makeControlledBone(upLegR, legR),
      legR: makeControlledBone(legR, footR),
      handL,
      handR,
      footL,
      footR,
    };

    for (const b of [hips, spine, spine1, head, armL, foreL, armR, foreR, upLegL, legL, upLegR, legR]) {
      if (b) this.detectedBoneNames.push(b.name.replace(/^mixamorig:/i, ''));
    }
  }

  getInfo(): CharacterInfo {
    return {
      id: this.presetId ? `preset-${this.presetId}` : `mixamo-${this.name}`,
      presetId: this.presetId,
      name: this.name,
      isCustomGltf: !this.presetId,
      hasHumanoidRig: !!(this.rig.armL && this.rig.armR),
      detectedBones: this.detectedBoneNames,
      facingOffsetY: this.facingOffsetY,
      scaleMultiplier: this.scaleMultiplier,
    };
  }

  setFacingOffsetY(rad: number): void {
    this.facingOffsetY = rad;
    this.wrapper.rotation.y = rad;
  }

  setScaleMultiplier(scale: number): void {
    this.scaleMultiplier = scale;
  }

  getWorldX(): number {
    return this.currentX;
  }

  getHandWorldPosition(side: 0 | 1, out: THREE.Vector3): THREE.Vector3 {
    const bone = side === 0 ? this.rig.handL ?? this.rig.foreL?.bone : this.rig.handR ?? this.rig.foreR?.bone;
    if (bone) {
      bone.getWorldPosition(out);
      return out;
    }
    return out.copy(this.pW[side]);
  }

  private aimBone(
    cb: ControlledBone | null,
    targetDirWorld: THREE.Vector3,
    weight: number,
    smoothAlpha: number,
  ): void {
    if (!cb || !cb.bone.parent || targetDirWorld.lengthSq() < 1e-6) return;

    cb.bone.parent.updateWorldMatrix(true, false);
    cb.bone.parent.getWorldQuaternion(this.tmpParentQ);

    this.tmpWorldRestQ.copy(this.tmpParentQ).multiply(cb.restLocalQuat);
    this.tmpCurDir.copy(cb.restLocalDir).applyQuaternion(this.tmpWorldRestQ).normalize();
    this.tmpTargetDir.copy(targetDirWorld).normalize();

    const dot = this.tmpCurDir.dot(this.tmpTargetDir);
    if (dot < -0.995) {
      this.tmpDeltaQ.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI);
    } else {
      this.tmpDeltaQ.setFromUnitVectors(this.tmpCurDir, this.tmpTargetDir);
    }

    this.tmpDesiredLocalQ
      .copy(this.tmpParentQ)
      .invert()
      .multiply(this.tmpDeltaQ)
      .multiply(this.tmpWorldRestQ);

    if (weight < 0.999) {
      this.tmpDesiredLocalQ.slerpQuaternions(cb.restLocalQuat, this.tmpDesiredLocalQ, weight);
    }

    cb.smoothQuat.slerp(this.tmpDesiredLocalQ, smoothAlpha);
    cb.bone.quaternion.copy(cb.smoothQuat);
    cb.bone.updateMatrixWorld(false);
  }

  update(dt: number, state: AvatarRuntimeState): void {
    const { figure, verdict, holdProgress, time, party, daze, bounce, whirl, snapPopBody = 0 } = state;

    const to3 = (dst: THREE.Vector3, pt: [number, number], zOff = 0) =>
      dst.set(pt[0] * POSE_SCALE, Math.max(0.05, poseUnitToWorldY(pt[1])), zOff);

    const hipMidX = (figure.h[0][0] + figure.h[1][0]) / 2;
    this.currentX = hipMidX * POSE_SCALE;

    const dazeJitter = daze > 0.02 ? 0.065 * Math.sin(42 * time) : 0;
    const partyHop = party ? 0.14 * Math.abs(Math.sin(7 * time)) : 0;
    const cheerLift = bounce * 0.16;

    to3(this.pHead, figure.head, 0);
    for (const s of [0, 1] as const) {
      to3(this.pS[s], figure.s[s], 0);
      to3(this.pE[s], figure.e[s], -0.05);
      to3(this.pW[s], figure.w[s], -0.14);
      to3(this.pH[s], figure.h[s], 0);

      const legSpan = Math.hypot(figure.f[s][0] - figure.h[s][0], figure.f[s][1] - figure.h[s][1]);
      const bendHint = Math.max(0, Math.min(1, (1.42 - legSpan) * 1.4));
      to3(this.pK[s], figure.k[s], -0.06 - bendHint * 0.34);
      to3(this.pF[s], figure.f[s], bendHint * 0.08);
    }

    const s = this.baseScale * this.scaleMultiplier * (1 + snapPopBody * 0.05);
    this.wrapper.scale.setScalar(s);
    this.wrapper.rotation.set(0, this.facingOffsetY, 0);
    this.wrapper.position.set(this.currentX + dazeJitter, 0, 0);
    this.wrapper.updateMatrixWorld(true);

    const allBones = [
      this.rig.spine,
      this.rig.spine1,
      this.rig.head,
      this.rig.armL,
      this.rig.foreL,
      this.rig.armR,
      this.rig.foreR,
      this.rig.upLegL,
      this.rig.legL,
      this.rig.upLegR,
      this.rig.legR,
    ];
    for (const cb of allBones) {
      if (cb) cb.bone.quaternion.copy(cb.restLocalQuat);
    }
    this.wrapper.updateMatrixWorld(true);

    const smooth = Math.min(1, dt * 24);

    const shMid = this.tmpVecA.addVectors(this.pS[0], this.pS[1]).multiplyScalar(0.5);
    const hipMid = this.tmpVecB.addVectors(this.pH[0], this.pH[1]).multiplyScalar(0.5);
    const torsoDir = tmpDir.subVectors(shMid, hipMid);
    if (torsoDir.lengthSq() > 1e-4) {
      this.aimBone(this.rig.spine, torsoDir, 0.5, smooth);
      this.aimBone(this.rig.spine1, torsoDir, 0.5, smooth);
    }
    const neckDir = tmpDir.subVectors(this.pHead, shMid);
    if (neckDir.lengthSq() > 1e-4) {
      this.aimBone(this.rig.head, neckDir, 0.4, smooth);
    }

    this.aimBone(this.rig.armL, tmpDir.subVectors(this.pE[0], this.pS[0]), 1.0, smooth);
    this.aimBone(this.rig.foreL, tmpDir.subVectors(this.pW[0], this.pE[0]), 1.0, smooth);
    this.aimBone(this.rig.armR, tmpDir.subVectors(this.pE[1], this.pS[1]), 1.0, smooth);
    this.aimBone(this.rig.foreR, tmpDir.subVectors(this.pW[1], this.pE[1]), 1.0, smooth);

    this.aimBone(this.rig.upLegL, tmpDir.subVectors(this.pK[0], this.pH[0]), 1.0, smooth);
    this.aimBone(this.rig.legL, tmpDir.subVectors(this.pF[0], this.pK[0]), 1.0, smooth);
    this.aimBone(this.rig.upLegR, tmpDir.subVectors(this.pK[1], this.pH[1]), 1.0, smooth);
    this.aimBone(this.rig.legR, tmpDir.subVectors(this.pF[1], this.pK[1]), 1.0, smooth);

    this.wrapper.updateMatrixWorld(true);
    let lowestFootY = 0;
    if (this.rig.footL && this.rig.footR) {
      const fL = this.rig.footL.getWorldPosition(this.tmpVecA);
      const fR = this.rig.footR.getWorldPosition(this.tmpVecB);
      lowestFootY = Math.min(fL.y, fR.y) - 0.08;
    }
    const targetFootY = Math.max(0, Math.min(this.pF[0].y, this.pF[1].y) - 0.06) + partyHop + cheerLift;
    this.wrapper.position.y = Math.max(-0.55, targetFootY - lowestFootY);
    this.wrapper.rotation.y = this.facingOffsetY + whirl * Math.PI * 2;
    this.wrapper.updateMatrixWorld(true);

    const blend = Math.min(1, dt * 16);
    const allOk = verdict?.all ? 1 : 0;
    const locked = holdProgress >= 1 && allOk ? 1 : 0;
    this.auraL += ((verdict?.arms[0] ? 1 : 0) - this.auraL) * blend;
    this.auraR += ((verdict?.arms[1] ? 1 : 0) - this.auraR) * blend;
    this.auraBody += (allOk - this.auraBody) * blend;
    this.auraLock += (locked - this.auraLock) * blend;

    const glowCol = this.tmpGlowCol.copy(this.tmpColGreen).lerp(this.tmpColGold, this.auraLock);

    for (const side of [0, 1] as const) {
      const auraVal = side === 0 ? this.auraL : this.auraR;
      this.getHandWorldPosition(side, this.tmpVecA);
      this.wristAura[side].position.copy(this.tmpVecA);
      this.wristAura[side].rotation.set(time * 2.5, time * 1.8, 0);
      this.wristAura[side].scale.setScalar(0.85 + 0.35 * auraVal + 0.12 * this.auraLock * Math.sin(14 * time));
      this.wristAuraMat[side].color.copy(glowCol);
      this.wristAuraMat[side].opacity = auraVal * (0.65 + 0.3 * this.auraLock);
    }

    for (const m of this.materials) {
      m.emissive.copy(glowCol);
      m.emissiveIntensity = this.auraBody * (0.14 + 0.22 * this.auraLock) + daze * 0.28;
    }

    const u = this.ring.uniforms;
    u.uFull.value = holdProgress;
    u.uShow.value += ((verdict ? 1 : 0) - u.uShow.value) * Math.min(1, 7 * dt);
    u.uLock.value += (locked - u.uLock.value) * blend;
    this.ring.mesh.position.x = this.currentX;
    this.ring.mesh.scale.setScalar(1 + 0.05 * u.uLock.value * Math.sin(12 * time) + 0.2 * bounce);
  }

  dispose(): void {
    this.model.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry?.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m?.dispose();
      }
    });
    for (const ring of this.wristAura) ring.geometry.dispose();
    for (const mat of this.wristAuraMat) mat.dispose();
    (this.ring.mesh.material as THREE.Material).dispose();
  }
}
