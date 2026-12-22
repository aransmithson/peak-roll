export type GamePhase = 'title' | 'lobby' | 'aiming' | 'racing' | 'finished';

export type GameMode = 'single' | 'multi';

export type MountainStyle = 'classic' | 'complex';

export interface LogInstanceData {
  x: number;
  y: number;
  z: number;
  length: number;
  radius: number;
  rotationY: number;
}

export interface ChatMessage {
  id: string;
  sender: string;
  color: string;
  text: string;
  system?: boolean;
  timestamp: number;
}

export type PlayerStatus = 'waiting' | 'racing' | 'finished' | 'dnf';

export type CameraMode = 'overhead' | 'p0' | 'p1' | 'p2' | 'p3';

export interface BallConfig {
  color: string;
  weight: number; // 50 to 150 (% of base weight, i.e. -50% to +50%)
  size: number;   // 50 to 150 (% of base size, i.e. -50% to +50%)
}

export interface PlayerState {
  id: number;
  name: string;
  isBot: boolean;
  ready: boolean;
  launched: boolean;
  launchAngle: number; // compass degrees 0..359 around the 360° peak
  config: BallConfig;
  status: PlayerStatus;
  finishTime: number | null; // seconds
  dnfTime: number | null;    // seconds
  dnfReason: string | null;
  maxSpeed: number;          // m/s
  currentSpeed: number;      // m/s
  progress: number;          // 0 to 1
  distanceToFinish: number;  // meters remaining to finish ring
  stuckTimer: number;        // seconds below speed threshold
  nudgesLeft: number;        // max 3 nudges per race to escape traps
  nudgeCooldown: number;     // seconds until next nudge allowed
  finishRank: number | null; // 1-based rank
  clientId?: string | null;  // multiplayer owner id
}

export interface TreeInstanceData {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotationY: number;
  trunkRadius: number;
  trunkHeight: number;
  snowy: boolean;
}

export interface RockInstanceData {
  x: number;
  y: number;
  z: number;
  radius: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  rotX: number;
  rotY: number;
  rotZ: number;
}

export const BALL_COLORS = [
  { name: 'Crimson', hex: '#ef4444' },
  { name: 'Cobalt', hex: '#3b82f6' },
  { name: 'Emerald', hex: '#10b981' },
  { name: 'Amber', hex: '#f59e0b' },
  { name: 'Violet', hex: '#a855f7' },
  { name: 'Cyan', hex: '#06b6d4' },
  { name: 'Magenta', hex: '#ec4899' },
  { name: 'Pearl', hex: '#f1f5f9' },
];

export const BOT_NAMES = ['AlpineBot', 'Avalanche', 'BoulderAI', 'CragRunner'];

export const BASE_BALL_RADIUS = 1.0; // meters
export const BASE_BALL_MASS = 10.0;  // kg

export function ballSizeToRadius(sizePercent: number): number {
  // 50%..150% of 1.0m -> 0.50m..1.50m
  return BASE_BALL_RADIUS * (sizePercent / 100);
}

export function ballWeightToMass(weightPercent: number): number {
  // 50%..150% of 10.0kg -> 5.0kg..15.0kg
  return BASE_BALL_MASS * (weightPercent / 100);
}

export function formatRelativePercent(percent: number): string {
  const diff = Math.round(percent - 100);
  if (diff === 0) return '0% (Base)';
  return diff > 0 ? `+${diff}%` : `${diff}%`;
}
