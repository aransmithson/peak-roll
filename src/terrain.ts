import * as THREE from 'three';
import { Noise2D, SeededRandom } from './noise';
import { RockInstanceData, TreeInstanceData } from './types';

// Massive wide 360-degree alpine mountain (~1200m across, gentle sweeping 185m descent!)
export const TERRAIN_SIZE = 1200;
export const SEGMENTS = 240;

export const START_RADIUS = 5.5;
export const FINISH_RADIUS = 490;
export const PEAK_HEIGHT = 185.0;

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

  // Asymmetric radial ridge spurs (never isolated mounds that create uphill traps)
  const spurs = [0, 1, 2, 3].map((idx) => {
    const a = baseRotation + idx * 1.55 + rng.range(-0.4, 0.4);
    return {
      angle: a,
      width: rng.range(0.32, 0.58),
      strength: rng.range(14, 28),
    };
  });

  // Directional slope asymmetry parameters (one side steeper, opposite side long alpine spur)
  const steepFaceAngle = rng.range(0, Math.PI * 2);
  const spurAngle = steepFaceAngle + rng.range(2.2, 3.8);

  // Terraced glacial rock strata distances
  const strata1 = rng.range(125, 170);
  const strata2 = rng.range(240, 300);
  const strata3 = rng.range(355, 410);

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

  const sampleRawHeight = (x: number, z: number): number => {
    const r = Math.hypot(x, z);
    const theta = Math.atan2(x, z);
    const t = clamp((r - START_RADIUS) / (FINISH_RADIUS - START_RADIUS), 0, 1.35);

    // 1. Wide, sweeping, asymmetric alpine massif profile (PEAK_HEIGHT 185m down to 3m over 490m)
    let baseElevation: number;
    if (r <= FINISH_RADIUS) {
      const tClamped = clamp(t, 0, 1);
      const steepBias = Math.cos(angleDiff(theta, steepFaceAngle));
      const spurBias = Math.cos(angleDiff(theta, spurAngle));
      const lowFreqAsym = noiseWarp.fbm(x * 0.0022, z * 0.0022, 2);
      const localExponent = clamp(
        1.22 + steepBias * 0.34 - spurBias * 0.22 + lowFreqAsym * 0.22,
        0.84,
        1.82
      );

      const slope = Math.pow(1 - tClamped, localExponent);
      const shoulder = Math.sin(tClamped * Math.PI) * (5.0 + spurBias * 12.0);
      baseElevation = 3.0 + (PEAK_HEIGHT - 3.0) * slope + shoulder;
    } else {
      const past = r - FINISH_RADIUS;
      baseElevation = 3.0 + smoothstep(28, 85, past) * 28.0;
    }

    const activeSlope =
      smoothstep(24, 72, r) * (1 - smoothstep(FINISH_RADIUS - 42, FINISH_RADIUS - 8, r));

    // Asymmetric radiating ridge spurs (decay smoothly downhill so they never form uphill pockets)
    let spurLift = 0;
    for (let i = 0; i < spurs.length; i++) {
      const sp = spurs[i];
      const dA = Math.abs(angleDiff(theta, sp.angle));
      if (dA < sp.width) {
        const angular = 1 - smoothstep(0, sp.width, dA);
        const radialDecay = Math.pow(1 - clamp(t, 0, 1), 0.9);
        spurLift += sp.strength * angular * radialDecay;
      }
    }

    // 2. Domain-Warped Worley Tectonic Ridges (only positive arêtes & facets — NO f1 craters/bowls!)
    const warpX = x + noiseWarp.fbm(x * 0.0042, z * 0.0042, 3) * 62.0;
    const warpZ = z + noiseWarp.fbm(x * 0.0042 + 73.1, z * 0.0042 - 41.7, 3) * 62.0;

    const wMacro = noiseTectonic.worley(warpX * 0.0072, warpZ * 0.0072);
    const wMid = noiseTectonic.worley(warpX * 0.016, warpZ * 0.016);

    const tectonicArete = Math.pow(clamp(1.0 - wMacro.edge * 1.4, 0, 1), 1.7) * 20.0;
    const secondaryRidges = Math.pow(clamp(1.0 - wMid.edge * 1.5, 0, 1), 1.6) * 7.5;

    // 3. Glacial Terraced Strata (downward-dropping ledges only)
    const addStrata = (sr: number, drop: number): number => {
      const nShift = noiseWarp.noise(x * 0.008, z * 0.008) * 40.0;
      const local = r - (sr + nShift);
      const step = 1 - smoothstep(-9.0, 9.0, local);
      const arc = smoothstep(-0.2, 0.8, Math.sin(theta * 2.0 + sr * 0.13) + Math.cos(theta * 3.0 - sr));
      return (step - 0.5) * drop * arc;
    };
    const strataCliffs =
      addStrata(strata1, 10.0) + addStrata(strata2, 11.0) + addStrata(strata3, 9.0);

    // 4. Radial Hydraulic Erosion Trails (wide smooth banked downward chutes)
    const trailMask = sampleTrailMask(x, z);
    const canyonCarve = -trailMask * 13.0;
    const roughnessDamp = 1 - trailMask * 0.75;

    const micro = noiseDetail.fbm(x * 0.032, z * 0.032, 3) * 1.8;

    let h =
      baseElevation +
      ((spurLift +
        tectonicArete +
        secondaryRidges +
        strataCliffs * (1 - trailMask * 0.55)) *
        roughnessDamp +
        canyonCarve +
        micro) *
        activeSlope;

    // 5. Crisp Summit Staging Plateau at the very peak (r < 20m)
    const summitFlat = 1 - smoothstep(8.0, 22.0, r);
    const summitTarget = PEAK_HEIGHT - r * 0.12;
    h = h * (1 - summitFlat) + summitTarget * summitFlat;

    // 6. Smooth circular NASCAR Finish Apron around r = FINISH_RADIUS
    const finishRing =
      smoothstep(FINISH_RADIUS - 32, FINISH_RADIUS - 8, r) *
      (1 - smoothstep(FINISH_RADIUS + 24, FINISH_RADIUS + 48, r));
    h = h * (1 - finishRing) + 3.0 * finishRing;

    // 7. STRICT PEAK GUARANTEE: No terrain anywhere is ever higher than the summit peak!
    if (r > START_RADIUS) {
      const maxAllowed = PEAK_HEIGHT - Math.min(28, (r - START_RADIUS) * 0.14);
      if (h > maxAllowed) h = maxAllowed;
    } else if (h > PEAK_HEIGHT) {
      h = PEAK_HEIGHT;
    }

    return h;
  };

  // --- Build Grid & Run Radial Anti-Bowl Drainage Pass ---
  // Guarantees every point on the mountain drains strictly downhill with zero closed bowls!
  const gridN = SEGMENTS + 1;
  const halfSize = TERRAIN_SIZE * 0.5;
  const cellStep = TERRAIN_SIZE / SEGMENTS;
  const heights = new Float32Array(gridN * gridN);
  const radii = new Float32Array(gridN * gridN);
  const order = new Uint32Array(gridN * gridN);

  for (let iz = 0; iz < gridN; iz++) {
    const z = -halfSize + iz * cellStep;
    for (let ix = 0; ix < gridN; ix++) {
      const x = -halfSize + ix * cellStep;
      const idx = iz * gridN + ix;
      heights[idx] = sampleRawHeight(x, z);
      radii[idx] = Math.hypot(x, z);
      order[idx] = idx;
    }
  }

  // Sort vertices from peak outward so uphill parents are always finalized first
  order.sort((a, b) => radii[a] - radii[b]);

  const sampleGridBilinear = (x: number, z: number): number => {
    const gx = clamp((x + halfSize) / cellStep, 0, SEGMENTS);
    const gz = clamp((z + halfSize) / cellStep, 0, SEGMENTS);
    const ix = Math.min(SEGMENTS - 1, Math.floor(gx));
    const iz = Math.min(SEGMENTS - 1, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    const h00 = heights[iz * gridN + ix];
    const h10 = heights[iz * gridN + ix + 1];
    const h01 = heights[(iz + 1) * gridN + ix];
    const h11 = heights[(iz + 1) * gridN + ix + 1];
    const hx0 = h00 + (h10 - h00) * fx;
    const hx1 = h01 + (h11 - h01) * fx;
    return hx0 + (hx1 - hx0) * fz;
  };

  // Enforce strict radial downhill monotonicity between summit and finish apron
  const uphillLookDist = cellStep * 1.35;
  const minRadialDrop = uphillLookDist * 0.11; // >= ~6.3° guaranteed downhill drainage everywhere
  for (let k = 0; k < order.length; k++) {
    const idx = order[k];
    const r = radii[idx];
    if (r <= START_RADIUS + 2 || r >= FINISH_RADIUS - 14) continue;

    const iz = Math.floor(idx / gridN);
    const ix = idx - iz * gridN;
    const x = -halfSize + ix * cellStep;
    const z = -halfSize + iz * cellStep;

    const ux = x / r;
    const uz = z / r;
    const uphillH = sampleGridBilinear(x - ux * uphillLookDist, z - uz * uphillLookDist);
    const maxHere = Math.max(3.0, uphillH - minRadialDrop);
    if (heights[idx] > maxHere) {
      heights[idx] = maxHere;
    }
  }

  const sampleHeight = (x: number, z: number): number => sampleGridBilinear(x, z);

  const sampleNormal = (x: number, z: number): THREE.Vector3 => {
    const eps = 1.4;
    const hL = sampleHeight(x - eps, z);
    const hR = sampleHeight(x + eps, z);
    const hD = sampleHeight(x, z - eps);
    const hU = sampleHeight(x, z + eps);
    return new THREE.Vector3(hL - hR, 2 * eps, hD - hU).normalize();
  };

  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  // --- Build Colossal 360° Bowl-Free Terrain Mesh ---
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

    if (y > 130) {
      tmpColor.lerpColors(cSnowBlue, cGlacier, clamp((y - 128) / 38 + nVal * 0.25, 0, 1));
    } else if (y > 88) {
      const snowMix = smoothstep(90, 132, y + (nVal - 0.5) * 16);
      tmpColor.lerpColors(cTundra, cGlacier, snowMix);
    } else if (y > 38) {
      const midMix = smoothstep(38, 88, y + (nVal - 0.5) * 12);
      tmpColor.lerpColors(cAlpinePine, cTundra, midMix * 0.72);
    } else {
      const lowMix = smoothstep(4, 40, y + (nVal - 0.5) * 8);
      tmpColor.lerpColors(cValleyGrass, cAlpinePine, lowMix);
    }

    // Highlight carved downward trails clearly so players can pick routes from the summit
    const tMask = sampleTrailMask(x, z);
    if (tMask > 0.06) {
      trailCol.lerpColors(cTrailClay, cTrailSnow, smoothstep(72, 125, y));
      tmpColor.lerp(trailCol, tMask * 0.65);
    }

    // Steep tectonic cliff faces turn into dark sculpted granite
    const cliffFactor = 1 - smoothstep(0.62, 0.84, ny);
    if (cliffFactor > 0.01) {
      const rockCol = tmpColor.clone().lerpColors(cGraniteDark, cGraniteLight, nVal);
      tmpColor.lerp(rockCol, cliffFactor * 0.92);
    }

    // NASCAR-style yellow warning apron + crisp checkered finish ring at FINISH_RADIUS
    const distFromFinish = Math.abs(r - FINISH_RADIUS);
    if (distFromFinish < 5.5) {
      const theta = Math.atan2(x, z);
      const ca = Math.floor(((theta + Math.PI) / (Math.PI * 2)) * 320);
      const cr = Math.floor((r - FINISH_RADIUS) / 2.75);
      const isWhite = ((ca + cr) & 1) === 0;
      tmpColor.copy(isWhite ? cWhite : cBlack);
    } else if (distFromFinish < 9.0) {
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
  const targetTrees = 280;
  let attempts = 0;
  while (trees.length < targetTrees && attempts < 4800) {
    attempts++;
    const angle = rng.range(0, Math.PI * 2);
    const radius = Math.sqrt(rng.next()) * (FINISH_RADIUS - 32);
    if (radius < 55) continue;

    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;

    // Keep carved downward trails open for fast racing lines
    if (sampleTrailMask(x, z) > 0.24) continue;

    const y = sampleHeight(x, z);
    if (y < 6 || y > 132) continue;

    const n = sampleNormal(x, z);
    if (n.y < 0.76) continue;

    let tooClose = false;
    for (let i = 0; i < trees.length; i++) {
      const dx = trees[i].x - x;
      const dz = trees[i].z - z;
      if (dx * dx + dz * dz < 64) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const scale = rng.range(1.2, 2.2);
    trees.push({
      x,
      y: y - 0.45,
      z,
      scale,
      rotationY: rng.range(0, Math.PI * 2),
      trunkRadius: 0.48 * scale,
      trunkHeight: 3.1 * scale,
      snowy: y > 96,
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

  const numPeaks = 32;
  for (let i = 0; i < numPeaks; i++) {
    const angle = (i / numPeaks) * Math.PI * 2;
    const dist = rng.range(860, 1080);
    const px = Math.cos(angle) * dist;
    const pz = Math.sin(angle) * dist;
    // Keep distant foothills lower than the main peak so your summit is the highest point in the world
    const h = rng.range(115, 165);
    const r = rng.range(180, 310);

    const pMesh = new THREE.Mesh(peakGeom, peakMat);
    pMesh.position.set(px, h * 0.45 - 20, pz);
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
