/**
 * Seeded PRNG (Mulberry32) and deterministic 2D Value/Gradient Noise utilities
 * for procedural mountain generation.
 */
export class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }
}

export class Noise2D {
  private perm: Uint8Array;
  private gradX: Float32Array;
  private gradY: Float32Array;

  constructor(seed: number) {
    const rng = new SeededRandom(seed);
    this.perm = new Uint8Array(512);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
    }

    this.gradX = new Float32Array(256);
    this.gradY = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const angle = rng.next() * Math.PI * 2;
      this.gradX[i] = Math.cos(angle);
      this.gradY[i] = Math.sin(angle);
    }
  }

  private fade(t: number): number {
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  private lerp(a: number, b: number, t: number): number {
    return a + t * (b - a);
  }

  /** Returns roughly [-1, 1] */
  noise(x: number, y: number): number {
    const X = Math.floor(x) & 255;
    const Y = Math.floor(y) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);

    const u = this.fade(xf);
    const v = this.fade(yf);

    const aa = this.perm[this.perm[X] + Y];
    const ab = this.perm[this.perm[X] + Y + 1];
    const ba = this.perm[this.perm[X + 1] + Y];
    const bb = this.perm[this.perm[X + 1] + Y + 1];

    const dotAA = this.gradX[aa] * xf + this.gradY[aa] * yf;
    const dotBA = this.gradX[ba] * (xf - 1) + this.gradY[ba] * yf;
    const dotAB = this.gradX[ab] * xf + this.gradY[ab] * (yf - 1);
    const dotBB = this.gradX[bb] * (xf - 1) + this.gradY[bb] * (yf - 1);

    const x1 = this.lerp(dotAA, dotBA, u);
    const x2 = this.lerp(dotAB, dotBB, u);
    return this.lerp(x1, x2, v);
  }

  /** Fractal Brownian Motion in [-1, 1] */
  fbm(x: number, y: number, octaves = 4, lacunarity = 2.0, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let maxAmp = 0;
    for (let i = 0; i < octaves; i++) {
      sum += this.noise(x * freq, y * freq) * amp;
      maxAmp += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / maxAmp;
  }

  /** Ridged multifractal noise in [0, 1] — great for alpine ridges & cliffs */
  ridged(x: number, y: number, octaves = 4, lacunarity = 2.1, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let maxAmp = 0;
    for (let i = 0; i < octaves; i++) {
      const n = 1.0 - Math.abs(this.noise(x * freq, y * freq));
      sum += n * n * amp;
      maxAmp += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / maxAmp;
  }

  /**
   * 2D Worley / Cellular noise returning { f1, edge } where:
   * - f1 is distance to nearest cell feature point (~0..1.2)
   * - edge is (f2 - f1), crisp 0 along tectonic ridge seams & cliff faults
   */
  worley(x: number, y: number): { f1: number; edge: number } {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    let f1 = 10.0;
    let f2 = 10.0;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = ix + dx;
        const cy = iy + dy;
        const h1 = this.perm[(this.perm[cx & 255] + (cy & 255)) & 255];
        const h2 = this.perm[(h1 + 137) & 255];
        const px = cx + h1 / 255.0;
        const py = cy + h2 / 255.0;
        const dist = Math.hypot(px - x, py - y);
        if (dist < f1) {
          f2 = f1;
          f1 = dist;
        } else if (dist < f2) {
          f2 = dist;
        }
      }
    }
    return { f1, edge: f2 - f1 };
  }
}
