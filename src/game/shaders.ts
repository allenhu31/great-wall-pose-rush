import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export const worldUniforms = {
  uTime: { value: 0 },
  uBend: { value: new THREE.Vector2(0, 0.00085) },
};

const COMMON_INJECT = `
uniform float uTime;
uniform vec2 uBend;
`;

const BEND_INJECT = `
#include <project_vertex>
mvPosition.xy -= uBend * mvPosition.z * mvPosition.z;
gl_Position = projectionMatrix * mvPosition;
`;

export function createStylizedMaterial(
  color: THREE.ColorRepresentation = 0xffffff,
  opts: THREE.MeshStandardMaterialParameters & {
    rim?: number;
    glow?: THREE.ColorRepresentation;
    glowAmount?: number;
    useVertexFinish?: boolean;
  } = {},
): THREE.MeshStandardMaterial {
  const {
    rim = 0.25,
    glow = 0xffe4b5,
    glowAmount = 0.2,
    useVertexFinish = false,
    roughness = 0.58,
    metalness = 0,
    ...rest
  } = opts;

  const mat = new THREE.MeshStandardMaterial({
    color,
    roughness: useVertexFinish ? 1 : roughness,
    metalness: useVertexFinish ? 1 : metalness,
    envMapIntensity: 0,
    ...rest,
  });

  const uniforms = {
    rim: { value: rim },
    glow: { value: new THREE.Color(glow).multiplyScalar(glowAmount) },
  };

  if (useVertexFinish) {
    mat.defines = { ...(mat.defines ?? {}), FINISH: '' };
  }

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uTime: worldUniforms.uTime,
      uBend: worldUniforms.uBend,
      uRim: uniforms.rim,
      uGlow: uniforms.glow,
    });

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>\n${COMMON_INJECT}
#ifdef FINISH
attribute vec2 finish;
varying vec2 vFinish;
#endif`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef FINISH
vFinish = finish;
#endif`,
      )
      .replace('#include <project_vertex>', BEND_INJECT);

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uRim;
uniform vec3 uGlow;
#ifdef FINISH
varying vec2 vFinish;
#endif`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
#ifdef FINISH
roughnessFactor *= vFinish.x;
#endif`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
#ifdef FINISH
metalnessFactor *= vFinish.y;
#endif`,
      )
      .replace(
        '#include <opaque_fragment>',
        `
        {
          float facing = saturate(dot(geometryNormal, geometryViewDir));
          float edge = pow(1.0 - facing, 3.0);
          vec3 upView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
          float sky = 0.14 + 0.86 * smoothstep(-0.35, 0.75, dot(geometryNormal, upView));
          outgoingLight += edge * uRim * sky * (diffuseColor.rgb * 0.85 + vec3(0.32, 0.36, 0.42));
          #if NUM_DIR_LIGHTS > 0
            float lit = dot(geometryNormal, directionalLights[0].direction);
            float band = smoothstep(-0.55, 0.05, lit) * (1.0 - smoothstep(0.05, 0.6, lit));
            outgoingLight += diffuseColor.rgb * uGlow * band;
          #endif
        }
        #include <opaque_fragment>
        `,
      );
  };
  mat.customProgramCacheKey = () => `gw-stylized-${useVertexFinish ? 'F' : ''}`;
  return mat;
}

export function createCurvedBasicMaterial(
  opts: THREE.MeshBasicMaterialParameters = {},
): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial(opts);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uTime: worldUniforms.uTime,
      uBend: worldUniforms.uBend,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${COMMON_INJECT}`)
      .replace('#include <project_vertex>', BEND_INJECT);
  };
  mat.customProgramCacheKey = () => 'gw-basic-curved';
  return mat;
}

export function paintGeo(
  raw: THREE.BufferGeometry,
  colorHex: number,
  roughness = 0.62,
  metalness = 0,
  translate?: [number, number, number],
  rotate?: [number, number, number],
): THREE.BufferGeometry {
  const geo = raw.index ? raw.toNonIndexed() : raw.clone();
  geo.deleteAttribute('uv');
  if (!geo.attributes.normal) geo.computeVertexNormals();
  if (rotate) {
    geo.rotateX(rotate[0]);
    geo.rotateY(rotate[1]);
    geo.rotateZ(rotate[2]);
  }
  if (translate) geo.translate(translate[0], translate[1], translate[2]);

  const count = geo.attributes.position.count;
  const col = new THREE.Color(colorHex);
  const colors = new Float32Array(count * 3);
  const finish = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
    finish[i * 2] = roughness;
    finish[i * 2 + 1] = metalness;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('finish', new THREE.BufferAttribute(finish, 2));
  return geo;
}

export function applyVerticalAO(
  geo: THREE.BufferGeometry,
  bottomFactor = 0.72,
  topFactor = 1.06,
): THREE.BufferGeometry {
  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const span = box.max.y - box.min.y || 1;
  const pos = geo.attributes.position;
  const col = geo.attributes.color;
  for (let i = 0; i < pos.count; i++) {
    const t = Math.max(0, Math.min(1, (pos.getY(i) - box.min.y) / span));
    const s = bottomFactor + (topFactor - bottomFactor) * t * (2 - t);
    col.setXYZ(i, col.getX(i) * s, col.getY(i) * s, col.getZ(i) * s);
  }
  col.needsUpdate = true;
  return geo;
}

export function mergePainted(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error('Failed to merge painted geometries');
  return merged;
}

/** Gradient sky dome + twinkling stars + festive searchlights (matching Pose Rush's mood progression!). */
export function createGreatWallSky(): {
  mesh: THREE.Mesh;
  uniforms: {
    uTop: { value: THREE.Color };
    uMid: { value: THREE.Color };
    uHaze: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uTime: { value: number };
    uStars: { value: number };
    uBeams: { value: number };
  };
} {
  const uniforms = {
    uTop: { value: new THREE.Color(0x1b75d0) },
    uMid: { value: new THREE.Color(0x6ec5ff) },
    uHaze: { value: new THREE.Color(0xfff1dc) },
    uSunColor: { value: new THREE.Color(0xffe7a3) },
    uSunDir: { value: new THREE.Vector3(-0.5, 0.44, -0.74).normalize() },
    uTime: { value: 0 },
    uStars: { value: 0 },
    uBeams: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop, uMid, uHaze, uSunColor, uSunDir;
      uniform float uTime, uStars, uBeams;
      varying vec3 vDir;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, -0.1, 1.0);
        vec3 col = mix(uHaze, uMid, smoothstep(-0.02, 0.28, h));
        col = mix(col, uTop, smoothstep(0.24, 0.85, h));

        float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
        col += uSunColor * (pow(sunDot, 20.0) * 0.45 + smoothstep(0.992, 0.997, sunDot) * 0.85);

        // Twinkling stars at dusk / Lantern Festival night
        float a = atan(d.x, -d.z);
        float elev = asin(clamp(d.y, -1.0, 1.0));
        if (uStars > 0.01) {
          vec2 g = vec2(a, elev) * 32.0;
          vec2 id = floor(g), f = fract(g) - 0.5;
          float r = hash(id);
          vec2 at = (vec2(hash(id + 3.0), hash(id + 7.0)) - 0.5) * 0.6;
          col += uStars * step(0.62, r)
            * smoothstep(0.1 * r + 0.02, 0.0, length(f - at))
            * (0.65 + 0.35 * sin(uTime * (1.2 + r * 3.0) + r * 40.0))
            * smoothstep(0.04, 0.18, elev);
        }

        // Swinging festival searchlights behind the mountains
        if (uBeams > 0.01) {
          for (int i = 0; i < 6; i++) {
            float n = float(i);
            float foot = (n - 2.5) * 0.4 + 0.05 * sin(n * 8.0);
            float swing = 0.48 * sin(uTime * (0.45 + 0.08 * n) + n * 1.9);
            float away = abs(a - foot - swing * elev) / (0.02 + 0.08 * max(elev, 0.0));
            float beam = smoothstep(1.0, 0.15, away) * smoothstep(-0.02, 0.06, elev) * exp(-max(elev, 0.0) * 2.0);
            vec3 tone = mod(n, 3.0) < 0.5 ? vec3(1.0, 0.35, 0.25) : mod(n, 3.0) < 1.5 ? vec3(1.0, 0.82, 0.35) : vec3(0.35, 0.92, 0.85);
            col += tone * beam * uBeams * 0.5;
          }
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(230, 24, 16), mat);
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}
