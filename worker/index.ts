import { DurableObject } from 'cloudflare:workers';

export interface Env {
  GAME_ROOMS: DurableObjectNamespace<GameRoomDO>;
}

interface BallConfig {
  color: string;
  weight: number;
  size: number;
}

interface RoomSlot {
  id: number;
  name: string;
  isBot: boolean;
  clientId: string | null;
  ready: boolean;
  launched: boolean;
  launchAngle: number;
  config: BallConfig;
}

interface ChatMessage {
  id: string;
  sender: string;
  color: string;
  text: string;
  system?: boolean;
  timestamp: number;
}

interface RoomState {
  code: string;
  seed: number;
  phase: 'lobby' | 'aiming' | 'racing';
  hostClientId: string | null;
  slots: RoomSlot[];
  chat: ChatMessage[];
}

const DEFAULT_COLORS = ['#ef4444', '#3b82f6', '#10b981', '#f59e0b'];
const BOT_NAMES = ['AlpineBot', 'Avalanche', 'BoulderAI', 'CragRunner'];

function createDefaultSlots(): RoomSlot[] {
  const presets: BallConfig[] = [
    { color: DEFAULT_COLORS[0], weight: 100, size: 100 },
    { color: DEFAULT_COLORS[1], weight: 130, size: 120 },
    { color: DEFAULT_COLORS[2], weight: 75, size: 80 },
    { color: DEFAULT_COLORS[3], weight: 115, size: 105 },
  ];
  return [0, 1, 2, 3].map((id) => ({
    id,
    name: BOT_NAMES[id],
    isBot: true,
    clientId: null,
    ready: true,
    launched: false,
    launchAngle: (id * 90 + 45) % 360,
    config: { ...presets[id] },
  }));
}

export class GameRoomDO extends DurableObject<Env> {
  private stateData: RoomState | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  private async ensureState(code: string): Promise<RoomState> {
    if (this.stateData) return this.stateData;
    const saved = await this.ctx.storage.get<RoomState>('room');
    if (saved) {
      this.stateData = saved;
      return saved;
    }
    const fresh: RoomState = {
      code,
      seed: Math.floor(Math.random() * 899999) + 100000,
      phase: 'lobby',
      hostClientId: null,
      slots: createDefaultSlots(),
      chat: [
        {
          id: crypto.randomUUID(),
          sender: 'Mountain Control',
          color: '#38bdf8',
          text: `Welcome to Room ${code}! Customize your ball and press Ready Up.`,
          system: true,
          timestamp: Date.now(),
        },
      ],
    };
    this.stateData = fresh;
    await this.ctx.storage.put('room', fresh);
    return fresh;
  }

  private async persist(): Promise<void> {
    if (this.stateData) {
      await this.ctx.storage.put('room', this.stateData);
    }
  }

  private broadcast(payload: unknown, exclude?: WebSocket): void {
    const raw = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(raw);
      } catch {
        // Ignore broken sockets; close handler will clean up
      }
    }
  }

  private addChat(sender: string, color: string, text: string, system = false): ChatMessage {
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      sender,
      color,
      text: text.slice(0, 220),
      system,
      timestamp: Date.now(),
    };
    if (this.stateData) {
      this.stateData.chat.push(msg);
      if (this.stateData.chat.length > 60) {
        this.stateData.chat = this.stateData.chat.slice(-60);
      }
    }
    return msg;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const upgradeHeader = request.headers.get('Upgrade');
    if (upgradeHeader?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }

    const code = (url.searchParams.get('code') || 'ROOM').toUpperCase().slice(0, 8);
    const clientId = url.searchParams.get('clientId') || crypto.randomUUID();
    const rawName = (url.searchParams.get('name') || 'Racer').trim().slice(0, 18);
    const playerName = rawName || 'Racer';

    const state = await this.ensureState(code);

    // Check if client already owns a slot, otherwise assign first bot slot
    let slot = state.slots.find((s) => s.clientId === clientId);
    if (!slot) {
      slot = state.slots.find((s) => s.isBot);
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ clientId, slotId: slot ? slot.id : -1, name: playerName });

    if (slot) {
      slot.isBot = false;
      slot.clientId = clientId;
      slot.name = playerName;
      slot.ready = false;
      slot.launched = false;
      if (!state.hostClientId) {
        state.hostClientId = clientId;
      }
      this.addChat('System', slot.config.color, `${playerName} joined the lobby!`, true);
      await this.persist();
    } else {
      this.addChat('System', '#94a3b8', `${playerName} joined as spectator (room full).`, true);
      await this.persist();
    }

    // Send initial welcome + full room state
    server.send(
      JSON.stringify({
        type: 'welcome',
        clientId,
        slotId: slot ? slot.id : -1,
        state,
      })
    );
    this.broadcast({ type: 'room_state', state }, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    const att = (ws.deserializeAttachment() || {}) as {
      clientId?: string;
      slotId?: number;
      name?: string;
    };
    const clientId = att.clientId;
    if (!clientId) return;

    const state = await this.ensureState('ROOM');
    const slot = state.slots.find((s) => s.clientId === clientId);

    let data: Record<string, unknown>;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }

    const msgType = String(data.type || '');

    if (msgType === 'chat') {
      const text = String(data.text || '').trim();
      if (!text) return;
      const sender = slot ? slot.name : att.name || 'Spectator';
      const color = slot ? slot.config.color : '#94a3b8';
      const chatMsg = this.addChat(sender, color, text, false);
      await this.persist();
      this.broadcast({ type: 'chat', message: chatMsg });
      return;
    }

    if (msgType === 'update_config' && slot && state.phase === 'lobby') {
      const cfg = (data.config || {}) as Partial<BallConfig>;
      if (typeof cfg.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(cfg.color)) {
        slot.config.color = cfg.color;
      }
      if (typeof cfg.weight === 'number') {
        slot.config.weight = Math.max(50, Math.min(150, Math.round(cfg.weight)));
      }
      if (typeof cfg.size === 'number') {
        slot.config.size = Math.max(50, Math.min(150, Math.round(cfg.size)));
      }
      await this.persist();
      this.broadcast({ type: 'room_state', state });
      return;
    }

    if (msgType === 'toggle_ready' && slot && state.phase === 'lobby') {
      slot.ready = !slot.ready;
      const humans = state.slots.filter((s) => !s.isBot);
      if (humans.length > 0 && humans.every((s) => s.ready)) {
        state.phase = 'aiming';
        state.slots.forEach((s) => {
          s.launched = s.isBot;
          if (s.isBot) {
            s.launchAngle = (s.id * 90 + Math.floor(Math.random() * 70) + 10) % 360;
          } else {
            s.launchAngle = (s.id * 90 + 45) % 360;
          }
        });
        this.addChat('System', '#22c55e', 'All players ready! Choose your 360° launch angle.', true);
      }
      await this.persist();
      this.broadcast({ type: 'room_state', state });
      return;
    }

    if (msgType === 'set_angle' && slot && state.phase === 'aiming' && !slot.launched) {
      const ang = Number(data.angle);
      if (Number.isFinite(ang)) {
        slot.launchAngle = ((Math.round(ang) % 360) + 360) % 360;
        await this.persist();
        this.broadcast({ type: 'room_state', state });
      }
      return;
    }

    if (msgType === 'press_launch' && slot && state.phase === 'aiming' && !slot.launched) {
      const ang = Number(data.angle);
      if (Number.isFinite(ang)) {
        slot.launchAngle = ((Math.round(ang) % 360) + 360) % 360;
      }
      slot.launched = true;
      const allLaunched = state.slots.every((s) => s.launched);
      if (allLaunched) {
        state.phase = 'racing';
        this.addChat('System', '#fbbf24', '🚀 ALL BALLS LAUNCHED!', true);
        await this.persist();
        this.broadcast({ type: 'start_race', state });
      } else {
        await this.persist();
        this.broadcast({ type: 'room_state', state });
      }
      return;
    }

    if (msgType === 'nudge' && state.phase === 'racing') {
      const slotId = slot ? slot.id : -1;
      if (slotId >= 0) {
        this.broadcast({
          type: 'nudge',
          slotId,
          jitterSeed: Number(data.jitterSeed) || Math.random() * 1000,
        });
      }
      return;
    }

    if (msgType === 'race_snapshot' && state.phase === 'racing' && clientId === state.hostClientId) {
      this.broadcast({ type: 'race_snapshot', balls: data.balls }, ws);
      return;
    }

    if (msgType === 'new_mountain' && clientId === state.hostClientId) {
      state.seed = Number(data.seed) || Math.floor(Math.random() * 899999) + 100000;
      state.phase = 'lobby';
      state.slots.forEach((s) => {
        s.ready = s.isBot;
        s.launched = false;
      });
      this.addChat('System', '#38bdf8', `Host generated Mountain #${state.seed}.`, true);
      await this.persist();
      this.broadcast({ type: 'room_state', state });
      return;
    }

    if (msgType === 'race_again' && clientId === state.hostClientId) {
      state.phase = 'aiming';
      state.slots.forEach((s) => {
        s.launched = s.isBot;
        if (s.isBot) s.launchAngle = (s.id * 90 + Math.floor(Math.random() * 70) + 10) % 360;
      });
      await this.persist();
      this.broadcast({ type: 'room_state', state });
      return;
    }

    if (msgType === 'back_lobby' && clientId === state.hostClientId) {
      state.phase = 'lobby';
      state.slots.forEach((s) => {
        s.ready = s.isBot;
        s.launched = false;
      });
      await this.persist();
      this.broadcast({ type: 'room_state', state });
      return;
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleDisconnect(ws);
  }

  private async handleDisconnect(ws: WebSocket): Promise<void> {
    const att = (ws.deserializeAttachment() || {}) as { clientId?: string; name?: string };
    if (!att.clientId || !this.stateData) return;

    const state = this.stateData;
    const slot = state.slots.find((s) => s.clientId === att.clientId);
    if (slot) {
      const leftName = slot.name;
      slot.isBot = true;
      slot.clientId = null;
      slot.name = BOT_NAMES[slot.id];
      slot.ready = true;
      slot.launched = state.phase !== 'lobby';
      this.addChat('System', '#94a3b8', `${leftName} left the lobby (replaced by ${slot.name}).`, true);
    }

    if (state.hostClientId === att.clientId) {
      const nextHuman = state.slots.find((s) => !s.isBot && s.clientId);
      state.hostClientId = nextHuman ? nextHuman.clientId : null;
    }

    await this.persist();
    this.broadcast({ type: 'room_state', state });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return Response.json({ ok: true, service: 'peak-roll' });
    }

    // WebSocket route: /api/room/:code/ws
    const roomMatch = url.pathname.match(/^\/api\/room\/([A-Za-z0-9_-]{2,12})\/ws$/);
    if (roomMatch) {
      const code = roomMatch[1].toUpperCase();
      const stub = env.GAME_ROOMS.getByName(code);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', code);
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    return Response.json({ ok: true, service: 'peak-roll-rooms' });
  },
};
