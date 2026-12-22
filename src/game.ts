import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SoundEngine } from './audio';
import { BallSnapshot, MultiplayerClient, RemoteRoomState } from './multiplayer';
import { PhysicsWorld } from './physics';
import {
  FINISH_RADIUS,
  MountainData,
  ProgressCallback,
  START_RADIUS,
  generateMountain,
} from './terrain';
import {
  BALL_COLORS,
  BOT_NAMES,
  BallConfig,
  CameraMode,
  ChatMessage,
  GameMode,
  GamePhase,
  MountainStyle,
  PlayerState,
  ballSizeToRadius,
} from './types';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
}

export class BallRaceGame {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;

  private physics = new PhysicsWorld();
  public sound = new SoundEngine();
  public mp: MultiplayerClient;

  public mountain!: MountainData;
  public seed = 1042;
  public mountainStyle: MountainStyle = 'classic';
  public mode: GameMode = 'single';
  public phase: GamePhase = 'title';
  public cameraMode: CameraMode = 'p0';
  public raceTime = 0;
  public finishedCount = 0;
  public players: PlayerState[] = [];
  public activeAimPlayerIndex = 0;

  // Lobby Chat & Multiplayer State
  public playerName = (() => {
    try {
      return localStorage.getItem('peakroll_name') || 'Racer 1';
    } catch {
      return 'Racer 1';
    }
  })();
  public roomCode = '';
  public hostClientId: string | null = null;
  public mpStatus: 'idle' | 'connecting' | 'connected' | 'error' | 'disconnected' = 'idle';
  public mpError = '';
  public chatMessages: ChatMessage[] = [];

  private ballMeshes: THREE.Mesh[] = [];
  private ballLabels: THREE.Sprite[] = [];
  private aimArrows: THREE.Group[] = [];
  private particles: Particle[] = [];
  private particleGeom: THREE.SphereGeometry;
  private sunLight!: THREE.DirectionalLight;
  private sunTarget!: THREE.Object3D;

  private clock = new THREE.Clock();
  private physicsAccumulator = 0;
  private finishDelayTimer: number | null = null;
  private camTargetPos = new THREE.Vector3();
  private camTargetLook = new THREE.Vector3();
  private titleOrbitAngle = 0;
  private titleDemoTimer = 0;
  private titleDemoActive = false;
  private snapshotAccum = 0;
  private isAimDragging = false;
  private aimDragStartX = 0;
  private aimDragStartAngle = 0;
  private lastAngleNetSent = 0;

  private onStateChange: () => void;
  private onHudTick: () => void;
  private hudTickAccum = 0;

  constructor(
    canvas: HTMLCanvasElement,
    onStateChange: () => void,
    onHudTick: () => void
  ) {
    this.canvas = canvas;
    this.onStateChange = onStateChange;
    this.onHudTick = onHudTick;

    // Renderer
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    // Scene & Atmosphere
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#7db9e8');
    this.scene.fog = new THREE.FogExp2('#9bc9eb', 0.00034);

    // Camera
    this.camera = new THREE.PerspectiveCamera(
      55,
      window.innerWidth / window.innerHeight,
      0.5,
      5400
    );
    this.camera.position.set(820, 420, 820);

    // OrbitControls
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 1650;

    this.particleGeom = new THREE.SphereGeometry(0.24, 5, 5);

    this.mp = new MultiplayerClient({
      onWelcome: (_clientId, slotId, state) => {
        this.mpStatus = 'connected';
        this.mpError = '';
        this.roomCode = state.code;
        this.applyRemoteRoomState(state, slotId);
      },
      onRoomState: (state) => {
        this.applyRemoteRoomState(state, this.mp.mySlotId);
      },
      onChat: (msg) => {
        this.chatMessages.push(msg);
        if (this.chatMessages.length > 60) this.chatMessages = this.chatMessages.slice(-60);
        this.sound.playChatPing();
        this.onHudTick();
      },
      onStartRace: (state) => {
        this.applyRemoteRoomState(state, this.mp.mySlotId);
        this.startRace();
      },
      onNudge: () => {},
      onRaceSnapshot: (balls) => {
        if (!this.isHost() && this.phase === 'racing') {
          for (const b of balls) {
            this.physics.syncBallSnapshot(b.id, b.pos, b.vel);
          }
        }
      },
      onStatusChange: (status, info) => {
        this.mpStatus = status;
        if (status === 'error') {
          this.mpError = info || 'Connection error';
        }
        this.onStateChange();
      },
    });

    this.setupLightingAndSky();
    this.initDefaultPlayers();

    window.addEventListener('resize', this.handleResize);
    this.canvas.addEventListener('pointerdown', this.handleAimPointerDown);
    window.addEventListener('pointermove', this.handleAimPointerMove);
    window.addEventListener('pointerup', this.handleAimPointerUp);
    window.addEventListener('pointercancel', this.handleAimPointerUp);
  }

  private handleAimPointerDown = (e: PointerEvent): void => {
    if (this.phase !== 'aiming') return;
    const pid = this.mode === 'multi' ? this.mp.mySlotId : this.activeAimPlayerIndex;
    const p = this.players[pid];
    if (!p || p.isBot || p.launched) return;
    this.isAimDragging = true;
    this.aimDragStartX = e.clientX;
    this.aimDragStartAngle = p.launchAngle;
    this.canvas.style.cursor = 'grabbing';
  };

  private handleAimPointerMove = (e: PointerEvent): void => {
    if (!this.isAimDragging || this.phase !== 'aiming') return;
    const pid = this.mode === 'multi' ? this.mp.mySlotId : this.activeAimPlayerIndex;
    const dx = e.clientX - this.aimDragStartX;
    this.setLaunchAngle(pid, this.aimDragStartAngle - dx * 0.45);
  };

  private handleAimPointerUp = (): void => {
    if (!this.isAimDragging) return;
    this.isAimDragging = false;
    this.canvas.style.cursor = this.phase === 'aiming' ? 'grab' : '';
  };

  async init(onProgress?: ProgressCallback): Promise<void> {
    onProgress?.(10, 'Initializing Rapier 3D physics...');
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    await this.physics.init();
    await this.loadMountain(this.seed, onProgress);

    onProgress?.(100, 'Ready on summit!');
    await new Promise<void>((r) => requestAnimationFrame(() => r()));

    // Support direct ?room=CODE invite links
    const params = new URLSearchParams(window.location.search);
    const inviteRoom = params.get('room');
    if (inviteRoom) {
      this.joinMultiplayerRoom(inviteRoom);
    }

    this.animate();
  }

  public isHost(): boolean {
    if (this.mode === 'single') return true;
    return this.hostClientId === this.mp.clientId;
  }

  public getMyControlledSlotId(): number {
    if (this.mode === 'multi') return this.mp.mySlotId;
    return this.players.findIndex((p) => !p.isBot);
  }

  public setPlayerName(name: string): void {
    const clean = name.trim().slice(0, 18) || 'Racer 1';
    this.playerName = clean;
    try {
      localStorage.setItem('peakroll_name', clean);
    } catch {}
  }

  // --- Title Screen Entry Modes ---

  public startSinglePlayer(): void {
    this.titleDemoActive = false;
    this.mp.disconnect();
    this.mode = 'single';
    this.roomCode = '';
    this.mpStatus = 'idle';
    this.mpError = '';
    this.sound.playClick(600);
    this.initDefaultPlayers();
    this.players[0].name = this.playerName;
    this.chatMessages = [
      {
        id: 'sys-1',
        sender: 'Mountain Control',
        color: '#38bdf8',
        text: 'Single Player Lobby ready! Customize your ball (±50% size & weight) and press Ready Up.',
        system: true,
        timestamp: Date.now(),
      },
    ];
    this.phase = 'lobby';
    this.rebuildBallMeshes();
    this.rebuildAimArrows();
    this.resetCameraForPhase();
    this.onStateChange();
  }

  public createMultiplayerRoom(): void {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    this.joinMultiplayerRoom(code);
  }

  public joinMultiplayerRoom(code: string): void {
    const clean = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 10);
    if (!clean) return;
    this.titleDemoActive = false;
    this.sound.playClick(620);
    this.mode = 'multi';
    this.roomCode = clean;
    this.mpError = '';
    this.mpStatus = 'connecting';
    this.mp.connect(clean, this.playerName);
    this.onStateChange();
  }

  public returnToTitle(): void {
    this.sound.stopRaceLoops();
    this.mp.disconnect();
    this.mode = 'single';
    this.roomCode = '';
    this.mpStatus = 'idle';
    this.mpError = '';
    this.phase = 'title';
    this.sound.playClick(420);
    this.aimArrows.forEach((a) => (a.visible = false));
    this.startTitleAttractRun();
    this.onStateChange();
  }

  private applyRemoteRoomState(state: RemoteRoomState, mySlotId: number): void {
    this.roomCode = state.code;
    this.hostClientId = state.hostClientId;
    this.chatMessages = [...state.chat];

    const seedChanged = state.seed !== this.seed;
    const prevPhase = this.phase;

    this.players = state.slots.map((s) => {
      const existing = this.players[s.id];
      return {
        id: s.id,
        name: s.name,
        isBot: s.isBot,
        clientId: s.clientId,
        ready: s.ready,
        launched: s.launched,
        launchAngle: s.launchAngle,
        config: { ...s.config },
        status: existing && state.phase === 'racing' ? existing.status : 'waiting',
        finishTime: existing && state.phase === 'racing' ? existing.finishTime : null,
        dnfTime: existing && state.phase === 'racing' ? existing.dnfTime : null,
        dnfReason: existing && state.phase === 'racing' ? existing.dnfReason : null,
        maxSpeed: existing && state.phase === 'racing' ? existing.maxSpeed : 0,
        currentSpeed: existing && state.phase === 'racing' ? existing.currentSpeed : 0,
        progress: existing && state.phase === 'racing' ? existing.progress : 0,
        distanceToFinish:
          existing && state.phase === 'racing' ? existing.distanceToFinish : FINISH_RADIUS,
        stuckTimer: existing && state.phase === 'racing' ? existing.stuckTimer : 0,
        nudgesLeft: existing && state.phase === 'racing' ? existing.nudgesLeft : 3,
        nudgeCooldown: existing && state.phase === 'racing' ? existing.nudgeCooldown : 0,
        finishRank: existing && state.phase === 'racing' ? existing.finishRank : null,
      };
    });

    if (seedChanged) {
      void this.loadMountain(state.seed);
    } else {
      this.rebuildBallMeshes();
      this.rebuildAimArrows();
    }

    if (state.phase !== 'racing' || prevPhase !== 'finished') {
      this.phase = state.phase;
    }

    if (this.phase === 'aiming') {
      this.activeAimPlayerIndex = mySlotId >= 0 ? mySlotId : 0;
      this.updateAimArrowTransforms();
      if (prevPhase !== 'aiming') {
        this.focusCameraOnAim(this.activeAimPlayerIndex);
      }
    } else if (this.phase === 'lobby' && prevPhase !== 'lobby') {
      this.resetCameraForPhase();
    }

    this.onStateChange();
  }

  public sendChat(text: string): void {
    const clean = text.trim().slice(0, 220);
    if (!clean) return;

    if (this.mode === 'multi') {
      this.mp.send({ type: 'chat', text: clean });
      return;
    }

    const p0 = this.players[0];
    this.chatMessages.push({
      id: `local-${Date.now()}-${Math.random()}`,
      sender: p0 ? p0.name : this.playerName,
      color: p0 ? p0.config.color : '#ef4444',
      text: clean,
      timestamp: Date.now(),
    });
    if (this.chatMessages.length > 60) this.chatMessages = this.chatMessages.slice(-60);
    this.sound.playClick(640);
    this.onHudTick();
  }

  // --- Scene & Sky ---

  private setupLightingAndSky(): void {
    const skyGeom = new THREE.SphereGeometry(4200, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color('#1d4ed8') },
        midColor: { value: new THREE.Color('#60a5fa') },
        bottomColor: { value: new THREE.Color('#e0f2fe') },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 midColor;
        uniform vec3 bottomColor;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          vec3 col = mix(bottomColor, midColor, smoothstep(-0.05, 0.25, h));
          col = mix(col, topColor, smoothstep(0.25, 0.78, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.scene.add(new THREE.Mesh(skyGeom, skyMat));

    const hemi = new THREE.HemisphereLight('#dff2ff', '#4b5e46', 0.85);
    this.scene.add(hemi);

    // Ball-following directional sun shadow frustum keeps shadows razor-sharp across a 2.2km mountain!
    this.sunTarget = new THREE.Object3D();
    this.sunTarget.position.set(0, 300, 0);
    this.scene.add(this.sunTarget);

    const sun = new THREE.DirectionalLight('#fff7e6', 2.0);
    sun.position.set(220, 560, -140);
    sun.target = this.sunTarget;
    sun.castShadow = true;
    sun.shadow.mapSize.width = 2048;
    sun.shadow.mapSize.height = 2048;
    sun.shadow.camera.near = 20;
    sun.shadow.camera.far = 950;
    const d = 175;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);
    this.sunLight = sun;

    const rim = new THREE.DirectionalLight('#93c5fd', 0.45);
    rim.position.set(-420, 280, 460);
    this.scene.add(rim);
  }

  private initDefaultPlayers(): void {
    const defaultConfigs: BallConfig[] = [
      { color: BALL_COLORS[0].hex, weight: 100, size: 100 },
      { color: BALL_COLORS[1].hex, weight: 135, size: 120 },
      { color: BALL_COLORS[2].hex, weight: 70, size: 80 },
      { color: BALL_COLORS[3].hex, weight: 115, size: 105 },
    ];

    this.players = [0, 1, 2, 3].map((id) => {
      const isBot = id !== 0;
      return {
        id,
        name: isBot ? BOT_NAMES[id] : this.playerName,
        isBot,
        clientId: null,
        ready: isBot,
        launched: false,
        launchAngle: (id * 90 + 45) % 360,
        config: { ...defaultConfigs[id] },
        status: 'waiting',
        finishTime: null,
        dnfTime: null,
        dnfReason: null,
        maxSpeed: 0,
        currentSpeed: 0,
        progress: 0,
        distanceToFinish: FINISH_RADIUS,
        stuckTimer: 0,
        nudgesLeft: 3,
        nudgeCooldown: 0,
        finishRank: null,
      };
    });
  }

  public toggleMountainStyle(): void {
    this.mountainStyle = this.mountainStyle === 'classic' ? 'complex' : 'classic';
    this.sound.playClick(this.mountainStyle === 'complex' ? 680 : 480);
    void this.loadMountain(this.seed);
  }

  public async loadMountain(seed: number, onProgress?: ProgressCallback): Promise<void> {
    this.seed = seed;
    if (this.mountain) {
      this.scene.remove(this.mountain.group);
      this.mountain.dispose();
    }

    this.mountain = await generateMountain(seed, this.mountainStyle, onProgress);
    this.scene.add(this.mountain.group);
    if (onProgress) {
      onProgress(93, 'Building 3D terrain colliders...');
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
    this.physics.buildMountain(this.mountain);

    this.rebuildBallMeshes();
    this.rebuildAimArrows();
    if (this.phase === 'title') {
      this.startTitleAttractRun();
    } else {
      this.resetCameraForPhase();
    }
    this.onStateChange();
  }

  /** Launches a live background physics run on the title screen with chase-cam following ball #1 */
  private startTitleAttractRun(): void {
    this.titleDemoActive = true;
    this.titleDemoTimer = 0;
    const takenAngles: number[] = [];
    this.players.forEach((p, idx) => {
      const a = this.chooseBotLaunchAngle(idx, takenAngles);
      p.launchAngle = a;
      takenAngles.push(a);
    });
    this.aimArrows.forEach((a) => (a.visible = false));
    this.physics.spawnAndLaunchBalls(this.players, this.mountain.startPositions);
  }

  public generateNewMountain(): void {
    const nextSeed = Math.floor(Math.random() * 899999) + 100000;
    this.sound.playClick(460);
    if (this.mode === 'multi') {
      if (this.isHost()) {
        this.mp.send({ type: 'new_mountain', seed: nextSeed });
      }
      return;
    }
    this.returnToLobby(false);
    void this.loadMountain(nextSeed);
  }

  private createBallTexture(colorHex: string, label: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = colorHex;
    ctx.fillRect(0, 0, 512, 256);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.fillRect(0, 108, 512, 40);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.fillRect(0, 102, 512, 6);
    ctx.fillRect(0, 148, 512, 6);

    for (const cx of [128, 384]) {
      ctx.beginPath();
      ctx.arc(cx, 128, 36, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '800 32px Outfit, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx, 130);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createLabelSprite(text: string, colorHex: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 72;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
    ctx.beginPath();
    ctx.roundRect(12, 10, 232, 52, 26);
    ctx.fill();

    ctx.lineWidth = 4;
    ctx.strokeStyle = colorHex;
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 28px Outfit, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 37);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(4.8, 1.35, 1);
    sprite.renderOrder = 10;
    return sprite;
  }

  public rebuildBallMeshes(): void {
    for (const m of this.ballMeshes) {
      this.scene.remove(m);
      m.geometry.dispose();
      const mat = m.material as THREE.MeshStandardMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    for (const s of this.ballLabels) {
      this.scene.remove(s);
      const mat = s.material as THREE.SpriteMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    this.ballMeshes = [];
    this.ballLabels = [];

    this.players.forEach((p, idx) => {
      const radius = ballSizeToRadius(p.config.size);
      const geom = new THREE.SphereGeometry(radius, 28, 20);
      const tex = this.createBallTexture(p.config.color, `P${idx + 1}`);
      const weightNorm = (p.config.weight - 50) / 100;
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.28,
        metalness: 0.16 + weightNorm * 0.36,
      });

      const mesh = new THREE.Mesh(geom, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;

      const startPos = this.mountain.startPositions[idx];
      if (this.phase === 'lobby') {
        // Fan out balls neatly on the platform during lobby customization so all 4 are visible
        const a = (idx / 4) * Math.PI * 2 + Math.PI / 4;
        const bx = Math.sin(a) * 5.2;
        const bz = Math.cos(a) * 5.2;
        mesh.position.set(bx, startPos.y + radius + 0.25, bz);
        this.scene.add(mesh);
        this.ballMeshes.push(mesh);

        const label = this.createLabelSprite(p.name, p.config.color);
        label.position.set(bx, startPos.y + radius + 2.4, bz);
        this.scene.add(label);
        this.ballLabels.push(label);
      } else {
        mesh.position.set(startPos.x, startPos.y + radius + 0.25, startPos.z);
        this.scene.add(mesh);
        this.ballMeshes.push(mesh);

        const label = this.createLabelSprite(p.name, p.config.color);
        label.position.set(startPos.x, startPos.y + radius + 2.4, startPos.z);
        this.scene.add(label);
        this.ballLabels.push(label);
      }
    });
  }

  private rebuildAimArrows(): void {
    for (const g of this.aimArrows) {
      this.scene.remove(g);
    }
    this.aimArrows = [];

    this.players.forEach((p, idx) => {
      const arrowGroup = new THREE.Group();

      const shaftGeom = new THREE.CylinderGeometry(0.18, 0.24, 9.5, 10);
      shaftGeom.rotateX(Math.PI / 2);
      shaftGeom.translate(0, 0, 5.2);

      const headGeom = new THREE.ConeGeometry(0.68, 2.2, 12);
      headGeom.rotateX(Math.PI / 2);
      headGeom.translate(0, 0, 10.6);

      const mat = new THREE.MeshStandardMaterial({
        color: p.config.color,
        emissive: p.config.color,
        emissiveIntensity: 0.45,
        roughness: 0.3,
        transparent: true,
        opacity: 0.95,
      });

      arrowGroup.add(new THREE.Mesh(shaftGeom, mat));
      arrowGroup.add(new THREE.Mesh(headGeom, mat));

      const startPos = this.mountain.startPositions[idx];
      arrowGroup.position.set(startPos.x, startPos.y + 1.2, startPos.z);
      arrowGroup.visible = this.phase === 'aiming';

      this.scene.add(arrowGroup);
      this.aimArrows.push(arrowGroup);
    });

    this.updateAimArrowTransforms();
  }

  public updateAimArrowTransforms(): void {
    const focusIdx =
      this.mode === 'multi' ? this.mp.mySlotId : this.activeAimPlayerIndex;

    this.players.forEach((p, idx) => {
      const arrow = this.aimArrows[idx];
      if (!arrow) return;
      arrow.visible = this.phase === 'aiming';
      const rad = (p.launchAngle * Math.PI) / 180;
      arrow.rotation.set(0.18, rad, 0);

      const isFocused = idx === focusIdx;
      const scale = isFocused ? 1.18 : 0.86;
      arrow.scale.setScalar(scale);
      arrow.children.forEach((child) => {
        const m = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
        m.color.set(p.config.color);
        m.emissive.set(isFocused && p.launched ? '#22c55e' : p.config.color);
        m.emissiveIntensity = isFocused ? 0.68 : 0.14;
        m.transparent = true;
        // Fade other players' direction arrows so your own aim arrow stands out cleanly
        m.opacity = isFocused ? 0.96 : 0.22;
        m.depthWrite = isFocused;
      });
    });
  }

  // --- Player Configuration & Lobby Actions ---

  public toggleBot(playerId: number): void {
    if (this.phase !== 'lobby' || this.mode === 'multi') return;
    const p = this.players[playerId];
    if (!p) return;

    const humanCount = this.players.filter((pl) => !pl.isBot).length;
    if (!p.isBot && humanCount <= 1) return;

    p.isBot = !p.isBot;
    p.name = p.isBot ? BOT_NAMES[playerId] : `Player ${playerId + 1}`;
    p.ready = p.isBot;
    this.sound.playClick(540);
    this.rebuildBallMeshes();
    this.onStateChange();
  }

  public updateBallConfig(
    playerId: number,
    patch: Partial<BallConfig>,
    rerenderUi = true
  ): void {
    if (this.phase !== 'lobby') return;
    if (this.mode === 'multi' && playerId !== this.mp.mySlotId) return;

    const p = this.players[playerId];
    if (!p) return;
    p.config = { ...p.config, ...patch };
    this.rebuildBallMeshes();
    this.rebuildAimArrows();

    if (this.mode === 'multi') {
      this.mp.send({ type: 'update_config', config: p.config });
    }
    if (rerenderUi) this.onStateChange();
  }

  public toggleReady(playerId: number): void {
    if (this.phase !== 'lobby') return;
    if (this.mode === 'multi') {
      if (playerId !== this.mp.mySlotId) return;
      this.sound.playClick(680);
      this.mp.send({ type: 'toggle_ready' });
      return;
    }

    const p = this.players[playerId];
    if (!p || p.isBot) return;
    p.ready = !p.ready;
    this.sound.playClick(p.ready ? 680 : 420);

    if (this.players.every((pl) => pl.ready)) {
      this.enterAimingPhase();
    } else {
      this.onStateChange();
    }
  }

  // --- Aiming & Launch Phase ---

  private enterAimingPhase(): void {
    this.phase = 'aiming';
    this.raceTime = 0;
    this.finishedCount = 0;
    this.finishDelayTimer = null;

    const takenBotAngles: number[] = [];
    this.players.forEach((p, idx) => {
      p.launched = false;
      p.status = 'waiting';
      p.finishTime = null;
      p.dnfTime = null;
      p.dnfReason = null;
      p.maxSpeed = 0;
      p.currentSpeed = 0;
      p.progress = 0;
      p.distanceToFinish = FINISH_RADIUS;
      p.stuckTimer = 0;
      p.nudgesLeft = 3;
      p.nudgeCooldown = 0;
      p.finishRank = null;

      if (p.isBot) {
        const angle = this.chooseBotLaunchAngle(idx, takenBotAngles);
        p.launchAngle = angle;
        takenBotAngles.push(angle);
        p.launched = true;
      } else {
        const sp = this.mountain.startPositions[idx];
        const outDeg = ((Math.atan2(sp.x, sp.z) * 180) / Math.PI + 360) % 360;
        p.launchAngle = Math.round(outDeg);
      }
    });

    const firstHuman = this.players.findIndex((p) => !p.isBot);
    this.activeAimPlayerIndex = firstHuman >= 0 ? firstHuman : 0;

    this.rebuildBallMeshes();
    this.rebuildAimArrows();
    this.resetCameraForPhase();
    this.onStateChange();
  }

  private chooseBotLaunchAngle(playerIdx: number, takenAngles: number[]): number {
    const start = this.mountain.startPositions[playerIdx];
    let bestAngle = (playerIdx * 90 + 45) % 360;
    let bestScore = -Infinity;

    // Each bot favors its own radial sector around the 360° peak & avoids clumping with other bots
    const preferredBase = (playerIdx * 90 + Math.floor(Math.random() * 60)) % 360;

    const angularDist = (a: number, b: number): number => {
      const diff = Math.abs(a - b) % 360;
      return diff > 180 ? 360 - diff : diff;
    };

    for (let deg = 0; deg < 360; deg += 6) {
      // Skip directions too close to another bot's chosen heading
      if (takenAngles.some((t) => angularDist(deg, t) < 65)) continue;

      const rad = (deg * Math.PI) / 180;
      const dx = Math.sin(rad);
      const dz = Math.cos(rad);
      const s1x = start.x + dx * 280;
      const s1z = start.z + dz * 280;
      const s2x = start.x + dx * 600;
      const s2z = start.z + dz * 600;
      const drop = start.y - this.mountain.sampleHeight(s1x, s1z);
      const trailBonus =
        (this.mountain.sampleTrailMask(s1x, s1z) + this.mountain.sampleTrailMask(s2x, s2z)) * 28.0;
      // Gentle sector preference so bots naturally fan out around the full 360° peak
      const sectorBonus = Math.cos((angularDist(deg, preferredBase) * Math.PI) / 180) * 26.0;
      const jitter = (Math.random() - 0.5) * 18.0;
      const score = drop + trailBonus + sectorBonus + jitter;
      if (score > bestScore) {
        bestScore = score;
        bestAngle = deg;
      }
    }
    return bestAngle;
  }

  public setLaunchAngle(playerId: number, angleDeg: number): void {
    if (this.phase !== 'aiming') return;
    if (this.mode === 'multi' && playerId !== this.mp.mySlotId) return;
    const p = this.players[playerId];
    if (!p || p.launched) return;
    p.launchAngle = ((Math.round(angleDeg) % 360) + 360) % 360;
    this.updateAimArrowTransforms();
    this.focusCameraOnAim(playerId);
    if (this.mode === 'multi') {
      const now = performance.now();
      if (now - this.lastAngleNetSent > 75) {
        this.lastAngleNetSent = now;
        this.mp.send({ type: 'set_angle', angle: p.launchAngle });
      }
    }
    this.onHudTick();
  }

  private focusCameraOnAim(playerId: number): void {
    const p = this.players[playerId];
    const startPos = this.mountain.startPositions[playerId];
    if (!p || !startPos) return;
    const rad = (p.launchAngle * Math.PI) / 180;
    const dx = Math.sin(rad);
    const dz = Math.cos(rad);
    this.camera.position.set(startPos.x - dx * 22, startPos.y + 16, startPos.z - dz * 22);
    this.controls.target.set(startPos.x + dx * 44, startPos.y - 24, startPos.z + dz * 44);
    this.controls.update();
  }

  public pressLaunch(playerId: number): void {
    if (this.phase !== 'aiming') return;
    const p = this.players[playerId];
    if (!p || p.launched) return;

    if (this.mode === 'multi') {
      if (playerId !== this.mp.mySlotId) return;
      this.sound.playClick(740);
      this.mp.send({ type: 'press_launch', angle: p.launchAngle });
      return;
    }

    p.launched = true;
    this.sound.playClick(740);

    const nextHuman = this.players.findIndex((pl) => !pl.isBot && !pl.launched);
    if (nextHuman >= 0) {
      this.activeAimPlayerIndex = nextHuman;
      this.updateAimArrowTransforms();
      this.focusCameraOnAim(nextHuman);
      this.onStateChange();
    } else if (this.players.every((pl) => pl.launched)) {
      this.startRace();
    }
  }

  // --- Racing Phase & Nudge ---

  private startRace(): void {
    this.phase = 'racing';
    this.raceTime = 0;
    this.finishedCount = 0;
    this.finishDelayTimer = null;
    this.snapshotAccum = 0;

    // Always lock the camera onto our own ball!
    const mySlot = this.getMyControlledSlotId();
    this.cameraMode = mySlot >= 0 ? (`p${mySlot}` as CameraMode) : 'p0';

    for (const p of this.players) {
      p.status = 'racing';
      p.stuckTimer = 0;
      p.nudgesLeft = 3;
      p.nudgeCooldown = 0;
      p.finishTime = null;
      p.dnfTime = null;
      p.dnfReason = null;
      p.finishRank = null;
      p.progress = 0;
      p.distanceToFinish = FINISH_RADIUS;
      p.maxSpeed = 0;
      p.currentSpeed = 0;
    }

    this.aimArrows.forEach((a) => (a.visible = false));
    this.physics.spawnAndLaunchBalls(this.players, this.mountain.startPositions);
    this.sound.playLaunch();
    this.sound.startRaceLoops();
    this.onStateChange();
  }

  /** Triggered when a player presses Nudge to free their stuck/slow ball */
  public requestNudge(playerId?: number): void {
    if (this.phase !== 'racing') return;
    const pid = playerId !== undefined ? playerId : this.getStuckHumanPlayerId();
    if (pid < 0) return;

    const p = this.players[pid];
    if (!p || p.status !== 'racing' || p.nudgesLeft <= 0 || p.nudgeCooldown > 0) return;

    const jitterSeed = Math.random() * 1000;
    if (this.mode === 'multi') {
      if (pid !== this.mp.mySlotId) return;
      this.mp.send({ type: 'nudge', jitterSeed });
    } else {
      this.applyNudgePhysics(pid, jitterSeed);
    }
  }

  public getStuckHumanPlayerId(): number {
    if (this.phase !== 'racing' || this.raceTime < 1.2) return -1;
    if (this.mode === 'multi') {
      const p = this.players[this.mp.mySlotId];
      if (p && p.status === 'racing' && p.currentSpeed < 2.2 && p.nudgesLeft > 0) {
        return p.id;
      }
      return -1;
    }
    const stuckHuman = this.players.find(
      (p) => !p.isBot && p.status === 'racing' && p.currentSpeed < 2.2 && p.nudgesLeft > 0
    );
    return stuckHuman ? stuckHuman.id : -1;
  }

  private applyNudgePhysics(playerId: number, jitterSeed: number): void {
    const p = this.players[playerId];
    if (!p || p.status !== 'racing' || p.nudgesLeft <= 0) return;

    const pos = this.physics.nudgeBall(playerId, jitterSeed);
    if (!pos) return;

    p.nudgesLeft--;
    p.nudgeCooldown = 1.5;
    p.stuckTimer = 0;
    this.sound.playNudge();
    this.spawnBurst(pos, '#38bdf8', 14, 10);
    this.onHudTick();
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode;
    this.sound.playClick(580);
    this.onStateChange();
  }

  public forceFinishRace(): void {
    if (this.phase !== 'racing') return;
    this.sound.stopRaceLoops();
    for (const p of this.players) {
      if (p.status === 'racing') {
        p.status = 'dnf';
        p.dnfTime = this.raceTime;
        p.dnfReason = 'Race Ended';
      }
    }
    this.phase = 'finished';
    this.onStateChange();
  }

  public raceAgainSameMountain(): void {
    this.sound.playClick(520);
    if (this.mode === 'multi') {
      if (this.isHost()) this.mp.send({ type: 'race_again' });
      return;
    }
    this.enterAimingPhase();
  }

  public returnToLobby(playSfx = true): void {
    this.sound.stopRaceLoops();
    if (playSfx) this.sound.playClick(440);
    if (this.mode === 'multi') {
      if (this.isHost()) this.mp.send({ type: 'back_lobby' });
      return;
    }

    this.phase = 'lobby';
    this.raceTime = 0;
    this.finishedCount = 0;
    this.finishDelayTimer = null;
    for (const p of this.players) {
      p.ready = p.isBot;
      p.launched = false;
      p.status = 'waiting';
      p.finishTime = null;
      p.dnfTime = null;
      p.dnfReason = null;
      p.finishRank = null;
      p.progress = 0;
      p.currentSpeed = 0;
      p.maxSpeed = 0;
      p.nudgesLeft = 3;
      p.nudgeCooldown = 0;
    }
    this.rebuildBallMeshes();
    this.rebuildAimArrows();
    this.resetCameraForPhase();
    this.onStateChange();
  }

  private resetCameraForPhase(): void {
    if (this.phase === 'title') {
      this.camera.position.set(820, 420, 820);
      this.controls.target.set(0, 145, 0);
      this.controls.update();
    } else if (this.phase === 'lobby') {
      this.camera.position.set(30, 326, 30);
      this.controls.target.set(0, 308, 0);
      this.controls.update();
    } else if (this.phase === 'aiming') {
      this.focusCameraOnAim(this.activeAimPlayerIndex);
    }
  }

  // --- Particles ---

  private spawnBurst(pos: THREE.Vector3, colorHex: string, count: number, speed = 8): void {
    const mat = new THREE.MeshBasicMaterial({ color: colorHex });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(this.particleGeom, mat);
      m.position.copy(pos);
      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * speed * 1.4,
        Math.random() * speed + 2.5,
        (Math.random() - 0.5) * speed * 1.4
      );
      this.scene.add(m);
      this.particles.push({ mesh: m, vel, life: 0, maxLife: 0.45 + Math.random() * 0.45 });
    }
  }

  private updateParticles(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        this.scene.remove(pt.mesh);
        this.particles.splice(i, 1);
        continue;
      }
      pt.vel.y -= 18 * dt;
      pt.mesh.position.addScaledVector(pt.vel, dt);
      const s = 1 - pt.life / pt.maxLife;
      pt.mesh.scale.setScalar(s);
    }
  }

  // --- Main Loop ---

  private stepRaceSimulation(dt: number): void {
    this.raceTime += dt;

    const collisionEvents = this.physics.step(dt);
    for (const ev of collisionEvents) {
      this.sound.playCollision(ev.type, ev.intensity);
      this.spawnBurst(
        ev.position,
        ev.type === 'ball-ball' ? '#fde047' : '#e2e8f0',
        ev.type === 'ball-ball' ? 8 : 5,
        6 + ev.intensity * 8
      );
    }

    let activeRacers = 0;
    const snapshots: BallSnapshot[] = [];

    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      if (p.nudgeCooldown > 0) p.nudgeCooldown = Math.max(0, p.nudgeCooldown - dt);

      const tr = this.physics.getBallTransform(p.id);
      if (!tr) continue;

      const mesh = this.ballMeshes[i];
      const label = this.ballLabels[i];
      const radius = ballSizeToRadius(p.config.size);

      mesh.position.copy(tr.position);
      mesh.quaternion.copy(tr.quaternion);
      label.position.set(tr.position.x, tr.position.y + radius + 2.1, tr.position.z);

      snapshots.push({
        id: p.id,
        pos: [tr.position.x, tr.position.y, tr.position.z],
        vel: [tr.velocity.x, tr.velocity.y, tr.velocity.z],
      });

      if (p.status !== 'racing') continue;

      const speed = tr.velocity.length();
      p.currentSpeed = speed;
      if (speed > p.maxSpeed) p.maxSpeed = speed;
      const radialDist = Math.hypot(tr.position.x, tr.position.z);
      p.distanceToFinish = Math.max(0, Math.round(FINISH_RADIUS - radialDist));
      p.progress = Math.max(
        0,
        Math.min(1, (radialDist - START_RADIUS) / (FINISH_RADIUS - START_RADIUS))
      );

      // 1. Check 360° Finish Ring Crossing
      if (radialDist >= FINISH_RADIUS) {
        this.finishedCount++;
        p.status = 'finished';
        p.finishTime = this.raceTime;
        p.finishRank = this.finishedCount;
        p.progress = 1;
        p.distanceToFinish = 0;
        this.sound.playFinish(p.finishRank === 1);
        this.spawnBurst(tr.position, p.config.color, 20, 14);
        this.spawnBurst(tr.position, '#fbbf24', 14, 15);
        this.onStateChange();
        continue;
      }

      // 2. Check Out-of-Bounds
      if (tr.position.y < -35 || radialDist > 1120) {
        p.status = 'dnf';
        p.dnfTime = this.raceTime;
        p.dnfReason = 'Off Mountain';
        this.sound.playDnf();
        this.onStateChange();
        continue;
      }

      // 3. Check Stopped / Trapped
      if (this.raceTime > 1.5) {
        if (speed < 0.75) {
          if (p.isBot) {
            // Only count the 10-second DNF timer for stuck bots once all other non-stuck players have finished
            const allOthersDone = this.players.every(
              (other) =>
                other.id === p.id ||
                other.status !== 'racing' ||
                (other.isBot && other.currentSpeed < 0.75)
            );
            if (allOthersDone) {
              p.stuckTimer += dt;
              if (p.stuckTimer >= 10.0) {
                p.status = 'dnf';
                p.dnfTime = this.raceTime;
                p.dnfReason = 'Stopped / Trapped';
                this.sound.playDnf();
                this.onStateChange();
                continue;
              }
            }
          } else {
            p.stuckTimer += dt;
            if (p.stuckTimer >= 3.5) {
              p.status = 'dnf';
              p.dnfTime = this.raceTime;
              p.dnfReason = 'Stopped / Trapped';
              this.sound.playDnf();
              this.onStateChange();
              continue;
            }
          }
        } else {
          p.stuckTimer = Math.max(0, p.stuckTimer - dt * 2.5);
        }
      }

      activeRacers++;
    }

    // Host broadcasts 10Hz snapshot in multiplayer to keep all clients synced
    if (this.mode === 'multi' && this.isHost()) {
      this.snapshotAccum += dt;
      if (this.snapshotAccum >= 0.1) {
        this.snapshotAccum = 0;
        this.mp.send({ type: 'race_snapshot', balls: snapshots });
      }
    }

    if (activeRacers === 0 && this.finishDelayTimer === null) {
      this.finishDelayTimer = 1.1;
    }

    if (this.finishDelayTimer !== null) {
      this.finishDelayTimer -= dt;
      if (this.finishDelayTimer <= 0) {
        this.phase = 'finished';
        this.finishDelayTimer = null;
        this.sound.stopRaceLoops();
        this.onStateChange();
      }
    }

    // Update continuous rolling + wind loops based on our own ball's live speed & elevation
    const mySlot = this.getMyControlledSlotId();
    const myMesh = this.ballMeshes[mySlot >= 0 ? mySlot : 0];
    const myPlayer = this.players[mySlot >= 0 ? mySlot : 0];
    if (myMesh && myPlayer && myPlayer.status === 'racing') {
      this.sound.updateRaceAudio(myPlayer.currentSpeed, myMesh.position.y);
    } else {
      this.sound.updateRaceAudio(0, 0);
    }
  }

  private updateCamera(dt: number): void {
    // Disable OrbitControls during aiming so dragging directly rotates your 360° launch direction
    const shouldOrbit = this.phase === 'lobby' || this.phase === 'finished';
    if (this.controls.enabled !== shouldOrbit) {
      this.controls.enabled = shouldOrbit;
      this.canvas.style.cursor = this.phase === 'aiming' ? 'grab' : '';
    }

    if (this.phase === 'title') {
      // Live chase-cam following the hero attract-mode ball rolling down the mountain!
      const ballMesh = this.ballMeshes[0];
      if (ballMesh) {
        const pos = ballMesh.position;
        const r = Math.hypot(pos.x, pos.z);
        let rx = 0;
        let rz = 1;
        if (r > 0.5) {
          rx = pos.x / r;
          rz = pos.z / r;
        } else {
          const rad = (this.players[0].launchAngle * Math.PI) / 180;
          rx = Math.sin(rad);
          rz = Math.cos(rad);
        }

        // Slightly offset to the right so the ball & mountain look heroic beside the left menu
        const sideX = -rz * 5.5;
        const sideZ = rx * 5.5;
        this.camTargetPos.set(pos.x - rx * 21 + sideX, pos.y + 12.5, pos.z - rz * 21 + sideZ);
        this.camTargetLook.set(pos.x + rx * 18, pos.y - 3.5, pos.z + rz * 18);

        const lerpAlpha = 1 - Math.exp(-5.0 * dt);
        this.camera.position.lerp(this.camTargetPos, lerpAlpha);
        this.controls.target.lerp(this.camTargetLook, lerpAlpha * 1.2);

        this.sunTarget.position.copy(pos);
        this.sunLight.position.set(pos.x + 220, pos.y + 340, pos.z - 140);
      }
      this.controls.update();
      return;
    }

    if (this.phase === 'racing') {
      if (this.cameraMode === 'overhead') {
        // Dynamically frame all 4 balls in one high overhead helicopter view
        let minX = Infinity,
          maxX = -Infinity,
          minZ = Infinity,
          maxZ = -Infinity,
          sumY = 0;
        let count = 0;
        for (let i = 0; i < this.ballMeshes.length; i++) {
          const pos = this.ballMeshes[i].position;
          if (pos.x < minX) minX = pos.x;
          if (pos.x > maxX) maxX = pos.x;
          if (pos.z < minZ) minZ = pos.z;
          if (pos.z > maxZ) maxZ = pos.z;
          sumY += pos.y;
          count++;
        }
        const cx = count > 0 ? (minX + maxX) * 0.5 : 0;
        const cz = count > 0 ? (minZ + maxZ) * 0.5 : 0;
        const cy = count > 0 ? sumY / count : 150;
        const span = Math.max(maxX - minX, maxZ - minZ, 40);
        const altitude = Math.max(210, span * 1.18 + 110);

        this.camTargetPos.set(cx, cy + altitude, cz + altitude * 0.14);
        this.camTargetLook.set(cx, cy, cz);

        const lerpAlpha = 1 - Math.exp(-3.8 * dt);
        this.camera.position.lerp(this.camTargetPos, lerpAlpha);
        this.controls.target.lerp(this.camTargetLook, lerpAlpha * 1.2);

        // Keep sun shadow centered on the pack
        this.sunTarget.position.set(cx, cy, cz);
        this.sunLight.position.set(cx + 220, cy + 420, cz - 140);
      } else {
        // Chase view on selected ball (defaults to our own ball)
        const parsed = Number(this.cameraMode.slice(1));
        const targetIdx = Number.isFinite(parsed) && parsed >= 0 && parsed < 4 ? parsed : 0;
        const ballMesh = this.ballMeshes[targetIdx];
        if (ballMesh) {
          const pos = ballMesh.position;
          const r = Math.hypot(pos.x, pos.z);
          let rx = 0;
          let rz = 1;
          if (r > 0.5) {
            rx = pos.x / r;
            rz = pos.z / r;
          } else {
            const rad = (this.players[targetIdx].launchAngle * Math.PI) / 180;
            rx = Math.sin(rad);
            rz = Math.cos(rad);
          }

          this.camTargetPos.set(pos.x - rx * 23, pos.y + 14.5, pos.z - rz * 23);
          this.camTargetLook.set(pos.x + rx * 16, pos.y - 4.0, pos.z + rz * 16);

          const lerpAlpha = 1 - Math.exp(-5.4 * dt);
          this.camera.position.lerp(this.camTargetPos, lerpAlpha);
          this.controls.target.lerp(this.camTargetLook, lerpAlpha * 1.25);

          // Move directional sun shadow box with followed ball for crisp shadows
          this.sunTarget.position.copy(pos);
          this.sunLight.position.set(pos.x + 220, pos.y + 340, pos.z - 140);
        }
      }

      // Scale ball markers dynamically so all 4 balls are super clear in overhead view
      for (let i = 0; i < this.ballLabels.length; i++) {
        const label = this.ballLabels[i];
        const mesh = this.ballMeshes[i];
        if (!label || !mesh) continue;
        if (this.cameraMode === 'overhead') {
          const distToCam = this.camera.position.distanceTo(mesh.position);
          const s = Math.max(1.2, distToCam * 0.052);
          label.scale.set(4.8 * s, 1.35 * s, 1);
          label.position.set(mesh.position.x, mesh.position.y + 6 + s * 2.2, mesh.position.z);
        } else {
          const radius = ballSizeToRadius(this.players[i].config.size);
          label.scale.set(4.8, 1.35, 1);
          label.position.set(mesh.position.x, mesh.position.y + radius + 2.1, mesh.position.z);
        }
      }
    } else {
      // Reset marker scale outside racing
      for (let i = 0; i < this.ballLabels.length; i++) {
        this.ballLabels[i]?.scale.set(4.8, 1.35, 1);
      }
      // Keep shadow box crisp around the summit during lobby & aiming
      this.sunTarget.position.set(0, 300, 0);
      this.sunLight.position.set(220, 620, -140);
    }

    this.controls.update();
  }

  private animate = (): void => {
    requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);

    if (this.phase === 'title' && this.titleDemoActive) {
      const fixedStep = 1 / 60;
      this.physicsAccumulator += dt;
      while (this.physicsAccumulator >= fixedStep) {
        this.physics.step(fixedStep);
        this.titleDemoTimer += fixedStep;
        this.physicsAccumulator -= fixedStep;
      }
      let heroDist = 0;
      let heroSpeed = 0;
      for (let i = 0; i < this.players.length; i++) {
        const tr = this.physics.getBallTransform(this.players[i].id);
        if (!tr) continue;
        this.ballMeshes[i]?.position.copy(tr.position);
        this.ballMeshes[i]?.quaternion.copy(tr.quaternion);
        if (this.ballLabels[i]) this.ballLabels[i].visible = false;
        if (i === 0) {
          heroDist = Math.hypot(tr.position.x, tr.position.z);
          heroSpeed = tr.velocity.length();
        }
      }
      // Restart attract run smoothly once hero ball reaches the base or stalls
      if (
        heroDist >= FINISH_RADIUS + 20 ||
        this.titleDemoTimer > 42 ||
        (this.titleDemoTimer > 4 && heroSpeed < 0.7)
      ) {
        this.startTitleAttractRun();
      }
    } else if (this.phase === 'racing') {
      for (let i = 0; i < this.ballLabels.length; i++) {
        if (this.ballLabels[i]) this.ballLabels[i].visible = true;
      }
      const fixedStep = 1 / 60;
      this.physicsAccumulator += dt;
      while (this.physicsAccumulator >= fixedStep) {
        this.stepRaceSimulation(fixedStep);
        this.physicsAccumulator -= fixedStep;
      }

      this.hudTickAccum += dt;
      if (this.hudTickAccum >= 0.05) {
        this.hudTickAccum = 0;
        this.onHudTick();
      }
    } else {
      for (let i = 0; i < this.ballLabels.length; i++) {
        if (this.ballLabels[i]) this.ballLabels[i].visible = true;
      }
    }

    if (this.mountain?.cloudGroup) {
      this.mountain.cloudGroup.rotation.y += dt * 0.008;
    }

    this.updateParticles(dt);
    this.updateCamera(dt);
    this.renderer.render(this.scene, this.camera);
  };

  private handleResize = (): void => {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  };
}
