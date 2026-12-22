import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import {
  MountainData,
  PLATFORM_RADIUS,
  PLATFORM_THICKNESS,
  PLATFORM_TOP_Y,
} from './terrain';
import { PlayerState, ballSizeToRadius, ballWeightToMass } from './types';

export interface CollisionEventInfo {
  type: 'ball-ball' | 'ball-obstacle';
  position: THREE.Vector3;
  intensity: number;
}

// Rapier 16-bit collision group masks:
// Balls on the launch pad only collide with the world (never each other) until they leave the pad!
const GROUP_WORLD = 0x0001;
const GROUP_BALL_ON_PAD = 0x0002;
const GROUP_BALL_RACING = 0x0004;

const CG_WORLD = (GROUP_WORLD << 16) | 0xffff;
const CG_BALL_ON_PAD = (GROUP_BALL_ON_PAD << 16) | GROUP_WORLD;
const CG_BALL_RACING = (GROUP_BALL_RACING << 16) | (GROUP_WORLD | GROUP_BALL_RACING);

export class PhysicsWorld {
  private rapierReady = false;
  private world: RAPIER.World | null = null;
  private eventQueue: RAPIER.EventQueue | null = null;

  private ballBodies: Map<number, RAPIER.RigidBody> = new Map();
  private ballColliders: Map<number, RAPIER.Collider> = new Map();
  private ballLeftPad: Set<number> = new Set();
  private ballColliderToPlayer: Map<number, number> = new Map();
  private obstacleColliders: Set<number> = new Set();

  async init(): Promise<void> {
    if (this.rapierReady) return;
    await RAPIER.init();
    this.rapierReady = true;
  }

  /** Build static Rapier world for the given procedural mountain */
  buildMountain(mountain: MountainData): void {
    this.dispose();

    // Slightly brisk gravity for exhilarating downhill ball physics
    this.world = new RAPIER.World({ x: 0.0, y: -23.0, z: 0.0 });
    this.eventQueue = new RAPIER.EventQueue(true);
    this.ballBodies.clear();
    this.ballColliders.clear();
    this.ballLeftPad.clear();
    this.ballColliderToPlayer.clear();
    this.obstacleColliders.clear();

    // 1. Exact Terrain Trimesh Collider
    const posAttr = mountain.terrainGeometry.attributes.position as THREE.BufferAttribute;
    const vertices = new Float32Array(posAttr.array);
    const indexAttr = mountain.terrainGeometry.index!;
    const indices = new Uint32Array(indexAttr.array);

    const terrainDesc = RAPIER.ColliderDesc.trimesh(vertices, indices)
      .setFriction(0.58)
      .setRestitution(0.22)
      .setCollisionGroups(CG_WORLD);
    this.world.createCollider(terrainDesc);

    // 1b. Elevated Summit Starting Platform Collider
    const platformDesc = RAPIER.ColliderDesc.cylinder(
      PLATFORM_THICKNESS * 0.5,
      PLATFORM_RADIUS
    )
      .setTranslation(0, PLATFORM_TOP_Y - PLATFORM_THICKNESS * 0.5, 0)
      .setFriction(0.45)
      .setRestitution(0.2)
      .setCollisionGroups(CG_WORLD);
    this.world.createCollider(platformDesc);

    // 2. Tree Trunk Colliders (Cylinders)
    for (const tr of mountain.trees) {
      const colDesc = RAPIER.ColliderDesc.cylinder(tr.trunkHeight * 0.5, tr.trunkRadius)
        .setTranslation(tr.x, tr.y + tr.trunkHeight * 0.5, tr.z)
        .setFriction(0.35)
        .setRestitution(0.68)
        .setCollisionGroups(CG_WORLD);
      const col = this.world.createCollider(colDesc);
      this.obstacleColliders.add(col.handle);
    }

    // 3. Boulder / Rock Colliders
    for (const r of mountain.rocks) {
      const avgScale = (r.scaleX + r.scaleY + r.scaleZ) / 3;
      const colDesc = RAPIER.ColliderDesc.ball(r.radius * avgScale * 0.86)
        .setTranslation(r.x, r.y, r.z)
        .setFriction(0.45)
        .setRestitution(0.52)
        .setCollisionGroups(CG_WORLD);
      const col = this.world.createCollider(colDesc);
      this.obstacleColliders.add(col.handle);
    }

    // 4. Fallen Timber Log Colliders (Complex Mountain mode)
    for (const lg of mountain.logs) {
      const halfY = lg.rotationY * 0.5;
      const colDesc = RAPIER.ColliderDesc.cuboid(lg.length * 0.5, lg.radius, lg.radius)
        .setTranslation(lg.x, lg.y, lg.z)
        .setRotation({ x: 0, y: Math.sin(halfY), z: 0, w: Math.cos(halfY) })
        .setFriction(0.45)
        .setRestitution(0.55)
        .setCollisionGroups(CG_WORLD);
      const col = this.world.createCollider(colDesc);
      this.obstacleColliders.add(col.handle);
    }
  }

  /** Spawn all 4 player balls on the summit pads and launch them simultaneously */
  spawnAndLaunchBalls(players: PlayerState[], startPositions: THREE.Vector3[]): void {
    if (!this.world) return;

    // Remove existing dynamic ball bodies if any
    for (const body of this.ballBodies.values()) {
      this.world.removeRigidBody(body);
    }
    this.ballBodies.clear();
    this.ballColliders.clear();
    this.ballLeftPad.clear();
    this.ballColliderToPlayer.clear();

    players.forEach((p, idx) => {
      const startPos = startPositions[idx];
      const radius = ballSizeToRadius(p.config.size);
      const mass = ballWeightToMass(p.config.weight);

      const weightNorm = (p.config.weight - 50) / 100; // 0 (light -50%) to 1 (heavy +50%)

      // Light (-50%) -> bouncy (0.56), Heavy (+50%) -> planted (0.24)
      const restitution = 0.56 - weightNorm * 0.32;
      // Lighter balls have slightly higher air drag; heavier balls carry momentum further
      const linearDamping = 0.085 - weightNorm * 0.055;

      const rbDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(startPos.x, startPos.y + radius + 0.35, startPos.z)
        .setLinearDamping(linearDamping)
        .setAngularDamping(0.12)
        .setCcdEnabled(true);

      const body = this.world!.createRigidBody(rbDesc);

      // Start with CG_BALL_ON_PAD so balls cannot collide with each other until leaving the pad
      const colDesc = RAPIER.ColliderDesc.ball(radius)
        .setMass(mass)
        .setFriction(0.65)
        .setRestitution(restitution)
        .setCollisionGroups(CG_BALL_ON_PAD)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);

      const collider = this.world!.createCollider(colDesc, body);

      this.ballBodies.set(p.id, body);
      this.ballColliders.set(p.id, collider);
      this.ballColliderToPlayer.set(collider.handle, p.id);

      // Compute 360-degree launch velocity from player's chosen compass angle
      const rad = (p.launchAngle * Math.PI) / 180;
      const dirX = Math.sin(rad);
      const dirZ = Math.cos(rad);

      // Light balls accelerate off the line slightly faster; heavy balls build unstoppable downhill speed
      const launchSpeed = 16.5 + (1 - weightNorm) * 5.0;
      body.setLinvel(
        {
          x: dirX * launchSpeed,
          y: 2.2, // small hop off the summit pad
          z: dirZ * launchSpeed,
        },
        true
      );

      // Add matching initial topspin so it rolls right away
      body.setAngvel(
        {
          x: (dirZ * launchSpeed) / radius,
          y: 0,
          z: (-dirX * launchSpeed) / radius,
        },
        true
      );
    });
  }

  step(dt: number): CollisionEventInfo[] {
    if (!this.world || !this.eventQueue) return [];

    // Enable ball-to-ball collisions for each ball once it has left the elevated launch pad
    for (const [playerId, body] of this.ballBodies.entries()) {
      if (this.ballLeftPad.has(playerId)) continue;
      const t = body.translation();
      const radialDist = Math.hypot(t.x, t.z);
      if (radialDist > PLATFORM_RADIUS + 1.5 || t.y < PLATFORM_TOP_Y - 1.5) {
        const col = this.ballColliders.get(playerId);
        if (col) {
          col.setCollisionGroups(CG_BALL_RACING);
        }
        this.ballLeftPad.add(playerId);
      }
    }

    this.world.timestep = Math.min(dt, 1 / 30);
    this.world.step(this.eventQueue);

    const events: CollisionEventInfo[] = [];

    this.eventQueue.drainCollisionEvents((handle1, handle2, started) => {
      if (!started) return;

      const p1 = this.ballColliderToPlayer.get(handle1);
      const p2 = this.ballColliderToPlayer.get(handle2);

      if (p1 !== undefined && p2 !== undefined) {
        // Ball-to-ball collision!
        const b1 = this.ballBodies.get(p1);
        const b2 = this.ballBodies.get(p2);
        if (b1 && b2) {
          const t1 = b1.translation();
          const t2 = b2.translation();
          const v1 = b1.linvel();
          const v2 = b2.linvel();
          const relSpeed = Math.hypot(v1.x - v2.x, v1.y - v2.y, v1.z - v2.z);
          if (relSpeed > 2.2) {
            events.push({
              type: 'ball-ball',
              position: new THREE.Vector3(
                (t1.x + t2.x) * 0.5,
                (t1.y + t2.y) * 0.5,
                (t1.z + t2.z) * 0.5
              ),
              intensity: Math.min(1, relSpeed / 22),
            });
          }
        }
      } else if (
        (p1 !== undefined && this.obstacleColliders.has(handle2)) ||
        (p2 !== undefined && this.obstacleColliders.has(handle1))
      ) {
        const pid = p1 !== undefined ? p1 : p2!;
        const body = this.ballBodies.get(pid);
        if (body) {
          const v = body.linvel();
          const speed = Math.hypot(v.x, v.y, v.z);
          if (speed > 4.0) {
            const t = body.translation();
            events.push({
              type: 'ball-obstacle',
              position: new THREE.Vector3(t.x, t.y, t.z),
              intensity: Math.min(1, speed / 26),
            });
          }
        }
      }
    });

    return events;
  }

  getBallTransform(playerId: number): {
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    velocity: THREE.Vector3;
  } | null {
    const body = this.ballBodies.get(playerId);
    if (!body) return null;
    const t = body.translation();
    const r = body.rotation();
    const v = body.linvel();
    return {
      position: new THREE.Vector3(t.x, t.y, t.z),
      quaternion: new THREE.Quaternion(r.x, r.y, r.z, r.w),
      velocity: new THREE.Vector3(v.x, v.y, v.z),
    };
  }

  /** Apply a helpful upward + outward nudge impulse to free a stuck ball */
  nudgeBall(playerId: number, jitterSeed = 0): THREE.Vector3 | null {
    const body = this.ballBodies.get(playerId);
    if (!body) return null;
    const t = body.translation();
    const r = Math.hypot(t.x, t.z);
    const rx = r > 0.5 ? t.x / r : Math.cos(jitterSeed);
    const rz = r > 0.5 ? t.z / r : Math.sin(jitterSeed);
    // Slight perpendicular jiggle so a ball wedged behind a rock/tree pops sideways & downhill
    const side = (Math.sin(jitterSeed * 12.9898) > 0 ? 1 : -1) * 4.5;
    const vx = rx * 9.5 - rz * side;
    const vz = rz * 9.5 + rx * side;
    body.setLinvel({ x: vx, y: 8.8, z: vz }, true);
    body.wakeUp();
    return new THREE.Vector3(t.x, t.y, t.z);
  }

  /** Gently apply authoritative snapshot from multiplayer host */
  syncBallSnapshot(
    playerId: number,
    pos: [number, number, number],
    vel: [number, number, number]
  ): void {
    const body = this.ballBodies.get(playerId);
    if (!body) return;
    const cur = body.translation();
    const dist = Math.hypot(cur.x - pos[0], cur.y - pos[1], cur.z - pos[2]);
    if (dist > 0.6) {
      // Blend toward host position to prevent jarring teleports while fixing drift
      const alpha = dist > 4.0 ? 0.85 : 0.35;
      body.setTranslation(
        {
          x: cur.x + (pos[0] - cur.x) * alpha,
          y: cur.y + (pos[1] - cur.y) * alpha,
          z: cur.z + (pos[2] - cur.z) * alpha,
        },
        true
      );
      body.setLinvel({ x: vel[0], y: vel[1], z: vel[2] }, true);
    }
  }

  dispose(): void {
    if (this.world) {
      this.world.free();
      this.world = null;
    }
    if (this.eventQueue) {
      this.eventQueue.free();
      this.eventQueue = null;
    }
    this.ballBodies.clear();
    this.ballColliders.clear();
    this.ballLeftPad.clear();
    this.ballColliderToPlayer.clear();
    this.obstacleColliders.clear();
  }
}
