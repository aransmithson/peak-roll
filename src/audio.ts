/**
 * Hybrid Sample + Procedural Web Audio engine for PEAK BALLZ:
 * - Preloads real studio-recorded CC0 foley samples (/sfx/*.ogg) for impacts, UI, launch, win & DNF
 * - Randomizes sample variations & pitch slightly so repeated collisions feel organic
 * - Combines with continuous speed- & altitude-reactive alpine rolling rumble + wind rush
 */
const SFX_FILES: Record<string, string> = {
  ball_hit_0: '/sfx/ball_hit_0.ogg',
  ball_hit_1: '/sfx/ball_hit_1.ogg',
  ball_hit_2: '/sfx/ball_hit_2.ogg',
  obstacle_hit_0: '/sfx/obstacle_hit_0.ogg',
  obstacle_hit_1: '/sfx/obstacle_hit_1.ogg',
  obstacle_hit_2: '/sfx/obstacle_hit_2.ogg',
  obstacle_hit_3: '/sfx/obstacle_hit_3.ogg',
  click: '/sfx/click.ogg',
  chat: '/sfx/chat.ogg',
  launch: '/sfx/launch.ogg',
  win: '/sfx/win.ogg',
  finish: '/sfx/finish.ogg',
  dnf: '/sfx/dnf.ogg',
};

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private sampleBuffers: Map<string, AudioBuffer> = new Map();
  private samplesLoading = false;

  // Continuous race loops (rolling rumble + alpine wind)
  private rollSource: AudioBufferSourceNode | null = null;
  private rollFilter: BiquadFilterNode | null = null;
  private rollGain: GainNode | null = null;

  private windSource: AudioBufferSourceNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  public muted = false;
  private lastImpactTime = 0;

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.8;
      this.masterGain.connect(this.ctx.destination);
      this.buildNoiseBuffer(this.ctx);
      this.preloadSamples(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private preloadSamples(ctx: AudioContext): void {
    if (this.samplesLoading) return;
    this.samplesLoading = true;
    for (const [key, url] of Object.entries(SFX_FILES)) {
      fetch(url)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((ab) => (ab ? ctx.decodeAudioData(ab) : null))
        .then((decoded) => {
          if (decoded) this.sampleBuffers.set(key, decoded);
        })
        .catch(() => {
          // Ignore individual sample load errors; procedural fallback handles playback
        });
    }
  }

  private playSample(key: string, volume = 0.65, rate = 1.0): boolean {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return false;
    const buf = this.sampleBuffers.get(key);
    if (!buf) return false;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;

    const gain = ctx.createGain();
    gain.gain.value = volume;

    src.connect(gain);
    gain.connect(this.masterGain);
    src.start();
    return true;
  }

  private buildNoiseBuffer(ctx: AudioContext): void {
    const length = ctx.sampleRate * 3;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.08;
      b6 = white * 0.115926;
    }
    this.noiseBuffer = buffer;
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.04);
    }
    if (m) this.stopRaceLoops();
  }

  public startRaceLoops(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer || !this.masterGain) return;
    this.stopRaceLoops();

    const rollSrc = ctx.createBufferSource();
    rollSrc.buffer = this.noiseBuffer;
    rollSrc.loop = true;

    const rollFlt = ctx.createBiquadFilter();
    rollFlt.type = 'bandpass';
    rollFlt.frequency.value = 180;
    rollFlt.Q.value = 0.9;

    const rollG = ctx.createGain();
    rollG.gain.value = 0.0001;

    rollSrc.connect(rollFlt);
    rollFlt.connect(rollG);
    rollG.connect(this.masterGain);
    rollSrc.start();

    this.rollSource = rollSrc;
    this.rollFilter = rollFlt;
    this.rollGain = rollG;

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;

    const windFlt = ctx.createBiquadFilter();
    windFlt.type = 'bandpass';
    windFlt.frequency.value = 420;
    windFlt.Q.value = 2.4;

    const windG = ctx.createGain();
    windG.gain.value = 0.0001;

    windSrc.connect(windFlt);
    windFlt.connect(windG);
    windG.connect(this.masterGain);
    windSrc.start();

    this.windSource = windSrc;
    this.windFilter = windFlt;
    this.windGain = windG;
  }

  public updateRaceAudio(speedMps: number, altitude: number): void {
    if (this.muted || !this.ctx || !this.rollGain || !this.rollFilter || !this.windGain || !this.windFilter) {
      return;
    }
    const now = this.ctx.currentTime;
    const speedNorm = Math.min(1, speedMps / 42);

    const snowFactor = Math.max(0, Math.min(1, (altitude - 110) / 140));
    const rollFreq = 110 + speedNorm * 320 + snowFactor * 260;
    const rollVol = speedMps < 0.8 ? 0.0001 : Math.min(0.4, 0.04 + speedNorm * 0.36);

    this.rollFilter.frequency.setTargetAtTime(rollFreq, now, 0.06);
    this.rollGain.gain.setTargetAtTime(rollVol, now, 0.06);

    const windNorm = Math.max(0, Math.min(1, (speedMps - 10) / 36));
    const windFreq = 320 + windNorm * 950;
    const windVol = windNorm * windNorm * 0.32;

    this.windFilter.frequency.setTargetAtTime(windFreq, now, 0.08);
    this.windGain.gain.setTargetAtTime(Math.max(0.0001, windVol), now, 0.08);
  }

  public stopRaceLoops(): void {
    if (this.rollSource) {
      try {
        this.rollSource.stop();
        this.rollSource.disconnect();
      } catch {}
      this.rollSource = null;
    }
    if (this.windSource) {
      try {
        this.windSource.stop();
        this.windSource.disconnect();
      } catch {}
      this.windSource = null;
    }
    this.rollFilter = null;
    this.rollGain = null;
    this.windFilter = null;
    this.windGain = null;
  }

  playClick(pitch = 560): void {
    const rate = 0.88 + ((pitch - 400) / 400) * 0.3;
    if (this.playSample('click', 0.45, Math.max(0.75, Math.min(1.35, rate)))) return;

    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.35, now + 0.045);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  playChatPing(): void {
    if (this.playSample('chat', 0.38, 1.05)) return;
    this.playClick(760);
  }

  playLaunch(): void {
    this.playSample('launch', 0.65, 1.0);

    // Layer punchy sub-bass kick & air blast underneath the launch sample
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.26);
    subGain.gain.setValueAtTime(0.32, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.32);
  }

  playNudge(): void {
    this.playClick(720);
  }

  playCollision(type: 'ball-ball' | 'ball-obstacle', intensity: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastImpactTime < 0.05) return;
    this.lastImpactTime = now;

    const power = Math.max(0.22, Math.min(1, intensity));
    const jitter = 0.88 + Math.random() * 0.26;

    if (type === 'ball-ball') {
      const idx = Math.floor(Math.random() * 3);
      if (this.playSample(`ball_hit_${idx}`, 0.3 + power * 0.6, jitter)) return;
    } else {
      const idx = Math.floor(Math.random() * 4);
      if (this.playSample(`obstacle_hit_${idx}`, 0.32 + power * 0.62, jitter)) return;
    }
  }

  playFinish(isWinner: boolean): void {
    this.playSample(isWinner ? 'win' : 'finish', isWinner ? 0.72 : 0.52, 1.0);

    // Add celebratory crowd roar swell for the winner
    const ctx = this.ensureContext();
    if (isWinner && ctx && this.noiseBuffer && this.masterGain) {
      const now = ctx.currentTime;
      const crowd = ctx.createBufferSource();
      crowd.buffer = this.noiseBuffer;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.frequency.value = 950;
      flt.Q.value = 0.7;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.001, now);
      cg.gain.linearRampToValueAtTime(0.18, now + 0.35);
      cg.gain.exponentialRampToValueAtTime(0.001, now + 1.8);
      crowd.connect(flt);
      flt.connect(cg);
      cg.connect(this.masterGain);
      crowd.start(now);
      crowd.stop(now + 1.9);
    }
  }

  playDnf(): void {
    this.playSample('dnf', 0.55, 0.95);
  }
}
