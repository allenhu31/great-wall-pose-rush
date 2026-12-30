import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {
  applyVerticalAO,
  createCurvedBasicMaterial,
  createGreatWallSky,
  createStylizedMaterial,
  mergePainted,
  paintGeo,
} from './shaders';

export interface ArenaMood {
  label: string;
  top: number;
  mid: number;
  haze: number;
  sun: number;
  key: number;
  keyPower: number;
  hemiSky: number;
  hemiGround: number;
  floorTint: number;
  stars: number;
  beams: number;
}

export const MOODS: Record<'dawn' | 'sunset' | 'lantern' | 'finale', ArenaMood> = {
  dawn: {
    label: '晨曦长城 · Dawn Great Wall',
    top: 0x1a75d0,
    mid: 0x6ec5ff,
    haze: 0xf4f0e1,
    sun: 0xfff0be,
    key: 0xfff2d6,
    keyPower: 2.45,
    hemiSky: 0xd8f0ff,
    hemiGround: 0x8ea882,
    floorTint: 0xd6d1c7,
    stars: 0,
    beams: 0,
  },
  sunset: {
    label: '落日雄关 · Golden Sunset',
    top: 0x5c2c7a,
    mid: 0xe86c52,
    haze: 0xffcfa0,
    sun: 0xffb347,
    key: 0xffcc96,
    keyPower: 2.35,
    hemiSky: 0xffd1b8,
    hemiGround: 0xa66b56,
    floorTint: 0xe8c7b8,
    stars: 0.25,
    beams: 0.35,
  },
  lantern: {
    label: '星空灯会 · Starlight Festival',
    top: 0x0d153d,
    mid: 0x263f7d,
    haze: 0x5c5b99,
    sun: 0xffe4a0,
    key: 0xc8d4ff,
    keyPower: 1.9,
    hemiSky: 0x98afff,
    hemiGround: 0x4b4a78,
    floorTint: 0x9ea5cf,
    stars: 1.0,
    beams: 0.85,
  },
  finale: {
    label: '金龙盛典 · Golden Finale',
    top: 0x2a145c,
    mid: 0x943891,
    haze: 0xffa6d0,
    sun: 0xffd24c,
    key: 0xffe2a0,
    keyPower: 2.4,
    hemiSky: 0xffe0ff,
    hemiGround: 0xb5789c,
    floorTint: 0xf4c8e8,
    stars: 1.0,
    beams: 1.25,
  },
};

function createGreatWallDeckTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;

  // Warm polished Great Wall bluestone flagstones with subtle center red ceremonial carpet strip
  ctx.fillStyle = '#c8c3b8';
  ctx.fillRect(0, 0, 512, 1024);

  // Subtle flagstone brick grid
  const rows = 12;
  const cols = 6;
  const rh = 1024 / rows;
  const cw = 512 / cols;
  for (let r = 0; r < rows; r++) {
    for (let c = -1; c <= cols; c++) {
      const x = (c + (r % 2) * 0.5) * cw;
      ctx.fillStyle = (r + c) % 2 === 0 ? 'rgba(255,255,255,0.14)' : 'rgba(60,68,78,0.12)';
      ctx.beginPath();
      ctx.roundRect(x + 3, r * rh + 3, cw - 6, rh - 6, 8);
      ctx.fill();
    }
  }

  // Ceremonial Imperial Red-Gold Carpet Runner down the center of the Great Wall
  const carpetGrad = ctx.createLinearGradient(120, 0, 392, 0);
  carpetGrad.addColorStop(0, 'rgba(185, 28, 28, 0.25)');
  carpetGrad.addColorStop(0.5, 'rgba(220, 38, 38, 0.38)');
  carpetGrad.addColorStop(1, 'rgba(185, 28, 28, 0.25)');
  ctx.fillStyle = carpetGrad;
  ctx.fillRect(118, 0, 276, 1024);

  // Gold embroidered border lines
  ctx.fillStyle = 'rgba(253, 224, 71, 0.72)';
  ctx.fillRect(116, 0, 8, 1024);
  ctx.fillRect(388, 0, 8, 1024);

  // Outer carved stone curb edge
  ctx.fillStyle = 'rgba(255, 248, 232, 0.55)';
  ctx.fillRect(18, 0, 12, 1024);
  ctx.fillRect(482, 0, 12, 1024);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 96 / 14);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Builds a 6m Great Wall Battlement (城垛 + 大红灯笼) segment for one side. */
function buildBattlementSegment(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    // Lower stone wall parapet
    applyVerticalAO(
      paintGeo(new RoundedBoxGeometry(0.68, 0.86, 6.0, 2, 0.06), 0x8f969e, 0.84, 0, [3.75, 0.43, 0]),
      0.7,
      1.05,
    ),
    // Red-gold trim strip along inner side
    paintGeo(new RoundedBoxGeometry(0.1, 0.16, 6.0, 2, 0.03), 0xb91c1c, 0.55, 0, [3.4, 0.72, 0]),
    paintGeo(new RoundedBoxGeometry(0.12, 0.06, 6.0, 2, 0.02), 0xfbbf24, 0.35, 0.3, [3.4, 0.84, 0]),
  ];

  // Crenellations (城垛齿)
  for (const cz of [-2.2, -0.75, 0.75, 2.2]) {
    parts.push(
      applyVerticalAO(
        paintGeo(new RoundedBoxGeometry(0.72, 0.52, 0.96, 2, 0.06), 0x9ca3af, 0.82, 0, [3.75, 1.1, cz]),
        0.82,
        1.08,
      ),
    );
  }

  // Lantern pole + glowing red lantern every 6m
  parts.push(
    paintGeo(new THREE.CylinderGeometry(0.06, 0.08, 2.2, 8), 0x7f1d1d, 0.6, 0, [3.8, 1.85, 0]),
    paintGeo(new RoundedBoxGeometry(0.62, 0.08, 0.08, 2, 0.02), 0x7f1d1d, 0.6, 0, [3.55, 2.86, 0]),
    paintGeo(new THREE.SphereGeometry(0.28, 10, 8).scale(1, 0.88, 1), 0xef4444, 0.25, 0, [3.3, 2.55, 0]),
    paintGeo(new THREE.CylinderGeometry(0.14, 0.14, 0.06, 8), 0xfbbf24, 0.25, 0.35, [3.3, 2.8, 0]),
    paintGeo(new THREE.CylinderGeometry(0.14, 0.14, 0.06, 8), 0xfbbf24, 0.25, 0.35, [3.3, 2.3, 0]),
    paintGeo(new THREE.CylinderGeometry(0.03, 0.05, 0.28, 6), 0xf59e0b, 0.5, 0, [3.3, 2.12, 0]),
  );

  return mergePainted(parts);
}

/** Festive Chinese Red-Gold Paifang Ceremonial Archway (牌坊) spanning the Great Wall. */
function buildPaifangArch(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    // Crimson lacquered pillars + carved white marble drum pedestals
    parts.push(
      paintGeo(new THREE.CylinderGeometry(0.54, 0.62, 0.65, 10), 0xe5e7eb, 0.72, 0, [4.35 * s, 0.32, 0]),
      applyVerticalAO(
        paintGeo(new THREE.CylinderGeometry(0.32, 0.36, 4.9, 10), 0xb91c1c, 0.45, 0, [4.35 * s, 2.8, 0]),
        0.72,
        1.05,
      ),
      paintGeo(new THREE.CylinderGeometry(0.38, 0.38, 0.14, 10), 0xfbbf24, 0.26, 0.35, [4.35 * s, 4.7, 0]),
      // Hanging pair of grand palace lanterns
      paintGeo(new THREE.SphereGeometry(0.34, 10, 8).scale(1, 0.85, 1), 0xff3b30, 0.2, 0, [3.45 * s, 4.25, 0]),
      paintGeo(new THREE.CylinderGeometry(0.16, 0.16, 0.08, 8), 0xffd23f, 0.2, 0.4, [3.45 * s, 4.55, 0]),
    );
  }

  // Sweeping traditional glazed golden tiled roof eaves (飞檐琉璃瓦)
  parts.push(
    paintGeo(new RoundedBoxGeometry(9.6, 0.46, 0.72, 2, 0.08), 0xb91c1c, 0.45, 0, [0, 4.92, 0]),
    paintGeo(new RoundedBoxGeometry(5.6, 0.62, 0.8, 2, 0.1), 0x1e3a8a, 0.4, 0, [0, 5.15, 0]),
    paintGeo(new RoundedBoxGeometry(10.6, 0.36, 1.35, 2, 0.1), 0xf59e0b, 0.32, 0.28, [0, 5.45, 0]),
    paintGeo(new RoundedBoxGeometry(6.4, 0.42, 1.15, 2, 0.12), 0xfbbf24, 0.28, 0.32, [0, 5.88, 0]),
    // Upturned dragon-horn roof corners
    paintGeo(new THREE.ConeGeometry(0.34, 0.9, 6), 0xfbbf24, 0.28, 0.3, [-5.35, 5.72, 0], [0, 0, 0.55]),
    paintGeo(new THREE.ConeGeometry(0.34, 0.9, 6), 0xfbbf24, 0.28, 0.3, [5.35, 5.72, 0], [0, 0, -0.55]),
    // Center glowing pearl finial
    paintGeo(new THREE.SphereGeometry(0.34, 10, 8), 0xffd23f, 0.18, 0.45, [0, 6.32, 0]),
  );

  return mergePainted(parts);
}

/** Great Wall Watchtower (烽火台) flanking the rolling mountains. */
function buildWatchtower(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    applyVerticalAO(
      paintGeo(new RoundedBoxGeometry(4.4, 4.2, 4.4, 2, 0.12), 0x878f99, 0.86, 0, [0, 2.1, 0]),
      0.66,
      1.05,
    ),
    // Arched gateway dark recess
    paintGeo(new RoundedBoxGeometry(1.5, 2.1, 4.5, 2, 0.22), 0x262c36, 0.9, 0, [0, 1.1, 0]),
    // Upper stone parapet
    paintGeo(new RoundedBoxGeometry(4.8, 0.55, 4.8, 2, 0.08), 0x9aa2ac, 0.82, 0, [0, 4.35, 0]),
    // Traditional red pavilion roof atop watchtower
    paintGeo(new RoundedBoxGeometry(3.1, 1.4, 3.1, 2, 0.08), 0xb91c1c, 0.5, 0, [0, 5.2, 0]),
    paintGeo(new THREE.ConeGeometry(3.2, 1.7, 4), 0x374151, 0.65, 0, [0, 6.55, 0], [0, Math.PI / 4, 0]),
    paintGeo(new THREE.SphereGeometry(0.26, 8, 6), 0xfbbf24, 0.25, 0.4, [0, 7.45, 0]),
  ];
  return mergePainted(parts);
}

/** Chinese stylized mountain pine tree (迎客松). */
function buildChinesePine(): THREE.BufferGeometry {
  return mergePainted([
    paintGeo(new THREE.CylinderGeometry(0.18, 0.32, 2.8, 7), 0x6b4423, 0.88, 0, [0, 1.4, 0]),
    applyVerticalAO(paintGeo(new THREE.IcosahedronGeometry(1.35, 1).scale(1.35, 0.65, 1.1), 0x2d7a47, 0.78, 0, [0, 3.1, 0]), 0.7, 1.08),
    applyVerticalAO(paintGeo(new THREE.IcosahedronGeometry(1.05, 1).scale(1.3, 0.58, 1.05), 0x3b9654, 0.76, 0, [0.85, 3.85, 0.2]), 0.75, 1.12),
    applyVerticalAO(paintGeo(new THREE.IcosahedronGeometry(0.88, 1).scale(1.25, 0.55, 1.0), 0x4db364, 0.74, 0, [-0.65, 4.35, -0.15]), 0.8, 1.15),
  ]);
}

/** Stylized Wooden Kite / Mu-Yuan Airship (木鸢飞舟) for the Star Airdrop Beat! */
export function buildWoodenKitePlane(): { group: THREE.Group; propeller: THREE.Mesh } {
  const solidMat = createStylizedMaterial(0xffffff, {
    vertexColors: true,
    useVertexFinish: true,
    rim: 0.3,
    glowAmount: 0.25,
  });

  const bodyParts: THREE.BufferGeometry[] = [
    // Lacquered crimson-gold wooden fuselage
    paintGeo(new THREE.CapsuleGeometry(0.32, 1.35, 6, 12), 0xdc2626, 0.4, 0.1, [0, 0.2, 0], [0, 0, Math.PI / 2]),
    paintGeo(new THREE.SphereGeometry(0.3, 10, 8), 0xfbbf24, 0.28, 0.35, [0.88, 0.2, 0]),
    // Golden silk biplane wings
    paintGeo(new RoundedBoxGeometry(0.72, 0.1, 3.2, 2, 0.04), 0xfbbf24, 0.42, 0.15, [0.22, 0.88, 0]),
    paintGeo(new RoundedBoxGeometry(0.64, 0.1, 2.7, 2, 0.04), 0xf59e0b, 0.45, 0.12, [0.18, -0.04, 0]),
    // Wing struts
    paintGeo(new THREE.CylinderGeometry(0.035, 0.035, 0.92, 6), 0xfff3dc, 0.6, 0, [0.22, 0.42, 1.0]),
    paintGeo(new THREE.CylinderGeometry(0.035, 0.035, 0.92, 6), 0xfff3dc, 0.6, 0, [0.22, 0.42, -1.0]),
    // Tail fin (jade teal + gold)
    paintGeo(new RoundedBoxGeometry(0.45, 0.65, 0.08, 2, 0.03), 0x0d9488, 0.45, 0, [-1.02, 0.56, 0]),
    paintGeo(new RoundedBoxGeometry(0.38, 0.08, 1.15, 2, 0.03), 0xfbbf24, 0.4, 0.15, [-1.0, 0.26, 0]),
    // Cute pilot head with red scarf
    paintGeo(new THREE.SphereGeometry(0.22, 10, 8), 0xffcfa6, 0.55, 0, [-0.08, 0.62, 0]),
    paintGeo(new THREE.SphereGeometry(0.23, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), 0x1e3a8a, 0.5, 0, [-0.1, 0.65, 0]),
  ];

  const propGeo = mergePainted([
    paintGeo(new THREE.SphereGeometry(0.11, 8, 6), 0xdc2626, 0.3, 0, [0, 0, 0]),
    paintGeo(new RoundedBoxGeometry(0.06, 0.85, 0.12, 2, 0.02), 0xfff3dc, 0.45, 0, [0, 0, 0]),
  ]);

  const group = new THREE.Group();
  const hull = new THREE.Mesh(mergePainted(bodyParts), solidMat);
  hull.castShadow = true;
  const propeller = new THREE.Mesh(propGeo, solidMat);
  propeller.position.set(1.16, 0.2, 0);
  group.add(hull, propeller);
  return { group, propeller };
}

/** Red-Gold Parachute + Spinning Golden Star dropped by the Wooden Kite! */
export function buildParachuteStarGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    paintGeo(new THREE.OctahedronGeometry(0.42, 0).scale(1, 1, 0.42), 0xffd23f, 0.2, 0.4, [0, 0, 0]),
  ];
  // Striped red-and-cream silk parachute canopy
  const segs = 10;
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const slice = new THREE.SphereGeometry(0.62, 4, 6, a0, (Math.PI * 2) / segs, 0, Math.PI * 0.48);
    parts.push(paintGeo(slice, i % 2 === 0 ? 0xdc2626 : 0xfff5e0, 0.5, 0, [0, 0.78, 0]));
    if (i % 2 === 0) {
      const rx = Math.cos(a0) * 0.58;
      const rz = Math.sin(a0) * 0.58;
      const cord = new THREE.CylinderGeometry(0.012, 0.012, 0.72, 4);
      cord.translate(rx * 0.5, 0.54, rz * 0.5);
      parts.push(paintGeo(cord, 0xfef08a, 0.6, 0));
    }
  }
  return mergePainted(parts);
}

/** Festive Great Wall War Drummer NPC for the Marching Band Parade beat! */
export function buildDrummerGeometry(): THREE.BufferGeometry {
  return mergePainted([
    // Crimson festive tunic
    paintGeo(new THREE.CylinderGeometry(0.2, 0.28, 0.68, 10), 0xdc2626, 0.52, 0, [0, 0.85, 0]),
    paintGeo(new THREE.CylinderGeometry(0.26, 0.26, 0.08, 10), 0xfbbf24, 0.3, 0.3, [0, 0.68, 0]),
    // Legs
    paintGeo(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8), 0x1e293b, 0.7, 0, [-0.12, 0.26, 0]),
    paintGeo(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8), 0x1e293b, 0.7, 0, [0.12, 0.26, 0]),
    // Head & festive headband
    paintGeo(new THREE.SphereGeometry(0.22, 10, 8), 0xffcfa6, 0.55, 0, [0, 1.38, 0]),
    paintGeo(new THREE.CylinderGeometry(0.23, 0.23, 0.14, 10), 0xfbbf24, 0.35, 0.2, [0, 1.52, 0]),
    // Red Chinese war drum strapped in front (+Z)
    paintGeo(new THREE.CylinderGeometry(0.24, 0.24, 0.26, 12), 0xb91c1c, 0.4, 0, [0, 0.86, 0.38]),
    paintGeo(new THREE.CylinderGeometry(0.22, 0.22, 0.28, 12), 0xfff5e0, 0.6, 0, [0, 0.86, 0.38]),
  ]);
}

/** Manages the entire scrolling Great Wall of China 3D Arena, lighting moods, and sky lanterns! */
export class GreatWallArena {
  readonly group = new THREE.Group();
  readonly sky = createGreatWallSky();

  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fog: THREE.Fog;
  private floorMesh: THREE.Mesh;
  private floorTex: THREE.CanvasTexture;
  private floorMat: THREE.MeshStandardMaterial;

  private battlementLeft: THREE.InstancedMesh;
  private battlementRight: THREE.InstancedMesh;
  private arches: THREE.InstancedMesh;
  private towers: THREE.InstancedMesh;
  private pines: THREE.InstancedMesh;
  private skyLanterns: THREE.InstancedMesh;
  private lanternSeeds: Array<{ x: number; y: number; z: number; spd: number; phase: number }> = [];

  private moved = 0;
  private lastLaidOutMoved = -1;
  private turboMode = false;
  private curMood: ArenaMood = { ...MOODS.dawn };
  private fromMood: ArenaMood = { ...MOODS.dawn };
  private toMood: ArenaMood = { ...MOODS.dawn };
  private moodT = 1;
  private moodDur = 1;

  private readonly tmpObj = new THREE.Object3D();
  private readonly tmpColA = new THREE.Color();
  private readonly tmpColB = new THREE.Color();

  constructor(
    scene: THREE.Scene,
    sunLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    fog: THREE.Fog,
  ) {
    this.sunLight = sunLight;
    this.hemiLight = hemiLight;
    this.fog = fog;

    scene.add(this.sky.mesh);
    scene.add(this.group);

    const solidMat = createStylizedMaterial(0xffffff, {
      vertexColors: true,
      useVertexFinish: true,
      rim: 0.22,
      glowAmount: 0.2,
    });

    // Translucent glossy Great Wall flagstone runway (shows inverted wall mirror reflections beneath!)
    this.floorTex = createGreatWallDeckTexture();
    this.floorMat = createStylizedMaterial(MOODS.dawn.floorTint, {
      map: this.floorTex,
      roughness: 0.22,
      rim: 0,
      transparent: true,
      opacity: 0.78,
    });
    const floorGeo = new THREE.PlaneGeometry(7.2, 96, 1, 40).rotateX(-Math.PI / 2);
    this.floorMesh = new THREE.Mesh(floorGeo, this.floorMat);
    this.floorMesh.position.z = -39;
    this.floorMesh.receiveShadow = true;
    this.floorMesh.renderOrder = -10;
    this.group.add(this.floorMesh);

    // Rolling Emerald Chinese Mountains flanking both sides of the Great Wall
    const mtnGeo = this.buildEmeraldMountains();
    const mtnMesh = new THREE.Mesh(mtnGeo, solidMat);
    mtnMesh.receiveShadow = true;
    this.group.add(mtnMesh);

    // Repeating Battlements + Red Lanterns along both flanks (14 × 6m = 84m loop)
    const batGeoR = buildBattlementSegment();
    const batGeoL = batGeoR.clone().scale(-1, 1, 1);
    // Fix winding after negative X scale
    const posL = batGeoL.attributes.position;
    for (let i = 0; i < posL.count; i += 3) {
      for (const attrName of ['position', 'normal', 'color', 'finish'] as const) {
        const attr = batGeoL.attributes[attrName] as THREE.BufferAttribute;
        if (!attr) continue;
        const stride = attr.itemSize;
        for (let k = 0; k < stride; k++) {
          const i1 = (i + 1) * stride + k;
          const i2 = (i + 2) * stride + k;
          const tmp = attr.array[i1];
          (attr.array as Float32Array)[i1] = attr.array[i2];
          (attr.array as Float32Array)[i2] = tmp;
        }
      }
    }
    batGeoL.computeVertexNormals();

    this.battlementRight = new THREE.InstancedMesh(batGeoR, solidMat, 14);
    this.battlementLeft = new THREE.InstancedMesh(batGeoL, solidMat, 14);
    this.battlementRight.frustumCulled = false;
    this.battlementLeft.frustumCulled = false;
    this.group.add(this.battlementLeft, this.battlementRight);

    // Repeating Paifang Archways (4 × 21m = 84m loop)
    this.arches = new THREE.InstancedMesh(buildPaifangArch(), solidMat, 4);
    this.arches.frustumCulled = false;
    this.group.add(this.arches);

    // Distant Watchtowers (烽火台)
    this.towers = new THREE.InstancedMesh(buildWatchtower(), solidMat, 6);
    this.towers.frustumCulled = false;
    this.group.add(this.towers);

    // Chinese Mountain Pines (迎客松)
    this.pines = new THREE.InstancedMesh(buildChinesePine(), solidMat, 22);
    this.pines.frustumCulled = false;
    this.group.add(this.pines);

    // Floating Glowing Kongming Sky Lanterns (孔明灯)
    const lanternGeo = mergePainted([
      paintGeo(new THREE.CylinderGeometry(0.24, 0.16, 0.42, 8), 0xffaa33, 0.15, 0, [0, 0, 0]),
      paintGeo(new THREE.SphereGeometry(0.12, 6, 5), 0xfff8cc, 0.1, 0, [0, -0.18, 0]),
    ]);
    const lanternMat = createCurvedBasicMaterial({ vertexColors: true });
    this.skyLanterns = new THREE.InstancedMesh(lanternGeo, lanternMat, 24);
    this.skyLanterns.frustumCulled = false;
    for (let i = 0; i < 24; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      this.lanternSeeds.push({
        x: side * (7 + ((i * 19) % 24)),
        y: 3 + ((i * 11) % 18),
        z: -8 - ((i * 23) % 72),
        spd: 0.45 + (i % 5) * 0.12,
        phase: i * 1.3,
      });
    }
    this.group.add(this.skyLanterns);

    // Distant mountain silhouette peaks + fluffy clouds
    const distantPeaks = mergePainted([
      paintGeo(new THREE.ConeGeometry(34, 38, 6), 0x4b8783, 0.95, 0, [-52, 10, -115]),
      paintGeo(new THREE.ConeGeometry(28, 30, 6), 0x5c9a92, 0.95, 0, [-14, 9, -128]),
      paintGeo(new THREE.ConeGeometry(38, 42, 6), 0x437c7a, 0.95, 0, [28, 12, -122]),
      paintGeo(new THREE.ConeGeometry(30, 32, 6), 0x528f88, 0.95, 0, [66, 10, -112]),
    ]);
    const peakMesh = new THREE.Mesh(distantPeaks, solidMat);
    peakMesh.frustumCulled = false;
    this.group.add(peakMesh);

    this.applyMood();
    this.initStaticInstanceTransforms();
    this.layoutInstances(0);
  }

  setPerformanceMode(turbo: boolean): void {
    if (this.turboMode === turbo) return;
    this.turboMode = turbo;
    // Making floor opaque in Turbo mode eliminates full-screen alpha-blend overdraw on older GPUs!
    this.floorMat.transparent = !turbo;
    this.floorMat.opacity = turbo ? 1 : 0.78;
    this.floorMat.needsUpdate = true;
    this.skyLanterns.count = turbo ? 10 : this.lanternSeeds.length;
  }

  private initStaticInstanceTransforms(): void {
    // Compose rotation & scale ONCE on startup; per-frame scrolling only updates Z float in-place!
    for (let i = 0; i < 14; i++) {
      this.tmpObj.position.set(0, 0, 10 - i * 6);
      this.tmpObj.rotation.set(0, 0, 0);
      this.tmpObj.scale.setScalar(1);
      this.tmpObj.updateMatrix();
      this.battlementRight.setMatrixAt(i, this.tmpObj.matrix);
      this.battlementLeft.setMatrixAt(i, this.tmpObj.matrix);
    }
    for (let i = 0; i < 4; i++) {
      this.tmpObj.position.set(0, 0, 10 - (10 + i * 21));
      this.tmpObj.rotation.set(0, 0, 0);
      this.tmpObj.scale.setScalar(1);
      this.tmpObj.updateMatrix();
      this.arches.setMatrixAt(i, this.tmpObj.matrix);
    }
    for (let i = 0; i < 6; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      this.tmpObj.position.set(side * (13.5 + (i % 3) * 1.4), 0.2, 10 - (6 + i * 14));
      this.tmpObj.rotation.set(0, side * 0.22, 0);
      this.tmpObj.scale.setScalar(1.05 + (i % 2) * 0.18);
      this.tmpObj.updateMatrix();
      this.towers.setMatrixAt(i, this.tmpObj.matrix);
    }
    for (let i = 0; i < 22; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const dist = 7.4 + ((i * 7) % 13);
      this.tmpObj.position.set(side * dist, -0.3 + dist * 0.12, 10 - i * 3.8);
      this.tmpObj.rotation.set(0, i * 1.1, 0);
      this.tmpObj.scale.setScalar(0.75 + (i % 4) * 0.22);
      this.tmpObj.updateMatrix();
      this.pines.setMatrixAt(i, this.tmpObj.matrix);
    }
  }

  private buildEmeraldMountains(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const xs = [4.05, 5.2, 7.5, 11.5, 18, 28, 44];
      const segZ = 28;
      const pos: number[] = [];
      const col: number[] = [];
      const idx: number[] = [];
      const cLow = new THREE.Color(0x2f7d4b);
      const cHigh = new THREE.Color(0x7ac75c);
      const tmp = new THREE.Color();

      for (let r = 0; r <= segZ; r++) {
        const z = 12 - r * 3.5;
        for (const xAbs of xs) {
          const x = side * xAbs;
          const dist = Math.max(0, xAbs - 4.05);
          const ridge =
            dist > 0.2
              ? -1.2 +
                Math.min(10, dist * 0.24) +
                Math.sin(z * 0.14 + xAbs * 0.22 + side) * (0.6 + dist * 0.08)
              : -0.35;
          pos.push(x, ridge, z);
          tmp.lerpColors(cLow, cHigh, Math.max(0, Math.min(1, (ridge + 1.5) / 8)));
          col.push(tmp.r, tmp.g, tmp.b);
        }
      }
      const stride = xs.length;
      for (let r = 0; r < segZ; r++) {
        for (let c = 0; c < stride - 1; c++) {
          const a = r * stride + c;
          const b = a + 1;
          const d = a + stride;
          const e = d + 1;
          if (side > 0) idx.push(a, b, e, a, e, d);
          else idx.push(a, e, b, a, d, e);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      geo.setIndex(idx);
      const nonIdx = geo.toNonIndexed();
      geo.dispose();
      nonIdx.computeVertexNormals();
      const cnt = nonIdx.attributes.position.count;
      const finish = new Float32Array(cnt * 2);
      for (let i = 0; i < cnt; i++) {
        finish[i * 2] = 0.92;
        finish[i * 2 + 1] = 0;
      }
      nonIdx.setAttribute('finish', new THREE.BufferAttribute(finish, 2));
      parts.push(nonIdx);
    }
    return mergePainted(parts);
  }

  transitionMood(target: ArenaMood, seconds = 2.5): void {
    this.fromMood = { ...this.curMood };
    this.toMood = { ...target };
    this.moodT = 0;
    this.moodDur = Math.max(0.05, seconds);
  }

  private applyMood(): void {
    const m = this.curMood;
    this.sky.uniforms.uTop.value.setHex(m.top);
    this.sky.uniforms.uMid.value.setHex(m.mid);
    this.sky.uniforms.uHaze.value.setHex(m.haze);
    this.sky.uniforms.uSunColor.value.setHex(m.sun);
    this.sky.uniforms.uStars.value = m.stars;
    this.sky.uniforms.uBeams.value = m.beams;

    this.fog.color.setHex(m.haze);
    this.sunLight.color.setHex(m.key);
    this.sunLight.intensity = m.keyPower;
    this.hemiLight.color.setHex(m.hemiSky);
    this.hemiLight.groundColor.setHex(m.hemiGround);
    this.floorMat.color.setHex(m.floorTint);
  }

  private layoutInstances(time: number): void {
    const loopLen = 84;
    const modZ = (baseZ: number) => {
      const z = (((baseZ + this.moved) % loopLen) + loopLen) % loopLen;
      return 10 - z;
    };

    // Fast-path: update ONLY Z-translation slot (index 14) when track actually moved!
    if (this.moved !== this.lastLaidOutMoved) {
      this.lastLaidOutMoved = this.moved;
      const batR = this.battlementRight.instanceMatrix.array as Float32Array;
      const batL = this.battlementLeft.instanceMatrix.array as Float32Array;
      for (let i = 0; i < 14; i++) {
        const z = modZ(i * 6);
        batR[i * 16 + 14] = z;
        batL[i * 16 + 14] = z;
      }
      this.battlementRight.instanceMatrix.needsUpdate = true;
      this.battlementLeft.instanceMatrix.needsUpdate = true;

      const archArr = this.arches.instanceMatrix.array as Float32Array;
      for (let i = 0; i < 4; i++) {
        archArr[i * 16 + 14] = modZ(10 + i * 21);
      }
      this.arches.instanceMatrix.needsUpdate = true;

      const towerArr = this.towers.instanceMatrix.array as Float32Array;
      for (let i = 0; i < 6; i++) {
        towerArr[i * 16 + 14] = modZ(6 + i * 14);
      }
      this.towers.instanceMatrix.needsUpdate = true;

      const pineArr = this.pines.instanceMatrix.array as Float32Array;
      for (let i = 0; i < 22; i++) {
        pineArr[i * 16 + 14] = modZ(i * 3.8);
      }
      this.pines.instanceMatrix.needsUpdate = true;
    }

    // Floating Kongming Sky Lanterns
    const lanternCount = this.skyLanterns.count;
    for (let i = 0; i < lanternCount; i++) {
      const s = this.lanternSeeds[i];
      const y = ((s.y + time * s.spd) % 22) + 2.2;
      this.tmpObj.position.set(s.x + Math.sin(time * 0.9 + s.phase) * 0.6, y, s.z);
      this.tmpObj.rotation.set(0, time * 0.4 + s.phase, Math.sin(time * 1.4 + s.phase) * 0.08);
      this.tmpObj.scale.setScalar(0.85 + (i % 3) * 0.22);
      this.tmpObj.updateMatrix();
      this.skyLanterns.setMatrixAt(i, this.tmpObj.matrix);
    }
    this.skyLanterns.instanceMatrix.needsUpdate = true;
  }

  scroll(deltaMetres: number): void {
    this.moved += deltaMetres;
    this.floorTex.offset.y = (this.moved / 14) % 1;
  }

  update(dt: number, time: number): void {
    this.sky.uniforms.uTime.value = time;
    if (this.moodT < 1) {
      this.moodT = Math.min(1, this.moodT + dt / this.moodDur);
      const t = this.moodT * this.moodT * (3 - 2 * this.moodT);
      const lerpHex = (a: number, b: number) =>
        this.tmpColA.setHex(a).lerp(this.tmpColB.setHex(b), t).getHex();

      this.curMood = {
        label: this.toMood.label,
        top: lerpHex(this.fromMood.top, this.toMood.top),
        mid: lerpHex(this.fromMood.mid, this.toMood.mid),
        haze: lerpHex(this.fromMood.haze, this.toMood.haze),
        sun: lerpHex(this.fromMood.sun, this.toMood.sun),
        key: lerpHex(this.fromMood.key, this.toMood.key),
        keyPower: THREE.MathUtils.lerp(this.fromMood.keyPower, this.toMood.keyPower, t),
        hemiSky: lerpHex(this.fromMood.hemiSky, this.toMood.hemiSky),
        hemiGround: lerpHex(this.fromMood.hemiGround, this.toMood.hemiGround),
        floorTint: lerpHex(this.fromMood.floorTint, this.toMood.floorTint),
        stars: THREE.MathUtils.lerp(this.fromMood.stars, this.toMood.stars, t),
        beams: THREE.MathUtils.lerp(this.fromMood.beams, this.toMood.beams, t),
      };
      this.applyMood();
    }
    this.layoutInstances(time);
  }
}
