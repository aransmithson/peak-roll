/**
 * Rich procedural Web Audio engine for PEAK ROLL:
 * - Dynamic rolling surface rumble & alpine wind rush (speed + elevation reactive)
 * - Layered NASCAR start gate launch, steel/wood/rock collision impacts, pneumatic nudge pop
 * - Victory brass fanfare + crowd swell, caution DNF horn, and Pit Radio chat squelch
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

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
      this.masterGain.gain.value = 0.75;
      this.masterGain.connect(this.ctx.destination);
      this.buildNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private buildNoiseBuffer(ctx: AudioContext): void {
    const length = ctx.sampleRate * 3;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Pink-ish warm noise for realistic wind, snow crunch, and gravel rumble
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
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.75, this.ctx.currentTime, 0.04);
    }
    if (m) this.stopRaceLoops();
  }

  /** Start continuous speed-reactive rolling + wind loops when the race begins */
  public startRaceLoops(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.noiseBuffer || !this.masterGain) return;
    this.stopRaceLoops();

    // 1. Surface Rolling Rumble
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

    // 2. High-Speed Alpine Wind Rush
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

  /** Modulate rolling rumble and alpine wind dynamically every frame based on player ball speed & altitude */
  public updateRaceAudio(speedMps: number, altitude: number): void {
    if (this.muted || !this.ctx || !this.rollGain || !this.rollFilter || !this.windGain || !this.windFilter) {
      return;
    }
    const now = this.ctx.currentTime;
    const speedNorm = Math.min(1, speedMps / 42);

    // Higher altitude (snow) = crisper higher-freq crunch; lower altitude (meadow/rock) = deeper rumble
    const snowFactor = Math.max(0, Math.min(1, (altitude - 70) / 90));
    const rollFreq = 110 + speedNorm * 320 + snowFactor * 260;
    const rollVol = speedMps < 0.8 ? 0.0001 : Math.min(0.42, 0.04 + speedNorm * 0.38);

    this.rollFilter.frequency.setTargetAtTime(rollFreq, now, 0.06);
    this.rollGain.gain.setTargetAtTime(rollVol, now, 0.06);

    // Wind kicks in dramatically above ~14 m/s (~31 MPH)
    const windNorm = Math.max(0, Math.min(1, (speedMps - 10) / 36));
    const windFreq = 320 + windNorm * 950;
    const windVol = windNorm * windNorm * 0.34;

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

  /** Tactile mechanical UI click */
  playClick(pitch = 560): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 1.35, now + 0.045);

    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  /** Subtle Pit Radio chat beep */
  playChatPing(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    [880, 1175].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      const t = now + i * 0.045;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.055, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
      osc.connect(gain);
      gain.connect(this.masterGain!);
      osc.start(t);
      osc.stop(t + 0.075);
    });
  }

  /** NASCAR Green Flag starting gate launch roar */
  playLaunch(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    // 1. Deep punchy sub-bass kick
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(145, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.28);
    subGain.gain.setValueAtTime(0.35, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.34);

    // 2. Green flag high chime
    [523.25, 783.99, 1046.5].forEach((freq) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      g.gain.setValueAtTime(0.09, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
      osc.connect(g);
      g.connect(this.masterGain!);
      osc.start(now);
      osc.stop(now + 0.4);
    });

    // 3. Air-blast whoosh
    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.frequency.setValueAtTime(280, now);
      flt.frequency.exponentialRampToValueAtTime(1800, now + 0.32);
      flt.Q.value = 1.4;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.28, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
      n.connect(flt);
      flt.connect(ng);
      ng.connect(this.masterGain);
      n.start(now);
      n.stop(now + 0.45);
    }
  }

  /** Punchy pneumatic nudge pop to free a stuck ball */
  playNudge(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.14);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.19);

    if (this.noiseBuffer) {
      const n = ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const flt = ctx.createBiquadFilter();
      flt.type = 'highpass';
      flt.frequency.value = 900;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.18, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      n.connect(flt);
      flt.connect(ng);
      ng.connect(this.masterGain);
      n.start(now);
      n.stop(now + 0.14);
    }
  }

  /** Multi-layered ball-to-ball & obstacle impact sounds */
  playCollision(type: 'ball-ball' | 'ball-obstacle', intensity: number): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    if (now - this.lastImpactTime < 0.05) return;
    this.lastImpactTime = now;

    const power = Math.max(0.2, Math.min(1, intensity));

    if (type === 'ball-ball') {
      // Heavy billiard/steel clack: dual harmonics + crisp transient
      [520, 1180].forEach((baseFreq, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = idx === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(baseFreq + power * 240, now);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.42, now + 0.09);
        g.gain.setValueAtTime((idx === 0 ? 0.2 : 0.12) * power, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
        osc.connect(g);
        g.connect(this.masterGain!);
        osc.start(now);
        osc.stop(now + 0.11);
      });
    } else {
      // Deep woody/rocky body thud + filtered crunch
      const thud = ctx.createOscillator();
      const thudG = ctx.createGain();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(145 + power * 60, now);
      thud.frequency.exponentialRampToValueAtTime(42, now + 0.13);
      thudG.gain.setValueAtTime(0.26 * power, now);
      thudG.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      thud.connect(thudG);
      thudG.connect(this.masterGain);
      thud.start(now);
      thud.stop(now + 0.16);

      if (this.noiseBuffer) {
        const crack = ctx.createBufferSource();
        crack.buffer = this.noiseBuffer;
        const flt = ctx.createBiquadFilter();
        flt.type = 'bandpass';
        flt.frequency.value = 650 + power * 500;
        flt.Q.value = 1.2;
        const cg = ctx.createGain();
        cg.gain.setValueAtTime(0.22 * power, now);
        cg.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
        crack.connect(flt);
        flt.connect(cg);
        cg.connect(this.masterGain);
        crack.start(now);
        crack.stop(now + 0.1);
      }
    }
  }

  /** Victory Lane brass fanfare + crowd cheer swell */
  playFinish(isWinner: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    const notes = isWinner
      ? [523.25, 659.25, 783.99, 1046.5]
      : [440, 554.37, 659.25];

    notes.forEach((freq, i) => {
      const t = now + i * 0.095;
      const osc = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const flt = ctx.createBiquadFilter();
      const g = ctx.createGain();

      osc.type = 'sawtooth';
      osc2.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      osc2.frequency.setValueAtTime(freq * 1.003, t); // rich unison chorus

      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(2600, t);
      flt.frequency.exponentialRampToValueAtTime(900, t + 0.5);

      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.025);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);

      osc.connect(flt);
      osc2.connect(flt);
      flt.connect(g);
      g.connect(this.masterGain!);
      osc.start(t);
      osc2.start(t);
      osc.stop(t + 0.58);
      osc2.stop(t + 0.58);
    });

    // Subtle celebratory crowd roar swell for the winner
    if (isWinner && this.noiseBuffer) {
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

  /** Motorsport caution horn for DNF / Stopped */
  playDnf(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;

    [220, 165].forEach((freq, i) => {
      const t = now + i * 0.14;
      const osc = ctx.createOscillator();
      const flt = ctx.createBiquadFilter();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t);
      flt.type = 'lowpass';
      flt.frequency.value = 750;
      g.gain.setValueAtTime(0.09, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      osc.connect(flt);
      flt.connect(g);
      g.connect(this.masterGain!);
      osc.start(t);
      osc.stop(t + 0.2);
    });
  }
}
