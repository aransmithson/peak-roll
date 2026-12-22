import * as THREE from 'three';
import { Noise2D, SeededRandom } from './noise';
import { LogInstanceData, MountainStyle, RockInstanceData, TreeInstanceData } from './types';

// Colossal 2.2km wide 360-degree alpine mega-mountain (fast 220x220 grid, peak dead-center at 0,0!)
export const TERRAIN_SIZE = 2200;
export const SEGMENTS = 220;

export const START_RADIUS = 6.0;
export const FINISH_RADIUS = 950;
export const PEAK_HEIGHT = 300.0;

export const PLATFORM_RADIUS = 10.5;
export const PLATFORM_THICKNESS = 1.6;
export const PLATFORM_TOP_Y = PEAK_HEIGHT + 7.5; // Elevated 7.5m above the peak!

export interface MountainData {
  seed: number;
  style: MountainStyle;
  archetypeName: string;
  group: THREE.Group;
  cloudGroup: THREE.Group;
  terrainGeometry: THREE.BufferGeometry;
  trees: TreeInstanceData[];
  rocks: RockInstanceData[];
  logs: LogInstanceData[];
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
 * Generates a tileable procedural rock/snow micro-bump texture so close-up
 * terrain surfaces catch directional sunlight with crisp tactile detail.
 */
function createTerrainDetailBumpTexture(seed: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const n = new Noise2D(seed + 9991);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Seamless toroidal sampling approximation using blended periodic coords
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const sx = Math.cos(u) * 2.2 + Math.sin(u) * 2.2;
      const sy = Math.cos(v) * 2.2 + Math.sin(v) * 2.2;
      const val =
        n.fbm(sx * 1.8, sy * 1.8, 3) * 0.55 +
        n.ridged(sx * 3.4 + 11, sy * 3.4 - 7, 2) * 0.45;
      const byte = Math.floor(clamp(val * 0.5 + 0.5, 0, 1) * 255);
      const idx = (y * size + x) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(78, 78);
  return tex;
}

/**
 * Generates a colossal, asymmetric, bowl-free 360° alpine mountain using:
 * 1. Asymmetric tectonic peak + Worley arêtes
 * 2. 28,000-droplet Particle-Based Hydraulic Erosion (carving natural branching couloirs & flow maps)
 * 3. Thermal Talus Erosion (smoothing sheer spikes into rocky scree)
 * 4. Radial Anti-Bowl Drainage Pass + Peak Height Guarantee
 * 5. Crevice Ambient Occlusion + Flow-Map Biome Coloring + Micro-Detail Bump Shading
 */
export type ProgressCallback = (percent: number, status: string) => void;

const yieldFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

export async function generateMountain(
  seed: number,
  style: MountainStyle = 'classic',
  onProgress?: ProgressCallback
): Promise<MountainData> {
  const report = async (pct: number, msg: string) => {
    if (onProgress) {
      onProgress(pct, msg);
      await yieldFrame();
    }
  };

  await report(16, 'Sculpting 2.2km alpine massif...');
  const noiseWarp = new Noise2D(seed + 101);
  const noiseTectonic = new Noise2D(seed + 1337);
  const noiseDetail = new Noise2D(seed + 7919);
  const rng = new SeededRandom(seed + 4242);

  const isComplex = style === 'complex';

  // Roll a distinct geological archetype in Complex Mountain mode
  const archetypes = ['Glacier Spire', 'Stepped Cliffs', 'Avalanche Gorge', 'Volcanic Peak'] as const;
  const archetypeIdx = isComplex ? Math.abs(seed) % archetypes.length : -1;
  const archetypeName = isComplex ? archetypes[archetypeIdx] : 'Alpine Peak';
  const isVolcanic = archetypeIdx === 3;
  const isStepped = archetypeIdx === 1;
  const isGorge = archetypeIdx === 2;

  const baseRotation = rng.range(0, Math.PI * 2);
  // 4 organic 360-degree biome face centers (Glacier, Forest, Granite Cliffs, Mogul Meadow)
  const biomeBase = rng.range(0, Math.PI * 2);
  const getFaceWeights = (theta: number) => {
    const a = theta - biomeBase;
    // Smooth positive weights for the 4 directional faces around 360°
    const wGlacier = Math.pow(Math.max(0, Math.cos(a)), 1.6);
    const wForest = Math.pow(Math.max(0, Math.cos(a - Math.PI * 0.5)), 1.6);
    const wCliff = Math.pow(Math.max(0, Math.cos(a - Math.PI)), 1.6);
    const wMeadow = Math.pow(Math.max(0, Math.cos(a - Math.PI * 1.5)), 1.6);
    return { wGlacier, wForest, wCliff, wMeadow };
  };

  // Asymmetric radiating ridge spurs
  const spurs = [0, 1, 2, 3, 4].map((idx) => {
    const a = baseRotation + idx * 1.25 + rng.range(-0.35, 0.35);
    return {
      angle: a,
      width: rng.range(0.28, 0.55),
      strength: rng.range(20, 44),
    };
  });

  const steepFaceAngle = rng.range(0, Math.PI * 2);
  const spurAngle = steepFaceAngle + rng.range(2.2, 3.8);

  const strata1 = rng.range(240, 320);
  const strata2 = rng.range(460, 580);
  const strata3 = rng.range(700, 810);

  const angleDiff = (a: number, b: number): number => {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  };

  // --- Step 1: Initial Asymmetric Tectonic Massif ---
  const gridN = SEGMENTS + 1;
  const halfSize = TERRAIN_SIZE * 0.5;
  const cellStep = TERRAIN_SIZE / SEGMENTS;
  const heights = new Float32Array(gridN * gridN);
  const flowMap = new Float32Array(gridN * gridN);
  const radii = new Float32Array(gridN * gridN);
  const order = new Uint32Array(gridN * gridN);

  const sampleRawHeight = (x: number, z: number): number => {
    const r = Math.hypot(x, z);
    const theta = Math.atan2(x, z);
    const t = clamp((r - START_RADIUS) / (FINISH_RADIUS - START_RADIUS), 0, 1.35);

    let baseElevation: number;
    if (r <= FINISH_RADIUS) {
      const tClamped = clamp(t, 0, 1);
      const steepBias = Math.cos(angleDiff(theta, steepFaceAngle));
      const spurBias = Math.cos(angleDiff(theta, spurAngle));
      const lowFreqAsym = noiseWarp.fbm(x * 0.0012, z * 0.0012, 2);
      const localExponent = clamp(
        1.18 + steepBias * 0.34 - spurBias * 0.22 + lowFreqAsym * 0.22,
        0.82,
        1.78
      );
      const slope = Math.pow(1 - tClamped, localExponent);
      const shoulder = Math.sin(tClamped * Math.PI) * (8.0 + spurBias * 20.0);
      baseElevation = 3.0 + (PEAK_HEIGHT - 3.0) * slope + shoulder;
    } else {
      const past = r - FINISH_RADIUS;
      baseElevation = 3.0 + smoothstep(40, 130, past) * 36.0;
    }

    const activeSlope =
      smoothstep(28, 95, r) * (1 - smoothstep(FINISH_RADIUS - 70, FINISH_RADIUS - 14, r));

    let spurLift = 0;
    for (let i = 0; i < spurs.length; i++) {
      const sp = spurs[i];
      const dA = Math.abs(angleDiff(theta, sp.angle));
      if (dA < sp.width) {
        const angular = 1 - smoothstep(0, sp.width, dA);
        const radialDecay = Math.pow(1 - clamp(t, 0, 1), 0.85);
        spurLift += sp.strength * angular * radialDecay;
      }
    }

    // Domain-warped Worley arêtes (crisp alpine ridges scaled to 2.2km)
    const warpX = x + noiseWarp.fbm(x * 0.0024, z * 0.0024, 3) * 110.0;
    const warpZ = z + noiseWarp.fbm(x * 0.0024 + 73.1, z * 0.0024 - 41.7, 3) * 110.0;
    const wMacro = noiseTectonic.worley(warpX * 0.0042, warpZ * 0.0042);
    const wMid = noiseTectonic.worley(warpX * 0.0095, warpZ * 0.0095);

    const tectonicArete = Math.pow(clamp(1.0 - wMacro.edge * 1.4, 0, 1), 1.7) * 34.0;
    const secondaryRidges = Math.pow(clamp(1.0 - wMid.edge * 1.5, 0, 1), 1.6) * 13.0;

    const addStrata = (sr: number, drop: number): number => {
      const nShift = noiseWarp.noise(x * 0.0045, z * 0.0045) * 72.0;
      const local = r - (sr + nShift);
      const step = 1 - smoothstep(-14.0, 14.0, local);
      const arc = smoothstep(-0.2, 0.8, Math.sin(theta * 2.0 + sr * 0.13) + Math.cos(theta * 3.0 - sr));
      return (step - 0.5) * drop * arc;
    };
    const strataCliffs =
      addStrata(strata1, isStepped ? 28.0 : 15.0) +
      addStrata(strata2, isStepped ? 32.0 : 17.0) +
      addStrata(strata3, isStepped ? 24.0 : 14.0);

    // Complex Mountain extra sculpting: distinct face features (ice chutes, cliff ledges, rolling moguls, deep gorges)
    let complexFeature = 0;
    if (isComplex) {
      const { wGlacier, wCliff, wMeadow } = getFaceWeights(theta);
      // Granite Cliff Face: dramatic stair-stepped cliff drops
      const stepFreq = isStepped ? 0.042 : 0.028;
      const terraced = Math.sin(r * stepFreq + noiseWarp.noise(x * 0.005, z * 0.005) * 3.0) * 14.0;
      // Mogul Meadow Face: rolling wave-like mogul hills
      const moguls =
        Math.sin(x * 0.055) * Math.cos(z * 0.055) * 7.5 +
        noiseDetail.fbm(x * 0.015, z * 0.015, 2) * 12.0;
      // Glacier Face: carved fast radial ice chute
      const iceChute = -Math.pow(wGlacier, 1.5) * 14.0;
      // Avalanche Gorge: extra deep winding radial canyons
      const gorgeCarve = isGorge ? -Math.abs(Math.sin(theta * 5.0 + r * 0.009)) * 18.0 : 0;

      complexFeature = terraced * wCliff + moguls * wMeadow + iceChute + gorgeCarve;
    }

    const micro = noiseDetail.fbm(x * 0.02, z * 0.02, 3) * 3.0;

    let h =
      baseElevation +
      (spurLift + tectonicArete + secondaryRidges + strataCliffs + complexFeature + micro) *
        activeSlope;

    const summitFlat = 1 - smoothstep(10.0, 28.0, r);
    h = h * (1 - summitFlat) + (PEAK_HEIGHT - r * 0.12) * summitFlat;

    const finishRing =
      smoothstep(FINISH_RADIUS - 52, FINISH_RADIUS - 14, r) *
      (1 - smoothstep(FINISH_RADIUS + 36, FINISH_RADIUS + 74, r));
    h = h * (1 - finishRing) + 3.0 * finishRing;

    return h;
  };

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

  // --- Step 2: 22,000-Droplet Particle-Based Hydraulic Erosion (chunked so progress bar stays live!) ---
  await report(28, 'Simulating hydraulic erosion...');
  const numDroplets = 22000;
  const inertia = 0.24;
  const sedimentCapacityFactor = 3.4;
  const minSedimentCapacity = 0.02;
  const erodeSpeed = 0.34;
  const depositSpeed = 0.22;
  const evaporateSpeed = 0.014;
  const gravity = 4.0;
  const maxSteps = 68;
  const chunkSize = 5500;

  for (let d = 0; d < numDroplets; d++) {
    if (d > 0 && d % chunkSize === 0) {
      const erosionPct = 28 + Math.round((d / numDroplets) * 32);
      await report(erosionPct, 'Carving alpine couloirs & ridges...');
    }
    // Spawn droplets across the upper & mid mountain slopes
    const spawnAngle = rng.range(0, Math.PI * 2);
    const spawnR = rng.range(18, FINISH_RADIUS - 60);
    let px = (Math.sin(spawnAngle) * spawnR + halfSize) / cellStep;
    let pz = (Math.cos(spawnAngle) * spawnR + halfSize) / cellStep;
    let dirX = 0;
    let dirZ = 0;
    let speed = 1.0;
    let water = 1.0;
    let sediment = 0.0;

    for (let step = 0; step < maxSteps; step++) {
      const ix = Math.floor(px);
      const iz = Math.floor(pz);
      if (ix < 2 || ix >= gridN - 3 || iz < 2 || iz >= gridN - 3) break;

      const fx = px - ix;
      const fz = pz - iz;
      const idx = iz * gridN + ix;

      // Stop eroding once droplet reaches the flat finish apron
      if (radii[idx] > FINISH_RADIUS - 22 || radii[idx] < 16) break;

      const h00 = heights[idx];
      const h10 = heights[idx + 1];
      const h01 = heights[idx + gridN];
      const h11 = heights[idx + gridN + 1];

      const gradX = (h10 - h00) * (1 - fz) + (h11 - h01) * fz;
      const gradZ = (h01 - h00) * (1 - fx) + (h11 - h10) * fx;
      const height =
        h00 * (1 - fx) * (1 - fz) +
        h10 * fx * (1 - fz) +
        h01 * (1 - fx) * fz +
        h11 * fx * fz;

      dirX = dirX * inertia - gradX * (1 - inertia);
      dirZ = dirZ * inertia - gradZ * (1 - inertia);
      const len = Math.hypot(dirX, dirZ);
      if (len < 1e-5) break;
      dirX /= len;
      dirZ /= len;

      px += dirX;
      pz += dirZ;

      const nix = Math.floor(px);
      const niz = Math.floor(pz);
      if (nix < 2 || nix >= gridN - 3 || niz < 2 || niz >= gridN - 3) break;

      const nfx = px - nix;
      const nfz = pz - niz;
      const nidx = niz * gridN + nix;
      const newHeight =
        heights[nidx] * (1 - nfx) * (1 - nfz) +
        heights[nidx + 1] * nfx * (1 - nfz) +
        heights[nidx + gridN] * (1 - nfx) * nfz +
        heights[nidx + gridN + 1] * nfx * nfz;

      const deltaHeight = newHeight - height;
      const capacity = Math.max(-deltaHeight * speed * water * sedimentCapacityFactor, minSedimentCapacity);

      // Record water flow for natural trail/couloir shading!
      flowMap[idx] += water * 0.28;

      if (sediment > capacity || deltaHeight > 0) {
        const amountToDeposit =
          deltaHeight > 0 ? Math.min(deltaHeight, sediment) : (sediment - capacity) * depositSpeed;
        sediment -= amountToDeposit;
        heights[idx] += amountToDeposit * (1 - fx) * (1 - fz);
        heights[idx + 1] += amountToDeposit * fx * (1 - fz);
        heights[idx + gridN] += amountToDeposit * (1 - fx) * fz;
        heights[idx + gridN + 1] += amountToDeposit * fx * fz;
      } else {
        const amountToErode = Math.min((capacity - sediment) * erodeSpeed, -deltaHeight);
        // Distribute erosion smoothly over 3x3 neighborhood so gullies look carved, not jagged
        const centerW = 0.44;
        const sideW = 0.14;
        heights[idx] -= amountToErode * centerW;
        heights[idx - 1] -= amountToErode * sideW;
        heights[idx + 1] -= amountToErode * sideW;
        heights[idx - gridN] -= amountToErode * sideW;
        heights[idx + gridN] -= amountToErode * sideW;
        sediment += amountToErode;
      }

      speed = Math.sqrt(Math.max(0.05, speed * speed + deltaHeight * gravity));
      water *= 1 - evaporateSpeed;
    }
  }

  // --- Step 3: Thermal Talus Erosion (2 passes to smooth harsh spikes into natural scree) ---
  await report(64, 'Smoothing cliffs & eliminating bowls...');
  const talusThreshold = cellStep * 0.72;
  for (let iter = 0; iter < 2; iter++) {
    for (let iz = 2; iz < gridN - 2; iz++) {
      for (let ix = 2; ix < gridN - 2; ix++) {
        const idx = iz * gridN + ix;
        if (radii[idx] < 16 || radii[idx] > FINISH_RADIUS - 18) continue;
        const h = heights[idx];
        const neighbors = [idx - 1, idx + 1, idx - gridN, idx + gridN];
        for (let n = 0; n < 4; n++) {
          const nIdx = neighbors[n];
          const diff = h - heights[nIdx];
          if (diff > talusThreshold) {
            const transfer = (diff - talusThreshold) * 0.22;
            heights[idx] -= transfer;
            heights[nIdx] += transfer;
          }
        }
      }
    }
  }

  // --- Step 4: Radial Anti-Bowl Drainage Pass & Strict Peak Ceiling ---
  order.sort((a, b) => radii[a] - radii[b]);

  const sampleGridBilinear = (arr: Float32Array, x: number, z: number): number => {
    const gx = clamp((x + halfSize) / cellStep, 0, SEGMENTS);
    const gz = clamp((z + halfSize) / cellStep, 0, SEGMENTS);
    const ix = Math.min(SEGMENTS - 1, Math.floor(gx));
    const iz = Math.min(SEGMENTS - 1, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    const h00 = arr[iz * gridN + ix];
    const h10 = arr[iz * gridN + ix + 1];
    const h01 = arr[(iz + 1) * gridN + ix];
    const h11 = arr[(iz + 1) * gridN + ix + 1];
    const hx0 = h00 + (h10 - h00) * fx;
    const hx1 = h01 + (h11 - h01) * fx;
    return hx0 + (hx1 - hx0) * fz;
  };

  const uphillLookDist = cellStep * 1.35;
  const minRadialDrop = uphillLookDist * 0.11;
  for (let k = 0; k < order.length; k++) {
    const idx = order[k];
    const r = radii[idx];
    // Lock the summit peak crown dead-center at (0, 0) directly beneath the elevated launch platform
    if (r <= PLATFORM_RADIUS + 4) {
      heights[idx] = PEAK_HEIGHT - r * 0.14;
      continue;
    }
    if (r >= FINISH_RADIUS - 14) continue;

    const iz = Math.floor(idx / gridN);
    const ix = idx - iz * gridN;
    const x = -halfSize + ix * cellStep;
    const z = -halfSize + iz * cellStep;

    const ux = x / r;
    const uz = z / r;
    const uphillH = sampleGridBilinear(heights, x - ux * uphillLookDist, z - uz * uphillLookDist);
    const maxHere = Math.min(
      PEAK_HEIGHT - Math.min(45, (r - START_RADIUS) * 0.13),
      Math.max(3.0, uphillH - minRadialDrop)
    );
    if (heights[idx] > maxHere) {
      heights[idx] = maxHere;
    }
  }

  const sampleHeight = (x: number, z: number): number => sampleGridBilinear(heights, x, z);
  const sampleTrailMask = (x: number, z: number): number =>
    clamp(sampleGridBilinear(flowMap, x, z) / 2.2, 0, 1);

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

  // --- Build Eroded 360° Terrain Mesh ---
  await report(74, 'Painting alpine biomes & textures...');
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

  // --- Step 5: Crevice Ambient Occlusion + Flow-Map Biome Coloring ---
  const normAttr = geom.attributes.normal as THREE.BufferAttribute;
  const colors = new Float32Array(posAttr.count * 3);

  const cGlacier = new THREE.Color('#f4f9ff');
  const cSnowShadow = new THREE.Color('#bdd7f2');
  const cFlowSnow = new THREE.Color('#dbeafe');
  const cFlowGravel = new THREE.Color('#9c8c74');
  const cGraniteDark = new THREE.Color('#374151');
  const cGraniteLight = new THREE.Color('#6b7788');
  const cTundra = new THREE.Color('#777c62');
  const cAlpinePine = new THREE.Color('#3d6e43');
  const cValleyGrass = new THREE.Color('#318642');
  const cWhite = new THREE.Color('#f8fafc');
  const cBlack = new THREE.Color('#0f172a');
  const cYellow = new THREE.Color('#facc15');
  // Complex biome accent colors
  const cBlueIce = new THREE.Color('#7dd3fc');
  const cDeepForest = new THREE.Color('#1e4d2b');
  const cWarmCliff = new THREE.Color('#9a6b47');
  const cBasalt = new THREE.Color('#1f242d');
  const cLavaGlow = new THREE.Color('#c2410c');
  const tmpColor = new THREE.Color();
  const flowCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const r = Math.hypot(x, z);
    const ny = normAttr.getY(i);
    const nVal = noiseDetail.noise(x * 0.04, z * 0.04) * 0.5 + 0.5;

    // Crevice AO: compare vertex height against surrounding ring average
    const avgAround =
      (sampleHeight(x - 6, z) +
        sampleHeight(x + 6, z) +
        sampleHeight(x, z - 6) +
        sampleHeight(x, z + 6)) *
      0.25;
    const concavity = clamp((avgAround - y) / 4.5, -0.4, 1.0);
    const ao = clamp(1.0 - Math.max(0, concavity) * 0.28, 0.72, 1.0);

    // Base alpine biome by elevation (scaled to 300m peak)
    if (isVolcanic) {
      // Volcanic Peak archetype: dark basalt, ash scree, and warm mineral veins in crevices
      tmpColor.lerpColors(cBasalt, cGraniteLight, clamp(nVal * 0.55 + (y / 300) * 0.25, 0, 1));
      if (y > 235) {
        tmpColor.lerp(cGlacier, smoothstep(235, 285, y) * 0.85);
      }
      if (concavity > 0.25 && y < 190) {
        tmpColor.lerp(cLavaGlow, clamp((concavity - 0.25) * 0.75, 0, 0.55));
      }
    } else if (y > 210) {
      tmpColor.lerpColors(cSnowShadow, cGlacier, clamp((y - 208) / 55 + nVal * 0.2, 0, 1));
    } else if (y > 142) {
      const snowMix = smoothstep(145, 212, y + (nVal - 0.5) * 24);
      tmpColor.lerpColors(cTundra, cGlacier, snowMix);
    } else if (y > 58) {
      const midMix = smoothstep(58, 142, y + (nVal - 0.5) * 18);
      tmpColor.lerpColors(cAlpinePine, cTundra, midMix * 0.72);
    } else {
      const lowMix = smoothstep(4, 60, y + (nVal - 0.5) * 12);
      tmpColor.lerpColors(cValleyGrass, cAlpinePine, lowMix);
    }

    // Complex Mountain 4-face biome tinting (Glacier Ice, Deep Forest, Warm Granite Cliffs, Mogul Meadow)
    if (isComplex && !isVolcanic && r > 35 && r < FINISH_RADIUS - 20) {
      const theta = Math.atan2(x, z);
      const { wGlacier, wForest, wCliff, wMeadow } = getFaceWeights(theta);
      if (wGlacier > 0.15) {
        tmpColor.lerp(cBlueIce, wGlacier * 0.45 * smoothstep(30, 160, y));
      }
      if (wForest > 0.15 && y < 185) {
        tmpColor.lerp(cDeepForest, wForest * 0.52);
      }
      if (wCliff > 0.15 && y < 220) {
        tmpColor.lerp(cWarmCliff, wCliff * 0.48);
      }
      if (wMeadow > 0.15 && y < 165) {
        tmpColor.lerp(cValleyGrass, wMeadow * 0.42);
      }
    }

    // Hydraulic Erosion Flow-Map shading (natural packed snow couloirs & rocky washes!)
    const flow = sampleTrailMask(x, z);
    if (flow > 0.08) {
      flowCol.lerpColors(cFlowGravel, cFlowSnow, smoothstep(115, 195, y));
      tmpColor.lerp(flowCol, flow * 0.62);
    }

    // Steep eroded cliff walls turn into stratified granite
    const cliffFactor = 1 - smoothstep(0.64, 0.86, ny);
    if (cliffFactor > 0.01) {
      const strataBand = Math.sin(y * 0.35 + nVal * 2.5) * 0.5 + 0.5;
      const rockCol = tmpColor.clone().lerpColors(cGraniteDark, cGraniteLight, strataBand * 0.7 + nVal * 0.3);
      tmpColor.lerp(rockCol, cliffFactor * 0.93);
    }

    // Apply crevice ambient occlusion
    tmpColor.multiplyScalar(ao);

    // NASCAR-style yellow warning apron + crisp checkered finish ring at FINISH_RADIUS
    const distFromFinish = Math.abs(r - FINISH_RADIUS);
    if (distFromFinish < 7.5) {
      const theta = Math.atan2(x, z);
      const ca = Math.floor(((theta + Math.PI) / (Math.PI * 2)) * 520);
      const cr = Math.floor((r - FINISH_RADIUS) / 3.75);
      const isWhite = ((ca + cr) & 1) === 0;
      tmpColor.copy(isWhite ? cWhite : cBlack);
    } else if (distFromFinish < 12.5) {
      tmpColor.copy(cYellow);
    }

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const bumpTex = createTerrainDetailBumpTexture(seed);
  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: bumpTex,
    bumpScale: 1.45,
    roughness: 0.84,
    metalness: 0.05,
  });
  disposables.push(bumpTex, terrainMat);

  const terrainMesh = new THREE.Mesh(geom, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  group.add(terrainMesh);

  // --- Place Scenic Pine Groves (Avoids High-Flow Eroded Couloirs!) ---
  await report(84, 'Planting pine forests, boulders & clouds...');
  const trees: TreeInstanceData[] = [];
  const targetTrees = 520;
  let attempts = 0;
  while (trees.length < targetTrees && attempts < 9000) {
    attempts++;
    const angle = rng.range(0, Math.PI * 2);
    const radius = Math.sqrt(rng.next()) * (FINISH_RADIUS - 48);
    if (radius < 85) continue;

    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;

    // In Complex mode, concentrate trees heavily on the Forest face & keep Glacier/Volcanic faces open!
    if (isComplex) {
      if (isVolcanic && rng.next() < 0.78) continue;
      const { wGlacier, wForest } = getFaceWeights(angle);
      if (wGlacier > 0.45 && rng.next() < 0.85) continue;
      if (wForest < 0.2 && rng.next() < 0.45) continue;
    }

    // Keep naturally eroded water couloirs clear as open downhill racing paths
    if (sampleTrailMask(x, z) > 0.25) continue;

    const y = sampleHeight(x, z);
    if (y < 6 || y > 208) continue;

    const n = sampleNormal(x, z);
    if (n.y < 0.77) continue;

    let tooClose = false;
    for (let i = 0; i < trees.length; i++) {
      const dx = trees[i].x - x;
      const dz = trees[i].z - z;
      if (dx * dx + dz * dz < 110) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const scale = rng.range(1.4, 2.6);
    trees.push({
      x,
      y: y - 0.45,
      z,
      scale,
      rotationY: rng.range(0, Math.PI * 2),
      trunkRadius: 0.48 * scale,
      trunkHeight: 3.1 * scale,
      snowy: y > 152,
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

  // --- Place Granite Boulders Along Eroded Ridges ---
  const rocks: RockInstanceData[] = [];
  const targetRocks = isComplex ? (isGorge ? 340 : 280) : 240;
  let rockAttempts = 0;
  while (rocks.length < targetRocks && rockAttempts < 4800) {
    rockAttempts++;
    const angle = rng.range(0, Math.PI * 2);
    const radius = Math.sqrt(rng.next()) * (FINISH_RADIUS - 42);
    if (radius < 65) continue;

    const x = Math.sin(angle) * radius;
    const z = Math.cos(angle) * radius;
    if (sampleTrailMask(x, z) > 0.4) continue;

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

  // --- Complex Mode Extra Props: Fallen Timber Logs + Jagged Cliff Spires ---
  const logs: LogInstanceData[] = [];
  if (isComplex && !isVolcanic) {
    const targetLogs = 55;
    let logAttempts = 0;
    while (logs.length < targetLogs && logAttempts < 1200) {
      logAttempts++;
      const angle = rng.range(0, Math.PI * 2);
      const { wForest, wMeadow } = getFaceWeights(angle);
      if (wForest + wMeadow < 0.45) continue;
      const radius = rng.range(120, FINISH_RADIUS - 70);
      const x = Math.sin(angle) * radius;
      const z = Math.cos(angle) * radius;
      const y = sampleHeight(x, z);
      if (y < 12 || y > 175) continue;
      const n = sampleNormal(x, z);
      if (n.y < 0.8) continue;

      logs.push({
        x,
        y: y + 0.55,
        z,
        length: rng.range(7.0, 13.0),
        radius: rng.range(0.55, 0.9),
        rotationY: rng.range(0, Math.PI * 2),
      });
    }

    if (logs.length > 0) {
      const logGeom = new THREE.CylinderGeometry(1, 1, 1, 8);
      logGeom.rotateZ(Math.PI / 2);
      const logMat = new THREE.MeshStandardMaterial({ color: '#5c3c24', roughness: 0.92 });
      disposables.push(logGeom, logMat);
      const logIM = new THREE.InstancedMesh(logGeom, logMat, logs.length);
      logIM.castShadow = true;
      logIM.receiveShadow = true;
      const dummy = new THREE.Object3D();
      logs.forEach((lg, idx) => {
        dummy.position.set(lg.x, lg.y, lg.z);
        dummy.rotation.set(0, lg.rotationY, 0);
        dummy.scale.set(lg.length, lg.radius, lg.radius);
        dummy.updateMatrix();
        logIM.setMatrixAt(idx, dummy.matrix);
      });
      logIM.instanceMatrix.needsUpdate = true;
      group.add(logIM);
    }

    // Dramatic jagged granite cliff spires along the Cliff & Glacier faces
    const spireGeom = new THREE.ConeGeometry(1, 1, 5);
    spireGeom.translate(0, 0.45, 0);
    const spireMat = new THREE.MeshStandardMaterial({
      color: '#475569',
      roughness: 0.88,
      flatShading: true,
    });
    disposables.push(spireGeom, spireMat);
    const spireCount = 38;
    const spireIM = new THREE.InstancedMesh(spireGeom, spireMat, spireCount);
    spireIM.castShadow = true;
    spireIM.receiveShadow = true;
    const sDummy = new THREE.Object3D();
    let placed = 0;
    for (let aIdx = 0; aIdx < 300 && placed < spireCount; aIdx++) {
      const a = rng.range(0, Math.PI * 2);
      const { wCliff, wGlacier } = getFaceWeights(a);
      if (wCliff + wGlacier < 0.45) continue;
      const rad = rng.range(130, FINISH_RADIUS - 80);
      const sx = Math.sin(a) * rad;
      const sz = Math.cos(a) * rad;
      if (sampleTrailMask(sx, sz) > 0.25) continue;
      const sy = sampleHeight(sx, sz);
      if (sy < 20) continue;
      sDummy.position.set(sx, sy - 2.0, sz);
      sDummy.rotation.set(rng.range(-0.18, 0.18), rng.range(0, Math.PI), rng.range(-0.18, 0.18));
      sDummy.scale.set(rng.range(4.5, 9.5), rng.range(16, 34), rng.range(4.5, 9.5));
      sDummy.updateMatrix();
      spireIM.setMatrixAt(placed++, sDummy.matrix);
    }
    spireIM.count = placed;
    spireIM.instanceMatrix.needsUpdate = true;
    group.add(spireIM);
  }

  // --- Fluffy Multi-Puff Volumetric-Style Alpine Clouds (2 Layers, Gently Drifting) ---
  const cloudGroup = new THREE.Group();

  // Soft painted fluffy cloud puff texture (warm sunlit top, cool pale-blue shaded base)
  const cloudCanvas = document.createElement('canvas');
  cloudCanvas.width = 256;
  cloudCanvas.height = 256;
  const cctx = cloudCanvas.getContext('2d')!;
  const grad = cctx.createRadialGradient(128, 110, 18, 128, 128, 122);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.96)');
  grad.addColorStop(0.42, 'rgba(244, 249, 255, 0.78)');
  grad.addColorStop(0.72, 'rgba(216, 232, 248, 0.32)');
  grad.addColorStop(1.0, 'rgba(200, 222, 245, 0.0)');
  cctx.fillStyle = grad;
  cctx.fillRect(0, 0, 256, 256);

  const cloudTex = new THREE.CanvasTexture(cloudCanvas);
  cloudTex.colorSpace = THREE.SRGBColorSpace;

  const cloudSpriteMat = new THREE.SpriteMaterial({
    map: cloudTex,
    transparent: true,
    opacity: 0.76,
    depthWrite: false,
    fog: true,
  });
  const highCloudMat = new THREE.SpriteMaterial({
    map: cloudTex,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    fog: false,
  });
  disposables.push(cloudTex, cloudSpriteMat, highCloudMat);

  // Layer 1: 32 multi-puff cumulus cloud clusters drifting around the mountain flanks
  const clusterCount = 32;
  for (let i = 0; i < clusterCount; i++) {
    const a = (i / clusterCount) * Math.PI * 2 + rng.range(-0.14, 0.14);
    const cr = rng.range(430, 1020);
    const cy = rng.range(135, 230);
    const cx = Math.sin(a) * cr;
    const cz = Math.cos(a) * cr;

    const puffs = rng.int(4, 7);
    const clusterSpread = rng.range(48, 92);
    for (let p = 0; p < puffs; p++) {
      const sprite = new THREE.Sprite(cloudSpriteMat);
      const ox = rng.range(-clusterSpread, clusterSpread);
      const oy = rng.range(-10, 16);
      const oz = rng.range(-clusterSpread, clusterSpread);
      const w = rng.range(95, 185);
      const h = w * rng.range(0.42, 0.62);
      sprite.position.set(cx + ox, cy + oy, cz + oz);
      sprite.scale.set(w, h, 1);
      cloudGroup.add(sprite);
    }
  }

  // Layer 2: High-altitude wispy sky clouds overhead
  const highCount = 26;
  for (let i = 0; i < highCount; i++) {
    const a = (i / highCount) * Math.PI * 2 + rng.range(-0.2, 0.2);
    const cr = rng.range(380, 1550);
    const cy = rng.range(420, 560);
    const sprite = new THREE.Sprite(highCloudMat);
    const w = rng.range(240, 460);
    const h = w * rng.range(0.28, 0.42);
    sprite.position.set(Math.sin(a) * cr, cy, Math.cos(a) * cr);
    sprite.scale.set(w, h, 1);
    cloudGroup.add(sprite);
  }

  group.add(cloudGroup);

  // --- Elevated 360° Summit Launch Platform ---
  const platformGroup = new THREE.Group();
  const deckCenterY = PLATFORM_TOP_Y - PLATFORM_THICKNESS * 0.5;

  // Painted deck top texture (dark carbon asphalt + NASCAR yellow rim + 360° compass ticks)
  const deckCanvas = document.createElement('canvas');
  deckCanvas.width = 512;
  deckCanvas.height = 512;
  const dctx = deckCanvas.getContext('2d')!;
  dctx.fillStyle = '#141923';
  dctx.fillRect(0, 0, 512, 512);

  // Subtle concentric rings
  dctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  dctx.lineWidth = 3;
  for (const rad of [95, 165, 220]) {
    dctx.beginPath();
    dctx.arc(256, 256, rad, 0, Math.PI * 2);
    dctx.stroke();
  }

  // Yellow & black NASCAR caution edge around the 360° launch rim
  dctx.strokeStyle = '#facc15';
  dctx.lineWidth = 14;
  dctx.beginPath();
  dctx.arc(256, 256, 244, 0, Math.PI * 2);
  dctx.stroke();

  // Compass tick marks around outer edge
  dctx.strokeStyle = '#0f172a';
  dctx.lineWidth = 6;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    dctx.beginPath();
    dctx.moveTo(256 + Math.cos(a) * 236, 256 + Math.sin(a) * 236);
    dctx.lineTo(256 + Math.cos(a) * 252, 256 + Math.sin(a) * 252);
    dctx.stroke();
  }

  // Center medallion
  dctx.fillStyle = '#0b0f17';
  dctx.beginPath();
  dctx.arc(256, 256, 68, 0, Math.PI * 2);
  dctx.fill();
  dctx.strokeStyle = '#facc15';
  dctx.lineWidth = 4;
  dctx.stroke();
  dctx.fillStyle = '#f8fafc';
  dctx.font = 'italic 900 22px Outfit, sans-serif';
  dctx.textAlign = 'center';
  dctx.textBaseline = 'middle';
  dctx.fillText('PEAK', 256, 244);
  dctx.fillStyle = '#facc15';
  dctx.fillText('LAUNCH', 256, 268);

  const deckTex = new THREE.CanvasTexture(deckCanvas);
  deckTex.colorSpace = THREE.SRGBColorSpace;

  const deckGeom = new THREE.CylinderGeometry(
    PLATFORM_RADIUS,
    PLATFORM_RADIUS * 0.94,
    PLATFORM_THICKNESS,
    40
  );
  const deckSideMat = new THREE.MeshStandardMaterial({
    color: '#1e293b',
    roughness: 0.45,
    metalness: 0.65,
  });
  const deckTopMat = new THREE.MeshStandardMaterial({
    map: deckTex,
    roughness: 0.55,
    metalness: 0.25,
  });
  const deckMesh = new THREE.Mesh(deckGeom, [deckSideMat, deckTopMat, deckSideMat]);
  deckMesh.position.set(0, deckCenterY, 0);
  deckMesh.castShadow = true;
  deckMesh.receiveShadow = true;
  platformGroup.add(deckMesh);

  // Glowing yellow underside trim ring
  const rimGeom = new THREE.TorusGeometry(PLATFORM_RADIUS * 0.98, 0.22, 8, 48);
  rimGeom.rotateX(Math.PI / 2);
  const rimMat = new THREE.MeshStandardMaterial({
    color: '#facc15',
    emissive: '#facc15',
    emissiveIntensity: 0.35,
    roughness: 0.35,
  });
  const rimMesh = new THREE.Mesh(rimGeom, rimMat);
  rimMesh.position.set(0, PLATFORM_TOP_Y - PLATFORM_THICKNESS + 0.15, 0);
  platformGroup.add(rimMesh);

  // Central steel core column + 6 angled support legs anchored deep into the mountain peak
  const legMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    roughness: 0.5,
    metalness: 0.72,
  });
  const coreGeom = new THREE.CylinderGeometry(2.2, 3.0, 18, 12);
  const coreMesh = new THREE.Mesh(coreGeom, legMat);
  coreMesh.position.set(0, PLATFORM_TOP_Y - PLATFORM_THICKNESS - 8.5, 0);
  coreMesh.castShadow = true;
  coreMesh.receiveShadow = true;
  platformGroup.add(coreMesh);

  const legGeom = new THREE.CylinderGeometry(0.55, 0.85, 20, 8);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const lx = Math.sin(a) * (PLATFORM_RADIUS * 0.72);
    const lz = Math.cos(a) * (PLATFORM_RADIUS * 0.72);
    const leg = new THREE.Mesh(legGeom, legMat);
    leg.position.set(lx, PLATFORM_TOP_Y - PLATFORM_THICKNESS - 9.0, lz);
    leg.castShadow = true;
    leg.receiveShadow = true;
    platformGroup.add(leg);
  }

  group.add(platformGroup);
  disposables.push(deckTex, deckGeom, deckSideMat, deckTopMat, rimGeom, rimMat, legMat, coreGeom, legGeom);

  // --- Summit Center Starting Spot (all 4 balls start on the exact same center spot!) ---
  const startPositions: THREE.Vector3[] = [];
  const padGeom = new THREE.CylinderGeometry(2.2, 2.5, 0.26, 24);
  const padMat = new THREE.MeshStandardMaterial({
    color: '#0f172a',
    roughness: 0.35,
    metalness: 0.7,
  });
  disposables.push(padGeom, padMat);

  const centerPad = new THREE.Mesh(padGeom, padMat);
  centerPad.position.set(0, PLATFORM_TOP_Y + 0.08, 0);
  centerPad.receiveShadow = true;
  centerPad.castShadow = true;
  group.add(centerPad);

  for (let i = 0; i < 4; i++) {
    startPositions.push(new THREE.Vector3(0, PLATFORM_TOP_Y, 0));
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

  const archCount = 28;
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

  // --- Distant Foothills Ring (Strictly Below Peak Height) ---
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

  const numPeaks = 36;
  for (let i = 0; i < numPeaks; i++) {
    const angle = (i / numPeaks) * Math.PI * 2;
    const dist = rng.range(1580, 1980);
    const px = Math.cos(angle) * dist;
    const pz = Math.sin(angle) * dist;
    const h = rng.range(180, 265);
    const r = rng.range(320, 520);

    const pMesh = new THREE.Mesh(peakGeom, peakMat);
    pMesh.position.set(px, h * 0.45 - 30, pz);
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
    style,
    archetypeName,
    group,
    cloudGroup,
    terrainGeometry: geom,
    trees,
    rocks,
    logs,
    sampleHeight,
    sampleNormal,
    sampleTrailMask,
    startPositions,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
