import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { PoseDef, Vec2Tuple, WallSkin } from '../types';
import {
  ALL_POSES,
  FINALE_POSE,
  POSE_SCALE,
  buildTextbookFigure,
  poseUnitToWorldY,
} from '../pose/poseDefinitions';
import {
  applyVerticalAO,
  createCurvedBasicMaterial,
  createStylizedMaterial,
  mergePainted,
  paintGeo,
} from './shaders';

const WALL_HALF_W = 2.05;
const WALL_H = 2.94;
const WALL_THICK = 0.21;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 2D Tapered Capsule Signed Distance Function */
function capsuleSdf(
  px: number,
  py: number,
  a: Vec2Tuple,
  b: Vec2Tuple,
  ra: number,
  rb: number,
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = clamp(((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(px - a[0] - dx * t, py - a[1] - dy * t) - lerp(ra, rb, t);
}

/** Polynomial smooth-minimum (organic blending between limbs & torso) */
function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/** Builds a 2D Signed Distance Field of the human cutout silhouette in world meters (x, y). */
function createPoseCutoutSdf(pose: PoseDef): (x: number, y: number) => number {
  const fig = buildTextbookFigure(pose, true);
  const cx = (fig.s[0][0] + fig.s[1][0]) / 2;
  const cy = fig.s[0][1];
  const waist: Vec2Tuple = [cx, cy - 0.75];
  const pelvis: Vec2Tuple = [cx, cy - 1.08];
  const chest: Vec2Tuple = [cx, cy - 0.12];

  const handTips: [Vec2Tuple, Vec2Tuple] = [0, 1].map((side) => {
    const [ex, ey] = fig.e[side];
    const [wx, wy] = fig.w[side];
    const len = Math.hypot(wx - ex, wy - ey) || 1;
    return [wx + ((wx - ex) / len) * 0.24, wy + ((wy - ey) / len) * 0.24] as Vec2Tuple;
  }) as [Vec2Tuple, Vec2Tuple];

  return (wx: number, wy: number) => {
    const ux = wx / POSE_SCALE;
    const uy = wy / POSE_SCALE - 3.72;
    let d = smin(
      capsuleSdf(ux, uy, chest, waist, 0.62, 0.52),
      capsuleSdf(ux, uy, waist, pelvis, 0.52, 0.62),
      0.3,
    );
    d = smin(d, Math.hypot(ux - cx, (uy - cy - 0.96) * 0.92) - 0.78, 0.16);
    for (const side of [0, 1] as const) {
      d = smin(d, capsuleSdf(ux, uy, fig.s[side], fig.e[side], 0.41, 0.37), 0.22);
      d = smin(d, capsuleSdf(ux, uy, fig.e[side], handTips[side], 0.37, 0.44), 0.1);
      d = smin(d, capsuleSdf(ux, uy, fig.h[side], fig.k[side], 0.46, 0.4), 0.2);
      d = smin(d, capsuleSdf(ux, uy, fig.k[side], fig.f[side], 0.4, 0.46), 0.1);
    }
    return d * POSE_SCALE;
  };
}

/** Marching Squares contour tracer on a 2D SDF grid -> closed polygons. */
function marchingSquares(
  sdf: (x: number, y: number) => number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  step: number,
): Vec2Tuple[][] {
  const cols = Math.ceil((maxX - minX) / step);
  const rows = Math.ceil((maxY - minY) / step);
  const stride = cols + 1;
  const field = new Float32Array(stride * (rows + 1));

  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      field[r * stride + c] = sdf(minX + c * step, minY + r * step) || 1e-6;
    }
  }

  const nextEdge = new Map<number, number>();
  const edgePt = new Map<number, Vec2Tuple>();

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * stride + c;
      const corners = [idx, idx + 1, idx + 1 + stride, idx + stride];
      const edges = [2 * idx, 2 * (idx + 1) + 1, 2 * (idx + stride), 2 * idx + 1];

      for (let a = 0; a < 4; a++) {
        if (field[corners[a]] >= 0 || field[corners[(a + 1) % 4]] < 0) continue;
        for (let off = 1; off < 4; off++) {
          const b = (a + off) % 4;
          if (!(field[corners[b]] < 0) && !(field[corners[(b + 1) % 4]] >= 0)) {
            nextEdge.set(edges[a], edges[b]);
            break;
          }
        }
        const i0 = corners[a];
        const i1 = corners[(a + 1) % 4];
        const t = field[i0] / (field[i0] - field[i1]);
        edgePt.set(edges[a], [
          minX + lerp(i0 % stride, i1 % stride, t) * step,
          minY + lerp(Math.floor(i0 / stride), Math.floor(i1 / stride), t) * step,
        ]);
      }
    }
  }

  const loops: Vec2Tuple[][] = [];
  for (const start of nextEdge.keys()) {
    const poly: Vec2Tuple[] = [];
    let cur: number | undefined = start;
    while (cur !== undefined && nextEdge.has(cur)) {
      const pt = edgePt.get(cur);
      if (pt) poly.push(pt);
      const nxt = nextEdge.get(cur);
      nextEdge.delete(cur);
      cur = nxt;
    }
    if (poly.length > 5) loops.push(poly);
  }
  return loops;
}

function signedArea(poly: Vec2Tuple[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

function pointInPoly(poly: Vec2Tuple[], pt: Vec2Tuple): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function simplifyPoly(poly: Vec2Tuple[]): Vec2Tuple[] {
  const out: Vec2Tuple[] = [poly[0]];
  let anchor = 0;
  for (let i = 2; i <= poly.length; i++) {
    const a = poly[anchor];
    const b = poly[i % poly.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let diverge = len > 0.48;
    for (let k = anchor + 1; k < i && !diverge; k++) {
      const dist = Math.abs((poly[k][0] - a[0]) * (b[1] - a[1]) - (poly[k][1] - a[1]) * (b[0] - a[0])) / len;
      if (dist > 0.004) diverge = true;
    }
    if (diverge) {
      out.push(poly[i - 1]);
      anchor = i - 1;
    }
  }
  return out;
}

/** Builds a smooth 3D tube along a polyline for the glowing neon rim around the cutout hole! */
function buildRimTube(pts: Array<[number, number, number]>, radius = 0.068, sides = 8): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const tan = new THREE.Vector3();
  const norm = new THREE.Vector3();
  const zAxis = new THREE.Vector3(0, 0, 1);

  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    tan.set(next[0] - prev[0], next[1] - prev[1], next[2] - prev[2]).normalize();
    norm.crossVectors(tan, zAxis).normalize();
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * Math.PI * 2;
      const ca = Math.cos(ang) * radius;
      const sa = Math.sin(ang) * radius;
      pos.push(pts[i][0] + norm.x * ca, pts[i][1] + norm.y * ca, pts[i][2] + sa);
      if (i < pts.length - 1) {
        const a = i * sides + s;
        const b = i * sides + ((s + 1) % sides);
        idx.push(a, b + sides, b, a, a + sides, b + sides);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return paintGeo(geo, 0xffffff, 0.3, 0);
}

/** Builds flat 2D cartoon guide silhouette doll rendered inside the wall cutout hole. */
function buildGuideDoll(pose: PoseDef): THREE.BufferGeometry {
  const fig = buildTextbookFigure(pose, true);
  const cx = (fig.s[0][0] + fig.s[1][0]) / 2;
  const cy = fig.s[0][1];

  interface Seg {
    a: Vec2Tuple;
    b: Vec2Tuple;
    r: number;
    r2: number;
    color: number;
  }
  const segs: Seg[] = [];
  const push = (
    color: number,
    r: number,
    a: Vec2Tuple,
    b: Vec2Tuple,
    r2 = r,
    t0 = 0,
    t1 = 1,
  ) => {
    const pt = (t: number): Vec2Tuple => [
      POSE_SCALE * lerp(a[0], b[0], t),
      poseUnitToWorldY(lerp(a[1], b[1], t)),
    ];
    segs.push({ a: pt(t0), b: pt(t1), r: POSE_SCALE * r, r2: POSE_SCALE * r2, color });
  };

  for (const side of [0, 1] as const) {
    const s = side ? 1 : -1;
    const [fx, fy] = fig.f[side];
    push(0xffcfa6, 0.24, fig.h[side], fig.k[side], 0.2);
    push(0xffcfa6, 0.19, fig.k[side], [fx, fy + 0.2]);
    push(0x1f2937, 0.23, [fx - 0.05 * s, fy + 0.2], [fx + 0.15 * s, fy + 0.2]);
    push(0x28364a, 0.3, fig.h[side], fig.k[side], 0.3, 0, 0.45);
  }
  // Jade tunic + gold sash
  push(0x28364a, 0.4, [cx, cy - 0.9], [cx, cy - 0.98], 0.42);
  push(0x14b8a6, 0.42, [cx, cy - 0.24], [cx, cy - 0.68], 0.39);
  push(0xfbbf24, 0.41, [cx, cy - 0.72], [cx, cy - 0.78], 0.41);
  // Head & Chinese warrior bun + red ribbon
  push(0x6b3b1e, 0.5, [cx, cy + 0.72], [cx, cy + 0.82]);
  push(0xef4444, 0.14, [cx - 0.12, cy + 1.05], [cx + 0.12, cy + 1.05]);

  for (const side of [0, 1] as const) {
    const [ex, ey] = fig.e[side];
    const [wx, wy] = fig.w[side];
    const len = Math.hypot(wx - ex, wy - ey) || 1;
    push(0xffcfa6, 0.19, fig.s[side], fig.e[side]);
    push(0xffcfa6, 0.18, fig.e[side], fig.w[side]);
    push(0x14b8a6, 0.26, fig.s[side], fig.e[side], 0.26, 0, 0.4);
    push(0xffcfa6, 0.24, fig.w[side], [wx + ((wx - ex) / len) * 0.16, wy + ((wy - ey) / len) * 0.16], 0.26, 0.5);
  }

  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const tmpCol = new THREE.Color();

  const emitCapsule = (seg: Seg, pad: number) => {
    const ang = Math.atan2(seg.b[1] - seg.a[1], seg.b[0] - seg.a[0]);
    const base = pos.length / 3;
    tmpCol.setHex(pad > 0 ? 0x1e293b : seg.color);
    for (let i = 0; i < 18; i++) {
      const capB = i <= 8;
      const theta = ang - Math.PI / 2 + (Math.PI * (capB ? i : i - 1)) / 8;
      const [ox, oy] = capB ? seg.b : seg.a;
      const rad = (capB ? seg.r2 : seg.r) + pad;
      pos.push(ox + Math.cos(theta) * rad, oy + Math.sin(theta) * rad, 0);
      col.push(tmpCol.r, tmpCol.g, tmpCol.b);
      if (i > 1) idx.push(base, base + i - 1, base + i);
    }
  };

  for (const s of segs) emitCapsule(s, 0.032);
  for (const s of segs) emitCapsule(s, 0);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

export interface CutoutWallGeometries {
  doors: [THREE.BufferGeometry, THREE.BufferGeometry];
  rim: THREE.BufferGeometry;
  doll: THREE.BufferGeometry;
}

const cutoutCache = new Map<string, CutoutWallGeometries>();

/**
 * Generates (and caches) a real 3D double-door beveled wall with a Marching Squares
 * human-shaped cutout hole for any of the 24 Great Wall poses!
 */
export function getPoseCutoutGeometries(pose: PoseDef): CutoutWallGeometries {
  const key = pose.id;
  const cached = cutoutCache.get(key);
  if (cached) return cached;

  const poseSdf = createPoseCutoutSdf(pose);
  const splitX = (pose.lean ?? 0) * 1.1 * 2 * POSE_SCALE;

  const doors = ([-1, 1] as const).map((side) => {
    // Wall half SDF minus human cutout SDF
    const halfSdf = (x: number, y: number) => {
      const bx = Math.abs(x) - WALL_HALF_W + 0.12;
      const by = Math.abs(y - 1.47 + 0.4) - 1.47 - 0.4 + 0.12;
      const wallBox = Math.hypot(Math.max(bx, 0), Math.max(by, 0)) + Math.min(Math.max(bx, by), 0) - 0.12;
      return Math.max(Math.max(wallBox, -y), -poseSdf(x, y), side * (splitX - x));
    };

    const projectToIso = (pt: Vec2Tuple): Vec2Tuple => {
      let [x, y] = pt;
      for (let it = 0; it < 2; it++) {
        const gx = (halfSdf(x + 0.004, y) - halfSdf(x - 0.004, y)) / 0.008;
        const gy = (halfSdf(x, y + 0.004) - halfSdf(x, y - 0.004)) / 0.008;
        const mag2 = gx * gx + gy * gy;
        if (mag2 < 0.2) break;
        const step = clamp(halfSdf(x, y), -0.02, 0.02) / mag2;
        x -= gx * step;
        y -= gy * step;
      }
      return [x, y];
    };

    const loops = marchingSquares(
      halfSdf,
      -WALL_HALF_W - 0.1,
      -0.1,
      WALL_HALF_W + 0.1,
      WALL_H + 0.1,
      0.055,
    ).map((l) => simplifyPoly(l.map(projectToIso)));

    const outers = loops.filter((l) => signedArea(l) > 0.18);
    const holes = loops.filter((l) => signedArea(l) <= 0);

    const pos: number[] = [];
    const norm: number[] = [];
    const col: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];

    const pushV = (
      x: number,
      y: number,
      z: number,
      nx: number,
      ny: number,
      nz: number,
      shade: number,
    ) => {
      pos.push(x, y, z);
      norm.push(nx, ny, nz);
      col.push(shade, shade, shade);
      uv.push(x / (WALL_HALF_W * 2) + 0.5, 0.045 + 0.955 * clamp(y / WALL_H, 0, 1));
      return pos.length / 3 - 1;
    };

    for (const outer of outers) {
      const group = [outer, ...holes.filter((h) => pointInPoly(outer, h[0]))];
      const frontVerts: number[] = [];
      const backVerts: number[] = [];

      for (const ring of group) {
        const rings = ring.map(([x, y], i) => {
          const [px, py] = ring[(i + ring.length - 1) % ring.length];
          const [nxPt, nyPt] = ring[(i + 1) % ring.length];
          const len = Math.hypot(nxPt - px, nyPt - py) || 1;
          const ox = (nyPt - py) / len;
          const oy = -(nxPt - px) / len;
          const bev = Math.abs(x - splitX) < 0.008 || y < 0.008 ? 0 : 0.048;
          const s2 = Math.SQRT1_2;
          const v0 = pushV(x - ox * bev, y - oy * bev, WALL_THICK, 0, 0, 1, 1);
          const v1 = pushV(x - ox * bev * 0.3, y - oy * bev * 0.3, WALL_THICK - 0.3 * bev, ox * s2, oy * s2, s2, 1);
          const v2 = pushV(x, y, WALL_THICK - bev, ox, oy, 0, 0.9);
          const v3 = pushV(x, y, -WALL_THICK, ox, oy, 0, 0.62);
          const vBack = pushV(x, y, -WALL_THICK, 0, 0, -1, 0.62);
          frontVerts.push(v0);
          backVerts.push(vBack);
          return [v0, v1, v2, v3];
        });

        for (let i = 0; i < rings.length; i++) {
          const a = rings[i];
          const b = rings[(i + 1) % rings.length];
          for (let k = 0; k < 3; k++) {
            idx.push(a[k], a[k + 1], b[k + 1], a[k], b[k + 1], b[k]);
          }
        }
      }

      const vecRings = group.map((r) => r.map(([x, y]) => new THREE.Vector2(x, y)));
      const flat = group.flat();
      const tris = THREE.ShapeUtils.triangulateShape(vecRings[0], vecRings.slice(1));
      for (const [ia, ib, ic] of tris) {
        const [ax, ay] = flat[ia];
        const [bx, by] = flat[ib];
        const [cx, cy] = flat[ic];
        const ccw = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay) > 0;
        idx.push(
          frontVerts[ia],
          frontVerts[ccw ? ib : ic],
          frontVerts[ccw ? ic : ib],
          backVerts[ia],
          backVerts[ccw ? ic : ib],
          backVerts[ccw ? ib : ic],
        );
      }
    }

    const panelGeo = new THREE.BufferGeometry();
    panelGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    panelGeo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    panelGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    panelGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    panelGeo.setAttribute(
      'finish',
      new THREE.Float32BufferAttribute(
        new Float32Array((pos.length / 3) * 2).map((_, i) => (i % 2 ? 0 : 0.4)),
        2,
      ),
    );
    panelGeo.setIndex(idx);

    // Traditional carved warm stone / cream-gold door frame posts on each half
    const frameX = splitX - 0.012 * side;
    const frameParts = [
      paintGeo(
        new THREE.CylinderGeometry(0.22, 0.22, Math.abs(side * WALL_HALF_W - frameX), 12),
        0xfff3dc,
        0.42,
        0,
        [(frameX + side * WALL_HALF_W) / 2, WALL_H + 0.02, 0],
        [0, 0, Math.PI / 2],
      ),
      paintGeo(new THREE.SphereGeometry(0.24, 12, 8), 0xffd24c, 0.26, 0.2, [side * WALL_HALF_W, WALL_H + 0.02, 0]),
      paintGeo(new THREE.CylinderGeometry(0.22, 0.24, WALL_H, 12), 0xfff3dc, 0.45, 0, [side * WALL_HALF_W, WALL_H / 2, 0]),
      paintGeo(new RoundedBoxGeometry(0.55, 0.22, 0.55, 2, 0.06), 0x8f969e, 0.78, 0, [side * WALL_HALF_W, 0.11, 0]),
    ].map((g) => {
      const cnt = g.attributes.position.count;
      const uvs = new Float32Array(cnt * 2);
      for (let i = 0; i < cnt; i++) {
        uvs[i * 2] = 0.5;
        uvs[i * 2 + 1] = 0.018;
      }
      g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      return g;
    });

    const panelNonIdx = panelGeo.toNonIndexed();
    panelGeo.dispose();
    return mergePainted([panelNonIdx, ...frameParts]);
  }) as [THREE.BufferGeometry, THREE.BufferGeometry];

  // Glowing cutout rim tube
  const rimParts: THREE.BufferGeometry[] = [];
  for (const loop of marchingSquares(
    (x, y) => Math.max(poseSdf(x, y), 0.02 - y),
    -WALL_HALF_W - 0.15,
    -0.15,
    WALL_HALF_W + 0.15,
    WALL_H + 0.15,
    0.105,
  )) {
    if (Math.abs(signedArea(loop)) < 0.18) continue;
    const isFloor = (p: Vec2Tuple) => p[1] < 0.04;
    const startIdx = Math.max(
      0,
      loop.findIndex((p, i) => isFloor(p) && !isFloor(loop[(i + 1) % loop.length])),
    );
    const ordered = [...loop.slice(startIdx), ...loop.slice(0, startIdx)];
    let seg: Array<[number, number, number]> = [];
    const flush = () => {
      if (seg.length > 3) rimParts.push(buildRimTube(seg, 0.068, 8));
      seg = [];
    };
    for (let i = 0; i < ordered.length; i++) {
      const cur = ordered[i];
      const nxt = ordered[(i + 1) % ordered.length];
      if (isFloor(cur) && isFloor(nxt)) {
        flush();
        continue;
      }
      seg.push([cur[0], cur[1], 0.19]);
    }
    if (!isFloor(ordered[0]) && seg.length) seg.push([ordered[0][0], ordered[0][1], 0.19]);
    flush();
  }

  const rim = rimParts.length > 0 ? mergePainted(rimParts) : paintGeo(new THREE.BoxGeometry(0.01, 0.01, 0.01), 0xffffff);
  const doll = buildGuideDoll(pose);

  const built = { doors, rim, doll };
  cutoutCache.set(key, built);
  return built;
}

// ---------- Chinese Great Wall Traditional Wall Skins (Canvas 2D) ----------

function drawStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, pts = 5, inner = 0.48) {
  ctx.beginPath();
  for (let i = 0; i < pts * 2; i++) {
    const a = (i * Math.PI) / pts - Math.PI / 2;
    const rad = i % 2 ? r * inner : r;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
}

function drawCloudMotif(ctx: CanvasRenderingContext2D, x: number, y: number, s: number) {
  ctx.beginPath();
  ctx.arc(x - s * 0.5, y, s * 0.36, 0, Math.PI * 2);
  ctx.arc(x, y - s * 0.22, s * 0.48, 0, Math.PI * 2);
  ctx.arc(x + s * 0.52, y, s * 0.35, 0, Math.PI * 2);
  ctx.fill();
}

function makeSkinTexture(skin: WallSkin | 'secret'): THREE.CanvasTexture {
  const w = 512;
  const h = 384;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // White bottom strip (UV y < 0.045) for the cream frame posts
  ctx.fillStyle = '#fff5e0';
  ctx.fillRect(0, 0, w, h);

  const bodyH = Math.round(h * 0.955);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, bodyH);
  ctx.clip();

  const radGrad = (c0: string, c1: string, c2: string) => {
    const g = ctx.createRadialGradient(w / 2, bodyH * 0.45, 24, w / 2, bodyH * 0.5, w * 0.65);
    g.addColorStop(0, c0);
    g.addColorStop(0.55, c1);
    g.addColorStop(1, c2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, bodyH);
  };

  if (skin === 'redGold') {
    radGrad('#e63946', '#c1121f', '#780000');
    ctx.fillStyle = 'rgba(255, 214, 102, 0.24)';
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 5; c++) {
        drawCloudMotif(ctx, (c + (r % 2) * 0.5) * 115, 52 + r * 86, 36);
      }
    }
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 10;
    ctx.strokeRect(18, 18, w - 36, bodyH - 36);
  } else if (skin === 'bluePorcelain') {
    radGrad('#f8fbff', '#e0ecff', '#bed4fa');
    ctx.strokeStyle = '#1d4ed8';
    ctx.fillStyle = 'rgba(29, 78, 216, 0.28)';
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 7; c++) {
        const cx = (c + (r % 2) * 0.5) * 80;
        const cy = 36 + r * 74;
        ctx.beginPath();
        ctx.arc(cx, cy, 24, 0, Math.PI * 2);
        ctx.stroke();
        drawStar(ctx, cx, cy, 12, 4, 0.35);
        ctx.fill();
      }
    }
    ctx.lineWidth = 14;
    ctx.strokeStyle = '#1e40af';
    ctx.strokeRect(14, 14, w - 28, bodyH - 28);
  } else if (skin === 'jadeBamboo') {
    radGrad('#34d399', '#059669', '#065f46');
    ctx.fillStyle = 'rgba(255, 250, 220, 0.18)';
    for (let x = 40; x < w; x += 72) {
      ctx.fillRect(x, 0, 14, bodyH);
      for (let y = 30; y < bodyH; y += 64) {
        ctx.fillRect(x - 3, y, 20, 4);
      }
    }
    ctx.strokeStyle = '#fef08a';
    ctx.lineWidth = 10;
    ctx.strokeRect(16, 16, w - 32, bodyH - 32);
  } else if (skin === 'sunsetSilk') {
    radGrad('#ff9f43', '#ee5253', '#b33939');
    ctx.save();
    ctx.translate(w / 2, bodyH * 0.5);
    ctx.fillStyle = 'rgba(255, 238, 173, 0.34)';
    for (let i = 0; i < 12; i++) {
      ctx.rotate((Math.PI * 2) / 12);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(w * 0.7, -28);
      ctx.lineTo(w * 0.7, 28);
      ctx.fill();
    }
    ctx.restore();
    ctx.strokeStyle = '#fff3b0';
    ctx.lineWidth = 12;
    ctx.strokeRect(16, 16, w - 32, bodyH - 32);
  } else if (skin === 'imperialGate') {
    radGrad('#b91c1c', '#991b1b', '#691212');
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 7; c++) {
        const bx = 44 + c * 70;
        const by = 40 + r * 68;
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(bx, by, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(bx - 4, by - 4, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 12;
    ctx.strokeRect(14, 14, w - 28, bodyH - 28);
  } else if (skin === 'greatWallBrick') {
    radGrad('#94a3b8', '#64748b', '#475569');
    const rowH = bodyH / 7;
    for (let r = 0; r < 7; r++) {
      for (let c = -1; c < 7; c++) {
        const bw = w / 6;
        const x = (c + (r % 2) * 0.5) * bw;
        ctx.fillStyle = (r + c) % 2 === 0 ? '#7c8a9e' : '#6c7a8e';
        ctx.beginPath();
        ctx.roundRect(x + 3, r * rowH + 3, bw - 6, rowH - 6, 6);
        ctx.fill();
      }
    }
    ctx.strokeStyle = '#fcd34d';
    ctx.lineWidth = 10;
    ctx.strokeRect(14, 14, w - 28, bodyH - 28);
  } else if (skin === 'festivalBand') {
    radGrad('#7c3aed', '#5b21b6', '#3b0764');
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(w * 0.34, 0, w * 0.32, bodyH);
    ctx.fillStyle = '#fbbf24';
    for (let i = 0; i < 5; i++) {
      const y = 44 + i * 68;
      ctx.fillRect(w * 0.16, y - 6, w * 0.68, 12);
      ctx.beginPath();
      ctx.arc(w * 0.16, y, 14, 0, Math.PI * 2);
      ctx.arc(w * 0.84, y, 14, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (skin === 'goldDragon') {
    radGrad('#fde047', '#f59e0b', '#b45309');
    ctx.save();
    ctx.translate(w / 2, bodyH * 0.48);
    ctx.fillStyle = 'rgba(255, 250, 200, 0.45)';
    for (let i = 0; i < 16; i++) {
      ctx.rotate((Math.PI * 2) / 16);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(w * 0.8, -22);
      ctx.lineTo(w * 0.8, 22);
      ctx.fill();
    }
    ctx.restore();
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 18;
    ctx.strokeRect(12, 12, w - 24, bodyH - 24);
  } else {
    // Secret Mystery Box Wrap
    radGrad('#9333ea', '#6b21a8', '#3b0764');
    ctx.fillStyle = 'rgba(253, 224, 71, 0.3)';
    ctx.font = 'bold 42px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 14; i++) {
      ctx.fillText('?', ((i * 97) % (w - 40)) + 20, ((i * 73) % (bodyH - 40)) + 20);
    }
    ctx.font = '900 200px system-ui';
    ctx.lineWidth = 18;
    ctx.strokeStyle = '#2e1065';
    ctx.strokeText('?', w / 2, bodyH * 0.54);
    ctx.fillStyle = '#fde047';
    ctx.fillText('?', w / 2, bodyH * 0.54);
  }

  ctx.restore();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Builds a bilingual pose nameplate texture (one canvas texture per pose id, cached). */
const plateTexCache = new Map<string, THREE.CanvasTexture>();
function getNameplateTexture(pose: PoseDef): THREE.CanvasTexture {
  const cached = plateTexCache.get(pose.id);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 84;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 84);
  ctx.fillStyle = '#fffdf7';
  ctx.beginPath();
  ctx.roundRect(6, 6, 500, 72, 34);
  ctx.fill();
  ctx.strokeStyle = pose.skin === 'goldDragon' ? '#dc2626' : '#f59e0b';
  ctx.lineWidth = 7;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#1e293b';
  ctx.font = '900 32px system-ui, "Microsoft YaHei", sans-serif';
  ctx.fillText(`${pose.name} · ${pose.enName}`, 256, 44, 460);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  plateTexCache.set(pose.id, tex);
  return tex;
}

function createArrowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.beginPath();
  const pts = [
    [0.5, 0.08],
    [0.92, 0.52],
    [0.67, 0.52],
    [0.67, 0.92],
    [0.33, 0.92],
    [0.33, 0.52],
    [0.08, 0.52],
  ];
  pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x * 128, y * 128) : ctx.lineTo(x * 128, y * 128)));
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 14;
  ctx.stroke();
  ctx.fillStyle = '#fbbf24';
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 3D roof toppers per Chinese wall skin (Lanterns, Golden Star, Auspicious Clouds, Satin Bow!). */
function buildRoofTopper(skin: WallSkin | 'secret'): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  if (skin === 'goldDragon') {
    parts.push(
      paintGeo(new THREE.OctahedronGeometry(0.68, 0).scale(1, 1, 0.38), 0xffd23f, 0.22, 0.45, [0, 0.72, 0]),
      paintGeo(new THREE.CylinderGeometry(0.11, 0.11, 3.1, 10), 0xdc2626, 0.42, 0, [0, 0.1, 0], [0, 0, Math.PI / 2]),
      paintGeo(new THREE.SphereGeometry(0.24, 10, 8), 0xffd23f, 0.25, 0.4, [-1.5, 0.12, 0]),
      paintGeo(new THREE.SphereGeometry(0.24, 10, 8), 0xffd23f, 0.25, 0.4, [1.5, 0.12, 0]),
    );
  } else if (skin === 'secret') {
    // Festive golden gift bow
    parts.push(
      paintGeo(new THREE.SphereGeometry(0.26, 10, 8), 0xffd23f, 0.25, 0.2, [0, 0.22, 0]),
      paintGeo(new THREE.TorusGeometry(0.36, 0.12, 8, 16), 0xffd23f, 0.25, 0.2, [-0.36, 0.38, 0], [0, 0, 0.35]),
      paintGeo(new THREE.TorusGeometry(0.36, 0.12, 8, 16), 0xffd23f, 0.25, 0.2, [0.36, 0.38, 0], [0, 0, -0.35]),
    );
  } else if (skin === 'bluePorcelain') {
    // Auspicious white clouds
    for (const [x, y, r] of [[-0.95, 0.14, 0.25], [-0.48, 0.26, 0.35], [0, 0.38, 0.45], [0.5, 0.25, 0.35], [0.95, 0.14, 0.24]]) {
      parts.push(applyVerticalAO(paintGeo(new THREE.SphereGeometry(r, 10, 8), 0xffffff, 0.85, 0, [x, y, 0]), 0.8, 1.04));
    }
  } else {
    // Festive Red-Gold Lanterns + Golden Crest
    parts.push(
      paintGeo(new THREE.CylinderGeometry(0.1, 0.1, 2.8, 10), 0xfbbf24, 0.35, 0.25, [0, 0.08, 0], [0, 0, Math.PI / 2]),
    );
    for (const lx of [-1.1, -0.55, 0, 0.55, 1.1]) {
      const isCenter = lx === 0;
      parts.push(
        paintGeo(
          new THREE.SphereGeometry(isCenter ? 0.34 : 0.24, 10, 8).scale(1, 0.85, 1),
          isCenter ? 0xffd23f : 0xef4444,
          0.35,
          0.1,
          [lx, isCenter ? 0.38 : 0.28, 0],
        ),
      );
    }
  }
  return mergePainted(parts);
}

export class WallKit {
  readonly papers: Record<WallSkin | 'secret', THREE.CanvasTexture>;
  readonly toppers: Record<WallSkin | 'secret', THREE.BufferGeometry>;
  readonly arrowMat: THREE.MeshBasicMaterial;
  readonly arrowSingleGeo: THREE.BufferGeometry;
  readonly arrowPairGeo: THREE.BufferGeometry;
  readonly wrapGeo: THREE.BufferGeometry;
  readonly wrapMat: THREE.MeshStandardMaterial;
  readonly solidMat: THREE.MeshStandardMaterial;

  constructor() {
    const skins: Array<WallSkin | 'secret'> = [
      'redGold',
      'bluePorcelain',
      'jadeBamboo',
      'sunsetSilk',
      'imperialGate',
      'greatWallBrick',
      'festivalBand',
      'goldDragon',
      'secret',
    ];
    this.papers = Object.fromEntries(skins.map((s) => [s, makeSkinTexture(s)])) as Record<
      WallSkin | 'secret',
      THREE.CanvasTexture
    >;
    this.toppers = Object.fromEntries(skins.map((s) => [s, buildRoofTopper(s)])) as Record<
      WallSkin | 'secret',
      THREE.BufferGeometry
    >;
    this.arrowMat = createCurvedBasicMaterial({
      map: createArrowTexture(),
      transparent: true,
      depthWrite: false,
    });
    this.arrowSingleGeo = new THREE.PlaneGeometry(0.78, 0.78);
    // Two side-by-side arrow quads with clean UVs for jump/duck hints
    const pairPos = new Float32Array(2 * 6 * 3);
    const pairUv = new Float32Array(2 * 6 * 2);
    const writeQuad = (slot: number, ox: number) => {
      const h = 0.39;
      const pts = [
        [ox - h, -h, 0, 0, 0],
        [ox + h, -h, 0, 1, 0],
        [ox + h, h, 0, 1, 1],
        [ox - h, -h, 0, 0, 0],
        [ox + h, h, 0, 1, 1],
        [ox - h, h, 0, 0, 1],
      ];
      pts.forEach(([x, y, z, u, v], i) => {
        const vi = slot * 6 + i;
        pairPos[vi * 3] = x;
        pairPos[vi * 3 + 1] = y;
        pairPos[vi * 3 + 2] = z;
        pairUv[vi * 2] = u;
        pairUv[vi * 2 + 1] = v;
      });
    };
    writeQuad(0, -1.45);
    writeQuad(1, 1.45);
    this.arrowPairGeo = new THREE.BufferGeometry();
    this.arrowPairGeo.setAttribute('position', new THREE.BufferAttribute(pairPos, 3));
    this.arrowPairGeo.setAttribute('uv', new THREE.BufferAttribute(pairUv, 2));

    this.wrapGeo = new THREE.PlaneGeometry(4.2, 3.0).translate(0, 1.49, 0);
    this.wrapMat = createStylizedMaterial(0xffffff, {
      map: this.papers.secret,
      roughness: 0.42,
      rim: 0.25,
    });
    this.solidMat = createStylizedMaterial(0xffffff, {
      vertexColors: true,
      useVertexFinish: true,
      rim: 0.25,
      glowAmount: 0.22,
    });
  }

  warmAllPoses(): void {
    for (const p of [...ALL_POSES, FINALE_POSE]) {
      getPoseCutoutGeometries(p);
      getNameplateTexture(p);
    }
  }
}

const COL_IDLE = new THREE.Color(0xdbf0ff);
const COL_MATCH = new THREE.Color(0x22c55e);
const COL_GOLD = new THREE.Color(0xfbbf24);

/** Reusable 3D Double-Door Cutout Wall Board with neon rim, guide doll, mirror reflection & animations. */
export class WallBoard {
  readonly group = new THREE.Group();
  private kit: WallKit;
  private body = new THREE.Group();
  private mirrorGroup = new THREE.Group();
  private doors: [THREE.Mesh, THREE.Mesh];
  private mirrorDoors: [THREE.Mesh, THREE.Mesh];
  private paperMat: THREE.MeshStandardMaterial;
  private rimMesh: THREE.Mesh;
  private rimMat: THREE.MeshStandardMaterial;
  private dollMesh: THREE.Mesh;
  private dollMat: THREE.MeshBasicMaterial;
  private topperMesh: THREE.Mesh;
  private plateMesh: THREE.Mesh;
  private plateMat: THREE.MeshBasicMaterial;
  private arrowMesh: THREE.Mesh;
  private wrapMesh: THREE.Mesh;
  private bowMesh: THREE.Mesh;

  private glow = new THREE.Color();
  private lit = 0;
  private opened = 0;
  private fallen = 0;
  private arrowHome: [number, number] = [0, 1.3];
  private arrowEnabled = false;
  private mirrorEnabled = true;
  secret = false;

  constructor(kit: WallKit, initialPose: PoseDef) {
    this.kit = kit;
    const cut = getPoseCutoutGeometries(initialPose);

    this.paperMat = createStylizedMaterial(0xffffff, {
      map: kit.papers.redGold,
      vertexColors: true,
      useVertexFinish: true,
      rim: 0.22,
    });
    this.doors = [new THREE.Mesh(cut.doors[0], this.paperMat), new THREE.Mesh(cut.doors[1], this.paperMat)];
    this.doors.forEach((d) => {
      d.castShadow = true;
      d.receiveShadow = true;
    });

    // Inverted reflection under the glossy Great Wall stone runway
    this.mirrorGroup.scale.y = -1;
    this.mirrorDoors = [new THREE.Mesh(cut.doors[0], this.paperMat), new THREE.Mesh(cut.doors[1], this.paperMat)];
    this.mirrorGroup.add(...this.mirrorDoors);

    this.rimMat = createStylizedMaterial(0xffffff, {
      vertexColors: true,
      useVertexFinish: true,
      rim: 0.4,
      emissive: 0xffffff,
      emissiveIntensity: 0.35,
    });
    this.rimMesh = new THREE.Mesh(cut.rim, this.rimMat);

    this.dollMat = createCurvedBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      fog: false,
    });
    this.dollMesh = new THREE.Mesh(cut.doll, this.dollMat);
    this.dollMesh.position.z = -0.12;
    this.dollMesh.renderOrder = 1;

    this.topperMesh = new THREE.Mesh(kit.toppers.redGold, kit.solidMat);
    this.topperMesh.position.y = WALL_H + 0.1;

    this.plateMat = createCurvedBasicMaterial({
      map: getNameplateTexture(initialPose),
      transparent: true,
      depthWrite: false,
    });
    this.plateMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 0.48), this.plateMat);
    this.plateMesh.position.set(0, 2.62, WALL_THICK + 0.16);
    this.plateMesh.renderOrder = 2;

    this.arrowMesh = new THREE.Mesh(kit.arrowSingleGeo, kit.arrowMat);
    this.arrowMesh.visible = false;
    this.arrowMesh.renderOrder = 2;

    this.wrapMesh = new THREE.Mesh(kit.wrapGeo, kit.wrapMat);
    this.wrapMesh.position.z = WALL_THICK + 0.11;
    this.wrapMesh.visible = false;

    this.bowMesh = new THREE.Mesh(kit.toppers.secret, kit.solidMat);
    this.bowMesh.position.y = WALL_H + 0.1;
    this.bowMesh.visible = false;

    this.body.add(...this.doors, this.mirrorGroup, this.rimMesh, this.dollMesh);
    this.group.add(this.body, this.topperMesh, this.plateMesh, this.arrowMesh, this.wrapMesh, this.bowMesh);
    this.group.visible = false;
  }

  configure(pose: PoseDef, isSecret: boolean): void {
    const cut = getPoseCutoutGeometries(pose);
    this.doors[0].geometry = cut.doors[0];
    this.doors[1].geometry = cut.doors[1];
    this.mirrorDoors[0].geometry = cut.doors[0];
    this.mirrorDoors[1].geometry = cut.doors[1];
    this.rimMesh.geometry = cut.rim;
    this.dollMesh.geometry = cut.doll;
    this.rimMesh.visible = true;
    this.dollMesh.visible = true;

    this.body.scale.x = pose.flip ? -1 : 1;
    this.paperMat.map = this.kit.papers[pose.skin];
    this.paperMat.color.setScalar(pose.skin === 'goldDragon' ? 1.2 : 1);

    this.topperMesh.geometry = this.kit.toppers[pose.skin];
    this.plateMat.map = getNameplateTexture(pose);

    const dir: null | 'up' | 'down' | 'left' | 'right' = pose.jump
      ? 'up'
      : (pose.duck ?? 0) >= 0.85
        ? 'down'
        : pose.lean
          ? pose.lean > 0
            ? 'right'
            : 'left'
          : null;

    this.arrowEnabled = dir !== null;
    this.arrowMesh.visible = dir !== null && !isSecret;
    if (dir) {
      const vertical = dir === 'up' || dir === 'down';
      this.arrowMesh.geometry = vertical ? this.kit.arrowPairGeo : this.kit.arrowSingleGeo;
      this.arrowMesh.rotation.z =
        dir === 'up' ? 0 : dir === 'left' ? Math.PI / 2 : dir === 'down' ? Math.PI : -Math.PI / 2;
      const midX = (pose.lean ?? 0) * 1.1 * 2 * POSE_SCALE;
      this.arrowHome = vertical ? [midX, 1.32] : [-Math.sign(midX || 1) * 1.25, 1.32];
    }

    this.secret = isSecret;
    this.wrapMesh.visible = isSecret;
    this.bowMesh.visible = isSecret;
    this.plateMesh.visible = !isSecret;
    this.topperMesh.visible = !isSecret;

    this.lit = 0;
    this.opened = 0;
    this.fallen = 0;
    this.group.rotation.set(0, 0, 0);
    this.group.position.y = 0;
    this.applyDoorTransform();
    this.group.visible = true;
  }

  revealSecret(): void {
    this.secret = false;
    this.wrapMesh.visible = false;
    this.bowMesh.visible = false;
    this.plateMesh.visible = true;
    this.topperMesh.visible = true;
    this.arrowMesh.visible = this.arrowEnabled;
  }

  updateVisuals(dt: number, time: number, matched: number, heldGold: number): void {
    this.lit += (matched - this.lit) * Math.min(1, 14 * dt);
    this.glow.copy(COL_IDLE).lerp(COL_MATCH, this.lit).lerp(COL_GOLD, this.lit * heldGold);
    this.rimMat.emissive.copy(this.glow);
    this.rimMat.emissiveIntensity = 0.32 + 0.8 * this.lit + 0.1 * Math.sin(5 * time);
    this.dollMat.opacity = 0.92 - 0.82 * this.lit;
    if (this.mirrorEnabled) {
      this.mirrorGroup.position.y = (-2 * this.group.position.y) / Math.max(0.1, this.group.scale.y);
    }
    this.topperMesh.rotation.z = 0.06 * Math.sin(20 * time) * this.lit * (1 - this.opened);

    if (this.arrowMesh.visible) {
      const bounce = 0.09 * Math.sin(7 * time);
      const rz = this.arrowMesh.rotation.z;
      this.arrowMesh.position.set(
        this.arrowHome[0] - Math.sin(rz) * bounce,
        this.arrowHome[1] + Math.cos(rz) * bounce,
        WALL_THICK + 0.15,
      );
    }
  }

  animatePassOpen(dt: number): void {
    if (this.opened === 0) {
      this.rimMesh.visible = false;
      this.dollMesh.visible = false;
      this.plateMesh.visible = false;
      this.arrowMesh.visible = false;
    }
    this.opened = Math.min(1, this.opened + 2.9 * dt);
    this.applyDoorTransform();
  }

  animateFailFall(dt: number): void {
    if (this.fallen === 0) {
      this.rimMesh.visible = false;
      this.dollMesh.visible = false;
    }
    this.fallen = Math.min(1, this.fallen + 3.6 * dt);
    this.applyDoorTransform();
  }

  private applyDoorTransform(): void {
    const ease = 1 - (1 - this.opened) ** 2;
    for (const pair of [this.doors, this.mirrorDoors]) {
      pair.forEach((door, i) => {
        const s = i ? 1 : -1;
        door.rotation.set(0, s * ease * 1.68, -s * ease * 0.28);
        door.position.set(
          WALL_HALF_W * s * (1 - Math.cos(door.rotation.y)) + s * ease * 1.45,
          0.32 * ease,
          -(WALL_HALF_W * Math.abs(Math.sin(door.rotation.y)) * 0.2),
        );
        door.visible = pair !== this.mirrorDoors || this.fallen === 0;
      });
    }
    this.topperMesh.position.y = WALL_H + 0.1 + 2.5 * ease;
    this.topperMesh.rotation.set(2 * ease, 5 * ease, 0);
    this.topperMesh.scale.setScalar(Math.max(0.05, 1 - 0.55 * ease));

    this.group.rotation.x = -this.fallen * this.fallen * 1.54;
    if (this.fallen > 0) this.group.position.y = -0.22 * this.fallen;
  }

  setMirrorVisible(visible: boolean): void {
    this.mirrorEnabled = visible;
    this.mirrorGroup.visible = visible;
  }

  hide(): void {
    this.group.visible = false;
  }
}
