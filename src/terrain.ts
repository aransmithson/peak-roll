import * as THREE from 'three';
import { Noise2D, SeededRandom } from './noise';
import { RockInstanceData, TreeInstanceData } from './types';

// Colossal 360-degree mountain scale (~760m across, 240m vertical drop!)
export const TERRAIN_SIZE = 760;
export const SEGMENTS = 220;

export const START_RADIUS = 5.2;
export const FINISH_RADIUS = 310;

export interface MountainData {
  seed: number;
  group: THREE.Group;
  terrainGeometry: THREE.BufferGeometry;
  trees: TreeInstanceData[];
  rocks: RockInstanceData[];
  sampleHeight: (x: number, z: number) => number;
  sampleNormal: (x: number, z: number) => THREE.Vector3;
  sampleTrailMask: (x: number, z: number) => number;
  startPositions: THREE.Vector3[];
  dispose: () => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Generates a colossal 360-degree alpine mountain using Domain-Warped Worley
 * Tectonic Facets + Simulated Radial Hydraulic Erosion Canyons.
 */
export function generateMountain(seed: number): MountainData {
  const noiseWarp = new Noise2D(seed + 101);
  const noiseTectonic = new Noise2D(seed + 1337);
  const noiseDetail = new Noise2D(seed + 7919);
  const rng = new SeededRandom(seed + 4242);

  // Generate 10 asymmetrically distributed meandering erosion trails around 360°
  const trailCount = 10;
  const trailAngles: number[] = [];
  const trailBend1: number[] = [];
  const trailBend2: number[] = [];
  const trailWidth: number[] = [];
  const baseRotation = rng.range(0, Math.PI * 2);

  for (let i = 0; i < trailCount; i++) {
    // Non-uniform spacing so some mountain faces have clustered chutes and others are wild crags
    const uneven = baseRotation + (i / trailCount) * Math.PI * 2 + Math.sin(i * 1.7) * 0.22;
    trailAngles.push(uneven + rng.range(-0.18, 0.18));
    trailBend1.push(rng.range(-0.34, 0.34));
    trailBend2.push(rng.range(-0.22, 0.22));
    trailWidth.push(rng.range(0.14, 0.26));
  }

  // Asymmetric shoulder buttresses / off-center sub-peaks to break radial symmetry completely
  const buttresses = [0, 1, 2, 3].map((idx) => {
    const a = baseRotation + idx * 1.55 + rng.range(-0.45, 0.45);
    const dist = rng.range(72, 175);
    return {
      x: Math.sin(a) * dist,
      z: Math.cos(a) * dist,
      radius: rng.range(52, 95),
      height: rng.range(28, 56),
    };
  });

  // Directional slope asymmetry parameters (one side sheerer, opposite side long alpine spur)
  const steepFaceAngle = rng.range(0, Math.PI * 2);
  const spurAngle = steepFaceAngle + rng.range(2.2, 3.8);

  // Terraced glacial rock strata heights
  const strata1 = rng.range(78, 108);
  const strata2 = rng.range(155, 195);
  const strata3 = rng.range(225, 255);

  const angleDiff = (a: number, b: number): number => {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  };

  /** Returns [0..1] for how deeply (x, z) sits inside a water-carved downward canyon trail */
  const sampleTrailMask = (x: number, z: number): number => {
    const r = Math.hypot(x, z);
    if (r < 10 || r > FINISH_RADIUS - 4) return 0;

    // Slight domain warp on polar angle so canyons meander organically
    const warp = noiseWarp.fbm(x * 0.008, z * 0.008, 2) * 0.14;
    const theta = Math.atan2(x, z) + warp;
    const rNorm = clamp((r - 12) / (FINISH_RADIUS - 18), 0, 1);

    let maxMask = 0;
    for (let i = 0; i < trailCount; i++) {
      const targetAngle =
        trailAngles[i] +
        Math.sin(rNorm * Math.PI * 1.5) * trailBend1[i] +
        Math.sin(rNorm * Math.PI * 3.0) * trailBend2[i];
      const dTheta = Math.abs(angleDiff(theta, targetAngle));
      // Physical width widens slightly as trails fan into lower alluvial valleys
      const halfAngle = trailWidth[i] / (0.65 + rNorm * 1.55);
      const m = 1 - smoothstep(halfAngle * 0.3, halfAngle, dTheta);
      if (m > maxMask) maxMask = m;
    }

    const fadeEnds =
      smoothstep(10, 26, r) * (1 - smoothstep(FINISH_RADIUS - 28, FINISH_RADIUS - 4, r));
    return maxMask * fadeEnds;
  };

  const sampleHeight = (x: number, z: number): number => {
    const r = Math.hypot(x, z);
    const theta = Math.atan2(x, z);
    const t = clamp((r - START_RADIUS) / (FINISH_RADIUS - START_RADIUS), 0, 1.35);

    // 1. Asymmetric colossal alpine massif profile (~242m summit down to 3m finish apron)
    let baseElevation: number;
    if (r <= FINISH_RADIUS) {
      const tClamped = clamp(t, 0, 1);
      // Vary slope exponent dramatically around 360° so one face is a sheer drop & another is a long sweeping spur
      const steepBias = Math.cos(angleDiff(theta, steepFaceAngle));
      const spurBias = Math.cos(angleDiff(theta, spurAngle));
      const lowFreqAsym = noiseWarp.fbm(x * 0.0032, z * 0.0032, 2);
      const localExponent = clamp(1.42 + steepBias * 0.55 - spurBias * 0.35 + lowFreqAsym * 0.35, 0.78, 2.35);

      const horn = Math.pow(1 - tClamped, localExponent);
      const shoulder = Math.sin(tClamped * Math.PI) * (12.0 + spurBias * 22.0);
      baseElevation = 3.0 + 239.0 * horn + shoulder;
    } else {
      // Wide flat NASCAR finish apron, then gentle outer valley berm
      const past = r - FINISH_RADIUS;
      baseElevation = 3.0 + smoothstep(22, 65, past) * 38.0;
    }

    const activeSlope =
      smoothstep(11, 30, r) * (1 - smoothstep(FINISH_RADIUS - 32, FINISH_RADIUS - 6, r));

    // Off-center rocky shoulder buttresses / sub-peaks for unmistakable asymmetry
    let buttressLift = 0;
    for (let i = 0; i < buttresses.length; i++) {
      const b = buttresses[i];
      const d = Math.hypot(x - b.x, z - b.z);
      if (d < b.radius * 1.4) {
        const falloff = Math.exp(-(d * d) / (b.radius * b.radius * 0.52));
        buttressLift += b.height * falloff;
      }
    }

    // 2. Domain-Warped Worley Tectonic Facets (angular crags, arêtes, glacial bowls!)
    const warpX = x + noiseWarp.fbm(x * 0.0065, z * 0.0065, 3) * 52.0;
    const warpZ = z + noiseWarp.fbm(x * 0.0065 + 73.1, z * 0.0065 - 41.7, 3) * 52.0;

    const wMacro = noiseTectonic.worley(warpX * 0.011, warpZ * 0.011);
    const wMid = noiseTectonic.worley(warpX * 0.024, warpZ * 0.024);

    // Sharp tectonic ridges along cell edges + faceted amphitheater bowls
    const tectonicArête = Math.pow(clamp(1.0 - wMacro.edge * 1.4, 0, 1), 1.8) * 30.0;
    const tectonicBowl = (wMacro.f1 - 0.55) * 24.0;
    const secondaryCrags = (1.0 - wMid.f1) * 10.5;

    // 3. Glacial Terraced Strata (asymmetric rock ledges / jumps)
    const addStrata = (sr: number, drop: number): number => {
      const nShift = noiseWarp.noise(x * 0.012, z * 0.012) * 32.0;
      const local = r - (sr + nShift);
      const step = 1 - smoothstep(-5.5, 5.5, local);
      const arc = smoothstep(-0.2, 0.8, Math.sin(theta * 2.0 + sr * 0.13) + Math.cos(theta * 3.0 - sr));
      return (step - 0.5) * drop * arc;
    };
    const strataCliffs =
      addStrata(strata1, 15.0) + addStrata(strata2, 17.0) + addStrata(strata3, 13.0);

    // 4. Radial Hydraulic Erosion Trails (deep smooth banked bobsled-like mountain chutes!)
    const trailMask = sampleTrailMask(x, z);
    const canyonCarve = -trailMask * 15.5;
    const roughnessDamp = 1 - trailMask * 0.72;

    // Fine surface texture
    const micro = noiseDetail.fbm(x * 0.045, z * 0.045, 3) * 2.8;

    let h =
      baseElevation +
      ((buttressLift +
        tectonicArête +
        tectonicBowl +
        secondaryCrags +
        strataCliffs * (1 - trailMask * 0.55)) *
        roughnessDamp +
        canyonCarve +
        micro) *
        activeSlope;

    // 5. Crisp Summit Staging Plateau at the peak (r < 15m)
    const summitFlat = 1 - smoothstep(7.5, 18.0, r);
    const summitTarget = 242.5 - r * 0.16;
    h = h * (1 - summitFlat) + summitTarget * summitFlat;

    // 6. Smooth circular NASCAR Finish Apron around r = FINISH_RADIUS
    const finishRing =
      smoothstep(FINISH_RADIUS - 26, FINISH_RADIUS - 6, r) *
      (1 - smoothstep(FINISH_RADIUS + 18, FINISH_RADIUS + 38, r));
    h = h * (1 - finishRing) + 3.0 * finishRing;

    return h;
  };

  const sampleNormal = (x: number, z: number): THREE.Vector3 => {
    const eps = 1.1;
    const hL = sampleHeight(x - eps, z);
    const hR = sampleHeight(x + eps, z);
    const hD = sampleHeight(x, z - eps);
    const hU = sampleHeight(x, z + eps);
    return new THREE.Vector3(hL - hR, 2 * eps, hD - hU).normalize();
  };

  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // --- Build Colossal 360° Terrain Mesh ---
  const geom = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, SEGMENTS, SEGMENTS);
  geom.rotateX(-Math.PI / 2);

  const posAttr = geom.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const y = sampleHeight(x, z);
    posAttr.setXYZ(i, x, y, z);
  }
  posAttr.needsUpdate = true;
  geom.computeVertexNormals();
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  disposables.push(geom);

  // --- High-Contrast Alpine Biome + Eroded Trail + Checkered Finish Ring Coloring ---
  const normAttr = geom.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);

  const cGlacier = new THREE.Color('#f1f8ff');
  const cSnowBlue = new THREE.Color('#c7dff7');
  const cTrailSnow = new THREE.Color('#e0f2fe');
  const cTrailClay = new THREE.Color('#b49b79');
  const cGraniteDark = new THREE.Color('#3d4654');
  const cGraniteLight = new THREE.Color('#6b7687');
  const cTundra = new THREE.Color('#7a7d66');
  const cAlpinePine = new THREE.Color('#427347');
  const cValleyGrass = new THREE.Color('#348c44');
  const cWhite = new THREE.Color('#f8fafc');
  const cBlack = new THREE.Color('#0f172a');
  const cYellow = new THREE.Color('#facc15');
  const tmpColor = new THREE.Color();
  const trailCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const r = Math.hypot(x, z);
    const ny = normAttr.getY(i);
    const nVal = noiseDetail.noise(x * 0.04, z * 0.04) * 0.5 + 0.5;

    if (y > 168) {
      tmpColor.lerpColors(cSnowBlue, cGlacier, clamp((y - 165) / 45 + nVal * 0.25, 0, 1));
    } else if (y > 112) {
      const snowMix = smoothstep(115, 168, y + (nVal - 0.5) * 18);
      tmpColor.lerpColors(cTundra, cGlacier, snowMix);
    } else if (y > 46) {
      const midMix = smoothstep(46, 112, y + (nVal - 0.5) * 14);
      tmpColor.lerpColors(cAlpinePine, cTundra, midMix * 0.72);
    } else {
      const lowMix = smoothstep(4, 48, y + (nVal - 0.5) * 10);
      tmpColor.lerpColors(cValleyGrass, cAlpinePine, lowMix);
    }

    // Highlight carved downward trails clearly so players can pick routes from the summit
    const tMask = sampleTrailMask(x, z);
    if (tMask > 0.06) {
      trailCol.lerpColors(cTrailClay, cTrailSnow, smoothstep(85, 155, y));
      tmpColor.lerp(trailCol, tMask * 0.65);
    }

    // Steep tectonic cliff faces turn into dark sculpted granite
    const cliffFactor = 1 - smoothstep(0.56, 0.79, ny);
    if (cliffFactor > 0.01) {
      const rockCol = tmpColor.clone().lerpColors(cGraniteDark, cGraniteLight, nVal);
      tmpColor.lerp(rockCol, cliffFactor * 0.94);
    }

    // NASCAR-style yellow warning apron + crisp checkered finish ring at FINISH_RADIUS
    const distFromFinish = Math.abs(r - FINISH_RADIUS);
    if (distFromFinish < 4.5) {
      const theta = Math.atan2(x, z);
      const ca = Math.floor(((theta + Math.PI) / (Math.PI * 2)) * 220);
      const cr = Math.floor((r - FINISH_RADIUS) / 2.25);
      const isWhite = ((ca + cr) & 1) === 0;
      tmpColor.copy(isWhite ? cWhite : cBlack);
    } else if (distFromFinish < 7.2) {
      tmpColor.copy(cYellow);
    }

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.04,
  });
  disposables.push(terrainMat);

  const terrainMesh = new THREE.Mesh(geom, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  group.add(terrainMesh);

  // --- Place Scenic Pine Groves (Well-spaced for wide open racing lanes!) ---
  const trees: TreeInstanceData[] = [];
  const targetTrees = 260;
  let attempts = 0;
  while (trees.length < targetTrees && attempts < 4500) {
    attempts++;
    const angle = rng.range(0, Math.PI * 2);
    const radius = Math.sqrt(rng.next()) * (FINISH_RADIUS - 24);
    if (radius < 40) continue;

    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;

    // Keep carved downward trails open for fast racing lines
    if (sampleTrailMask(x, z) > 0.24) continue;

    const y = sampleHeight(x, z);
    if (y < 6 || y > 165) continue;

    const n = sampleNormal(x, z);
    if (n.y < 0.74) continue;

    let tooClose = false;
    for (let i = 0; i < trees.length; i++) {
      const dx = trees[i].x - x;
      const dz = trees[i].z - z;
      if (dx * dx + dz * dz < 36) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const scale = rng.range(1.1, 2.05);
    trees.push({
      x,
      y: y - 0.45,
      z,
      scale,
      rotationY: rng.range(0, Math.PI * 2),
      trunkRadius: 0.48 * scale,
      trunkHeight: 3.1 * scale,
      snowy: y > 118,
    });
  }

  if (trees.length > 0) {
    const trunkGeom = new THREE.CylinderGeometry(0.3, 0.48, 3.0, 6);
    trunkGeom.translate(0, 1.5, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#5b3a24', roughness: 0.95 });

    const cone1Geom = new THREE.ConeGeometry(2.3, 4.0, 7);
    cone1Geom.translate(0, 4.0, 0);
    const cone2Geom = new THREE.ConeGeometry(1.75, 3.5, 7);
    cone2Geom.translate(0, 6.1, 0);
    const cone3Geom = new THREE.ConeGeometry(1.15, 3.0, 7);
    cone3Geom.translate(0, 8.0, 0);

    const foliageMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.85,
      flatShading: true,
    });

    disposables.push(trunkGeom, trunkMat, cone1Geom, cone2Geom, cone3Geom, foliageMat);

    const trunkIM = new THREE.InstancedMesh(trunkGeom, trunkMat, trees.length);
    const cone1IM = new THREE.InstancedMesh(cone1Geom, foliageMat, trees.length);
    const cone2IM = new THREE.InstancedMesh(cone2Geom, foliageMat, trees.length);
    const cone3IM = new THREE.InstancedMesh(cone3Geom, foliageMat, trees.length);

    for (const im of [trunkIM, cone1IM, cone2IM, cone3IM]) {
      im.castShadow = true;
      im.receiveShadow = true;
    }

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    trees.forEach((tr, idx) => {
      dummy.position.set(tr.x, tr.y, tr.z);
      dummy.rotation.set(0, tr.rotationY, 0);
      dummy.scale.setScalar(tr.scale);
      dummy.updateMatrix();

      trunkIM.setMatrixAt(idx, dummy.matrix);
      cone1IM.setMatrixAt(idx, dummy.matrix);
      cone2IM.setMatrixAt(idx, dummy.matrix);
      cone3IM.setMatrixAt(idx, dummy.matrix);

      const greenShade = rng.range(0.85, 1.15);
      col.setRGB(0.11 * greenShade, 0.34 * greenShade, 0.19 * greenShade);
      cone1IM.setColorAt(idx, col);

      if (tr.snowy) {
        col.setRGB(0.24, 0.44, 0.34);
        cone2IM.setColorAt(idx, col);
        col.setRGB(0.88, 0.94, 0.99);
        cone3IM.setColorAt(idx, col);
      } else {
        col.setRGB(0.14 * greenShade, 0.41 * greenShade, 0.22 * greenShade);
        cone2IM.setColorAt(idx, col);
        col.setRGB(0.18 * greenShade, 0.48 * greenShade, 0.25 * greenShade);
        cone3IM.setColorAt(idx, col);
      }
    });

    for (const im of [trunkIM, cone1IM, cone2IM, cone3IM]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      group.add(im);
    }
  }

  // --- Place Granite Boulders Along Ridges ---
  const rocks: RockInstanceData[] = [];
  const targetRocks = 145;
  let rockAttempts = 0;
  while (rocks.length < targetRocks && rockAttempts < 2800) {
    rockAttempts++;
    const angle = rng.range(0, Math.PI * 2);
    const radius = Math.sqrt(rng.next()) * (FINISH_RADIUS - 24);
    if (radius < 34) continue;

    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;
    if (sampleTrailMask(x, z) > 0.45) continue;

    const y = sampleHeight(x, z);
    if (y < 5) continue;

    const rockRadius = rng.range(1.6, 4.2);
    rocks.push({
      x,
      y: y + rockRadius * 0.25,
      z,
      radius: rockRadius,
      scaleX: rng.range(0.85, 1.4),
      scaleY: rng.range(0.65, 1.15),
      scaleZ: rng.range(0.85, 1.4),
      rotX: rng.range(0, Math.PI),
      rotY: rng.range(0, Math.PI),
      rotZ: rng.range(0, Math.PI),
    });
  }

  if (rocks.length > 0) {
    const rockGeom = new THREE.DodecahedronGeometry(1, 0);
    const rockMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.9,
      metalness: 0.05,
      flatShading: true,
    });
    disposables.push(rockGeom, rockMat);

    const rockIM = new THREE.InstancedMesh(rockGeom, rockMat, rocks.length);
    rockIM.castShadow = true;
    rockIM.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    rocks.forEach((r, idx) => {
      dummy.position.set(r.x, r.y, r.z);
      dummy.rotation.set(r.rotX, r.rotY, r.rotZ);
      dummy.scale.set(r.radius * r.scaleX, r.radius * r.scaleY, r.radius * r.scaleZ);
      dummy.updateMatrix();
      rockIM.setMatrixAt(idx, dummy.matrix);

      const shade = rng.range(0.32, 0.56);
      col.setRGB(shade, shade * 1.03, shade * 1.1);
      rockIM.setColorAt(idx, col);
    });

    rockIM.instanceMatrix.needsUpdate = true;
    if (rockIM.instanceColor) rockIM.instanceColor.needsUpdate = true;
    group.add(rockIM);
  }

  // --- Summit Starting Grid Pads (4 pads in a ring at the colossal peak) ---
  const startPositions: THREE.Vector3[] = [];
  const padGeom = new THREE.CylinderGeometry(1.65, 1.85, 0.4, 16);
  const padMat = new THREE.MeshStandardMaterial({
    color: '#111827',
    roughness: 0.4,
    metalness: 0.65,
  });
  disposables.push(padGeom, padMat);

  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const sx = Math.sin(a) * START_RADIUS;
    const sz = Math.cos(a) * START_RADIUS;
    const sy = sampleHeight(sx, sz);
    startPositions.push(new THREE.Vector3(sx, sy, sz));

    const pad = new THREE.Mesh(padGeom, padMat);
    pad.position.set(sx, sy + 0.05, sz);
    pad.receiveShadow = true;
    pad.castShadow = true;
    group.add(pad);
  }

  // --- 360° NASCAR Checkered Finish Ring & 18 Gantry Arches ---
  const finishY = 3.0;

  const ringGeom = new THREE.TorusGeometry(FINISH_RADIUS, 0.42, 8, 180);
  ringGeom.rotateX(Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#facc15',
    transparent: true,
    opacity: 0.92,
  });
  disposables.push(ringGeom, ringMat);
  const ringMesh = new THREE.Mesh(ringGeom, ringMat);
  ringMesh.position.set(0, finishY + 0.3, 0);
  group.add(ringMesh);

  const bannerCanvas = document.createElement('canvas');
  bannerCanvas.width = 512;
  bannerCanvas.height = 128;
  const ctx = bannerCanvas.getContext('2d')!;
  const cell = 32;
  for (let gx = 0; gx < bannerCanvas.width / cell; gx++) {
    for (let gy = 0; gy < bannerCanvas.height / cell; gy++) {
      ctx.fillStyle = (gx + gy) % 2 === 0 ? '#f8fafc' : '#0f172a';
      ctx.fillRect(gx * cell, gy * cell, cell, cell);
    }
  }
  ctx.fillStyle = '#facc15';
  ctx.fillRect(116, 18, 280, 92);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 6;
  ctx.strokeRect(120, 22, 272, 84);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'italic 900 52px Outfit, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('FINISH', 256, 65);

  const bannerTex = new THREE.CanvasTexture(bannerCanvas);
  bannerTex.colorSpace = THREE.SRGBColorSpace;
  const bannerGeom = new THREE.BoxGeometry(28, 4.6, 0.9);
  const bannerMat = new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.45 });
  const pillarGeom = new THREE.CylinderGeometry(0.8, 1.05, 16.5, 8);
  const pillarMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.4,
    metalness: 0.65,
  });
  disposables.push(bannerTex, bannerGeom, bannerMat, pillarGeom, pillarMat);

  const archCount = 18;
  for (let i = 0; i < archCount; i++) {
    const a = (i / archCount) * Math.PI * 2;
    const archGroup = new THREE.Group();
    archGroup.position.set(Math.sin(a) * FINISH_RADIUS, finishY, Math.cos(a) * FINISH_RADIUS);
    archGroup.rotation.y = a;

    const pL = new THREE.Mesh(pillarGeom, pillarMat);
    pL.position.set(-13.5, 7.8, 0);
    pL.castShadow = true;
    archGroup.add(pL);

    const pR = new THREE.Mesh(pillarGeom, pillarMat);
    pR.position.set(13.5, 7.8, 0);
    pR.castShadow = true;
    archGroup.add(pR);

    const banner = new THREE.Mesh(bannerGeom, bannerMat);
    banner.position.set(0, 14.0, 0);
    banner.castShadow = true;
    archGroup.add(banner);

    group.add(archGroup);
  }

  // --- Distant Colossal Mountain Horizon Ring ---
  const distantGroup = new THREE.Group();
  const peakGeom = new THREE.ConeGeometry(1, 1, 5);
  const peakMat = new THREE.MeshStandardMaterial({
    color: '#94a3b8',
    roughness: 0.95,
    flatShading: true,
  });
  const snowCapGeom = new THREE.ConeGeometry(0.45, 0.42, 5);
  snowCapGeom.translate(0, 0.29, 0);
  const snowCapMat = new THREE.MeshStandardMaterial({
    color: '#e2ecf8',
    roughness: 0.9,
    flatShading: true,
  });
  disposables.push(peakGeom, peakMat, snowCapGeom, snowCapMat);

  const numPeaks = 30;
  for (let i = 0; i < numPeaks; i++) {
    const angle = (i / numPeaks) * Math.PI * 2;
    const dist = rng.range(520, 680);
    const px = Math.cos(angle) * dist;
    const pz = Math.sin(angle) * dist;
    const h = rng.range(220, 380);
    const r = rng.range(130, 230);

    const pMesh = new THREE.Mesh(peakGeom, peakMat);
    pMesh.position.set(px, h * 0.45 - 40, pz);
    pMesh.scale.set(r, h, r);
    pMesh.rotation.y = rng.range(0, Math.PI);
    distantGroup.add(pMesh);

    const sMesh = new THREE.Mesh(snowCapGeom, snowCapMat);
    sMesh.position.copy(pMesh.position);
    sMesh.scale.copy(pMesh.scale);
    sMesh.rotation.copy(pMesh.rotation);
    distantGroup.add(sMesh);
  }
  group.add(distantGroup);

  return {
    seed,
    group,
    terrainGeometry: geom,
    trees,
    rocks,
    sampleHeight,
    sampleNormal,
    sampleTrailMask,
    startPositions,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
