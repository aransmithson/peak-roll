import { BallConfig, ChatMessage } from './types';

export interface RemoteSlot {
  id: number;
  name: string;
  isBot: boolean;
  clientId: string | null;
  ready: boolean;
  launched: boolean;
  launchAngle: number;
  config: BallConfig;
}

export interface RemoteRoomState {
  code: string;
  seed: number;
  phase: 'lobby' | 'aiming' | 'racing';
  hostClientId: string | null;
  slots: RemoteSlot[];
  chat: ChatMessage[];
}

export interface BallSnapshot {
  id: number;
  pos: [number, number, number];
  vel: [number, number, number];
}

export interface MultiplayerCallbacks {
  onWelcome: (clientId: string, slotId: number, state: RemoteRoomState) => void;
  onRoomState: (state: RemoteRoomState) => void;
  onChat: (message: ChatMessage) => void;
  onStartRace: (state: RemoteRoomState) => void;
  onNudge: (slotId: number, jitterSeed: number) => void;
  onRaceSnapshot: (balls: BallSnapshot[]) => void;
  onStatusChange: (status: 'connecting' | 'connected' | 'error' | 'disconnected', info?: string) => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private callbacks: MultiplayerCallbacks;
  public clientId: string;
  public roomCode = '';
  public mySlotId = -1;

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem('peakroll_client_id');
    } catch {}
    if (saved) {
      this.clientId = saved;
    } else {
      this.clientId =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `p-${Math.random().toString(36).slice(2, 10)}`;
      try {
        localStorage.setItem('peakroll_client_id', this.clientId);
      } catch {}
    }
  }

  public connect(roomCode: string, playerName: string): void {
    this.disconnect();
    const cleanCode = roomCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 10);
    if (!cleanCode) return;
    this.roomCode = cleanCode;
    this.callbacks.onStatusChange('connecting', cleanCode);

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/api/room/${encodeURIComponent(cleanCode)}/ws?clientId=${encodeURIComponent(this.clientId)}&name=${encodeURIComponent(playerName || 'Racer')}`;

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        this.callbacks.onStatusChange('connected', cleanCode);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'welcome') {
            this.mySlotId = msg.slotId;
            this.callbacks.onWelcome(msg.clientId, msg.slotId, msg.state);
          } else if (msg.type === 'room_state') {
            this.callbacks.onRoomState(msg.state);
          } else if (msg.type === 'chat') {
            this.callbacks.onChat(msg.message);
          } else if (msg.type === 'start_race') {
            this.callbacks.onStartRace(msg.state);
          } else if (msg.type === 'nudge') {
            this.callbacks.onNudge(msg.slotId, msg.jitterSeed);
          } else if (msg.type === 'race_snapshot') {
            this.callbacks.onRaceSnapshot(msg.balls || []);
          }
        } catch {
          // Ignore malformed frames
        }
      };

      ws.onerror = () => {
        this.callbacks.onStatusChange(
          'error',
          'Could not connect to multiplayer server. Run via Cloudflare / wrangler dev or play Single Player.'
        );
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          this.callbacks.onStatusChange('disconnected');
        }
      };
    } catch {
      this.callbacks.onStatusChange('error', 'WebSocket connection failed.');
    }
  }

  public send(payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public disconnect(): void {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.close();
    }
    this.mySlotId = -1;
    this.roomCode = '';
  }
}
