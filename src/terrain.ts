import * as THREE from 'three';
import { Noise2D, SeededRandom } from './noise';
import { RockInstanceData, TreeInstanceData } from './types';

export const TERRAIN_SIZE = 380;
export const SEGMENTS = 180;

export const START_RADIUS = 4.2;
export const FINISH_RADIUS = 148;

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
 * Generates a 360-degree radial alpine mountain peak with carved downward trails
 * radiating in all directions, cliffs, ridges, pine forests, boulders,
 * a summit launch plateau, and a full 360-degree circular finish line at the base.
 */
export function generateMountain(seed: number): MountainData {
  const noiseMain = new Noise2D(seed);
  const noiseDetail = new Noise2D(seed + 1337);
  const noiseCliff = new Noise2D(seed + 7919);
  const rng = new SeededRandom(seed + 4242);

  // Generate 9 radiating downward trails around 360 degrees for lots of open paths
  const trailCount = 9;
  const trailAngles: number[] = [];
  const trailCurveAmp: number[] = [];
  const trailCurveFreq: number[] = [];
  const trailWidth: number[] = [];
  const baseRotation = rng.range(0, Math.PI * 2);

  for (let i = 0; i < trailCount; i++) {
    const evenAngle = baseRotation + (i / trailCount) * Math.PI * 2;
    trailAngles.push(evenAngle + rng.range(-0.11, 0.11));
    trailCurveAmp.push(rng.range(0.14, 0.28) * (rng.next() > 0.5 ? 1 : -1));
    trailCurveFreq.push(rng.range(0.02, 0.036));
    trailWidth.push(rng.range(0.19, 0.26));
  }

  // Randomize 2 radial cliff rings (partial arcs around the mountain)
  const cliff1R = rng.range(46, 66);
  const cliff2R = rng.range(92, 114);
  const cliff1Angle = rng.range(0, Math.PI * 2);
  const cliff2Angle = cliff1Angle + Math.PI * rng.range(0.7, 1.3);

  const angleDiff = (a: number, b: number): number => {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  };

  /** Returns [0..1] indicating how strongly (x, z) lies inside a carved downward trail */
  const sampleTrailMask = (x: number, z: number): number => {
    const r = Math.hypot(x, z);
    if (r < 8 || r > FINISH_RADIUS - 2) return 0;

    const theta = Math.atan2(x, z); // 0 = +Z, PI/2 = +X
    const rNorm = clamp((r - 10) / (FINISH_RADIUS - 14), 0, 1);

    let maxMask = 0;
    for (let i = 0; i < trailCount; i++) {
      // Winding angular path as the trail descends from peak to base
      const targetAngle =
        trailAngles[i] +
        Math.sin((r - 10) * trailCurveFreq[i]) * trailCurveAmp[i] * smoothstep(0, 0.35, rNorm);
      const dTheta = Math.abs(angleDiff(theta, targetAngle));
      // Angular half-width narrows slightly in radians as r grows so physical trail width stays ~11-16m
      const halfAngle = trailWidth[i] / (0.55 + rNorm * 1.15);
      const m = 1 - smoothstep(halfAngle * 0.35, halfAngle, dTheta);
      if (m > maxMask) maxMask = m;
    }

    const fadeEnds = smoothstep(8, 20, r) * (1 - smoothstep(FINISH_RADIUS - 16, FINISH_RADIUS - 2, r));
    return maxMask * fadeEnds;
  };

  const sampleHeight = (x: number, z: number): number => {
    const r = Math.hypot(x, z);
    const theta = Math.atan2(x, z);
    const t = clamp((r - START_RADIUS) / (FINISH_RADIUS - START_RADIUS), 0, 1.35);

    // 1. Primary 360-degree conical alpine peak profile
    let baseSlope: number;
    if (r <= FINISH_RADIUS) {
      // Steep upper face, sweeping mid-mountain, smooth valley runout
      const curve = Math.pow(1 - clamp(t, 0, 1), 1.24);
      baseSlope = 2.0 + 108.0 * curve;
    } else {
      // Flat finish meadow ring, then gentle outer catch rim so balls don't fly off the map
      const past = r - FINISH_RADIUS;
      baseSlope = 2.0 + smoothstep(14, 42, past) * 26.0;
    }

    // 2. Active slope mask (0 on summit pad & finish meadow, 1 on the mountain flanks)
    const activeSlope =
      smoothstep(8, 22, r) * (1 - smoothstep(FINISH_RADIUS - 18, FINISH_RADIUS - 3, r));

    // 3. Macro ridges & rocky terrain between trails
    const macroRidge = noiseMain.ridged(x * 0.017, z * 0.017, 4) * 18.0 - 7.5;
    const detailNoise = noiseDetail.fbm(x * 0.045, z * 0.045, 4) * 4.8;
    const microNoise = noiseDetail.fbm(x * 0.11, z * 0.11, 2) * 0.9;

    // 4. Carved downward trails (smooth recessed chutes with banked edges!)
    const trailMask = sampleTrailMask(x, z);
    const trailCarve = -trailMask * 7.2;

    // 5. Dramatic cliff ledges (partial arcs around the mountain, softer inside trails)
    const addCliffArc = (cr: number, centerAngle: number, dropHeight: number): number => {
      const localR = r - (cr + noiseCliff.noise(x * 0.028, z * 0.028) * 14);
      const step = 1 - smoothstep(-3.4, 3.4, localR);
      const arcMask = 1 - smoothstep(0.6, 1.65, Math.abs(angleDiff(theta, centerAngle)));
      return (step - 0.5) * dropHeight * arcMask;
    };

    const cliffs =
      (addCliffArc(cliff1R, cliff1Angle, 12.0) + addCliffArc(cliff2R, cliff2Angle, 10.5)) *
      (1 - trailMask * 0.65);

    // Flatten rough bumps slightly inside carved trails so trails are fast & exciting
    const roughnessDamp = 1 - trailMask * 0.55;

    let h =
      baseSlope +
      (macroRidge * roughnessDamp +
        detailNoise * roughnessDamp +
        microNoise +
        cliffs +
        trailCarve) *
        activeSlope;

    // 6. Smooth circular summit staging plateau at the very peak (r < 11m)
    const summitFlat = 1 - smoothstep(5.5, 13.5, r);
    const summitTarget = 110.2 - r * 0.14;
    h = h * (1 - summitFlat) + summitTarget * summitFlat;

    // 7. Smooth circular finish meadow ring around r = FINISH_RADIUS
    const finishRing =
      smoothstep(FINISH_RADIUS - 16, FINISH_RADIUS - 4, r) *
      (1 - smoothstep(FINISH_RADIUS + 12, FINISH_RADIUS + 26, r));
    h = h * (1 - finishRing) + 2.0 * finishRing;

    return h;
  };

  const sampleNormal = (x: number, z: number): THREE.Vector3 => {
    const eps = 0.65;
    const hL = sampleHeight(x - eps, z);
    const hR = sampleHeight(x + eps, z);
    const hD = sampleHeight(x, z - eps);
    const hU = sampleHeight(x, z + eps);
    return new THREE.Vector3(hL - hR, 2 * eps, hD - hU).normalize();
  };

  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // --- Build 360° Terrain Mesh ---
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

  // --- Biome, Trail, Cliff & 360° Checkered Finish Ring Vertex Coloring ---
  const normAttr = geom.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);

  const cSnow = new THREE.Color('#eef6ff');
  const cSnowShadow = new THREE.Color('#cfe1f5');
  const cTrailSnow = new THREE.Color('#dbeafe');
  const cTrailDirt = new THREE.Color('#a89b84');
  const cCliffDark = new THREE.Color('#47505e');
  const cCliffLight = new THREE.Color('#6b7482');
  const cAlpineGrass = new THREE.Color('#4d7c4a');
  const cMeadow = new THREE.Color('#3f8e48');
  const cScree = new THREE.Color('#7c796c');
  const cWhite = new THREE.Color('#f8fafc');
  const cBlack = new THREE.Color('#111827');
  const tmpColor = new THREE.Color();
  const trailCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const r = Math.hypot(x, z);
    const ny = normAttr.getY(i);
    const nVal = noiseDetail.noise(x * 0.075, z * 0.075) * 0.5 + 0.5;

    // Base biome by elevation
    if (y > 78) {
      tmpColor.lerpColors(cSnowShadow, cSnow, clamp((y - 76) / 20 + nVal * 0.25, 0, 1));
    } else if (y > 54) {
      const snowBlend = smoothstep(56, 78, y + (nVal - 0.5) * 10);
      tmpColor.lerpColors(cScree, cSnow, snowBlend);
    } else if (y > 22) {
      const midBlend = smoothstep(22, 54, y + (nVal - 0.5) * 8);
      tmpColor.lerpColors(cAlpineGrass, cScree, midBlend * 0.65);
    } else {
      const lowBlend = smoothstep(2, 24, y + (nVal - 0.5) * 6);
      tmpColor.lerpColors(cMeadow, cAlpineGrass, lowBlend);
    }

    // Highlight carved downward trails so players can spot routes from the peak!
    const tMask = sampleTrailMask(x, z);
    if (tMask > 0.05) {
      trailCol.lerpColors(cTrailDirt, cTrailSnow, smoothstep(42, 74, y));
      tmpColor.lerp(trailCol, tMask * 0.62);
    }

    // Steep cliff faces turn into dark sculpted granite
    const cliffFactor = 1 - smoothstep(0.6, 0.81, ny);
    if (cliffFactor > 0.01) {
      const rockCol = tmpColor.clone().lerpColors(cCliffDark, cCliffLight, nVal);
      tmpColor.lerp(rockCol, cliffFactor * 0.94);
    }

    // Paint 360-degree checkered finish ring around r = FINISH_RADIUS
    if (Math.abs(r - FINISH_RADIUS) < 2.8) {
      const theta = Math.atan2(x, z);
      const ca = Math.floor(((theta + Math.PI) / (Math.PI * 2)) * 128);
      const cr = Math.floor((r - FINISH_RADIUS) / 2.4);
      const isWhite = ((ca + cr) & 1) === 0;
      tmpColor.copy(isWhite ? cWhite : cBlack);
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

  // --- Place Procedural Pine Trees All Around 360° (fewer trees for wider open paths) ---
  const trees: TreeInstanceData[] = [];
  const targetTrees = 200;
  let attempts = 0;
  while (trees.length < targetTrees && attempts < 3200) {
    attempts++;
    const angle = rng.range(0, Math.PI * 2);
    const radius = Math.sqrt(rng.next()) * (FINISH_RADIUS - 14);
    if (radius < 22) continue;

    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;

    // Keep carved downward trails clear so there are plenty of open paths
    if (sampleTrailMask(x, z) > 0.28) continue;

    const y = sampleHeight(x, z);
    if (y < 4 || y > 84) continue;

    const n = sampleNormal(x, z);
    if (n.y < 0.76) continue;

    let tooClose = false;
    for (let i = 0; i < trees.length; i++) {
      const dx = trees[i].x - x;
      const dz = trees[i].z - z;
      if (dx * dx + dz * dz < 16) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const scale = rng.range(0.85, 1.55);
    trees.push({
      x,
      y: y - 0.35,
      z,
      scale,
      rotationY: rng.range(0, Math.PI * 2),
      trunkRadius: 0.42 * scale,
      trunkHeight: 2.6 * scale,
      snowy: y > 58,
    });
  }

  if (trees.length > 0) {
    const trunkGeom = new THREE.CylinderGeometry(0.28, 0.44, 2.6, 6);
    trunkGeom.translate(0, 1.3, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: '#5b3a24', roughness: 0.95 });

    const cone1Geom = new THREE.ConeGeometry(2.15, 3.6, 7);
    cone1Geom.translate(0, 3.5, 0);
    const cone2Geom = new THREE.ConeGeometry(1.65, 3.2, 7);
    cone2Geom.translate(0, 5.4, 0);
    const cone3Geom = new THREE.ConeGeometry(1.1, 2.7, 7);
    cone3Geom.translate(0, 7.1, 0);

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
        col.setRGB(0.86, 0.93, 0.98);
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

  // --- Place Procedural Boulders All Around 360° ---
  const rocks: RockInstanceData[] = [];
  const targetRocks = 115;
  let rockAttempts = 0;
  while (rocks.length < targetRocks && rockAttempts < 2400) {
    rockAttempts++;
    const angle = rng.range(0, Math.PI * 2);
    const radius = Math.sqrt(rng.next()) * (FINISH_RADIUS - 14);
    if (radius < 17) continue;

    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;

    // Keep the center of trails mostly navigable
    if (sampleTrailMask(x, z) > 0.62) continue;

    const y = sampleHeight(x, z);
    if (y < 3.5) continue;

    const rockRadius = rng.range(1.1, 2.9);
    const scaleX = rng.range(0.85, 1.35);
    const scaleY = rng.range(0.65, 1.15);
    const scaleZ = rng.range(0.85, 1.35);

    rocks.push({
      x,
      y: y + rockRadius * scaleY * 0.25,
      z,
      radius: rockRadius,
      scaleX,
      scaleY,
      scaleZ,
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

  // --- Summit Start Pads (4 pads arranged in a circle at the peak) ---
  const startPositions: THREE.Vector3[] = [];
  const padGeom = new THREE.CylinderGeometry(1.5, 1.7, 0.35, 16);
  const padMat = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.45,
    metalness: 0.55,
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

  // --- 360° Finish Line Ring: Glowing Ribbon + Checkered Gates All Around ---
  const finishY = 2.0;

  // Glowing golden 360-degree finish ring right above the checkered ground line
  const ringGeom = new THREE.TorusGeometry(FINISH_RADIUS, 0.28, 8, 128);
  ringGeom.rotateX(Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: '#fbbf24',
    transparent: true,
    opacity: 0.9,
  });
  disposables.push(ringGeom, ringMat);
  const ringMesh = new THREE.Mesh(ringGeom, ringMat);
  ringMesh.position.set(0, finishY + 0.22, 0);
  group.add(ringMesh);

  // Checkered FINISH banner texture for radial arches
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
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(146, 20, 220, 88);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 5;
  ctx.strokeRect(150, 24, 212, 80);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 50px Outfit, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('FINISH', 256, 65);

  const bannerTex = new THREE.CanvasTexture(bannerCanvas);
  bannerTex.colorSpace = THREE.SRGBColorSpace;
  const bannerGeom = new THREE.BoxGeometry(22, 3.6, 0.7);
  const bannerMat = new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.5 });
  const pillarGeom = new THREE.CylinderGeometry(0.65, 0.85, 13.5, 8);
  const pillarMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.45,
    metalness: 0.6,
  });
  disposables.push(bannerTex, bannerGeom, bannerMat, pillarGeom, pillarMat);

  // Place 12 finish arches evenly around the 360-degree finish ring
  const archCount = 12;
  for (let i = 0; i < archCount; i++) {
    const a = (i / archCount) * Math.PI * 2;
    const archGroup = new THREE.Group();
    archGroup.position.set(Math.sin(a) * FINISH_RADIUS, finishY, Math.cos(a) * FINISH_RADIUS);
    archGroup.rotation.y = a;

    const pL = new THREE.Mesh(pillarGeom, pillarMat);
    pL.position.set(-10.5, 6.2, 0);
    pL.castShadow = true;
    archGroup.add(pL);

    const pR = new THREE.Mesh(pillarGeom, pillarMat);
    pR.position.set(10.5, 6.2, 0);
    pR.castShadow = true;
    archGroup.add(pR);

    const banner = new THREE.Mesh(bannerGeom, bannerMat);
    banner.position.set(0, 11.4, 0);
    banner.castShadow = true;
    archGroup.add(banner);

    group.add(archGroup);
  }

  // --- Distant 360° Scenic Alpine Mountain Range ---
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

  const numPeaks = 26;
  for (let i = 0; i < numPeaks; i++) {
    const angle = (i / numPeaks) * Math.PI * 2;
    const dist = rng.range(280, 360);
    const px = Math.cos(angle) * dist;
    const pz = Math.sin(angle) * dist;
    const h = rng.range(100, 200);
    const r = rng.range(68, 128);

    const pMesh = new THREE.Mesh(peakGeom, peakMat);
    pMesh.position.set(px, h * 0.45 - 25, pz);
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
