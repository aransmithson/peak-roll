import { BallRaceGame } from './game';
import { FINISH_RADIUS } from './terrain';
import {
  BALL_COLORS,
  CameraMode,
  PlayerState,
  ballSizeToRadius,
  ballWeightToMass,
  formatRelativePercent,
} from './types';

export function formatTime(sec: number | null): string {
  if (sec === null) return '--:--.--';
  const mins = Math.floor(sec / 60);
  const rem = sec - mins * 60;
  const whole = Math.floor(rem);
  const hundredths = Math.floor((rem - whole) * 100);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class GameUI {
  private root: HTMLElement;
  private game: BallRaceGame;
  private copiedInvite = false;
  private titleMenuIdx = 0;
  private showJoinInput = false;

  constructor(root: HTMLElement, game: BallRaceGame) {
    this.root = root;
    this.game = game;
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (this.game.phase === 'title') {
      if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') {
        e.preventDefault();
        this.setTitleMenuSelection((this.titleMenuIdx + 1) % 3);
      } else if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        this.setTitleMenuSelection((this.titleMenuIdx + 2) % 3);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (this.titleMenuIdx === 0) this.game.startSinglePlayer();
        else if (this.titleMenuIdx === 1) this.game.createMultiplayerRoom();
        else {
          this.showJoinInput = true;
          this.renderTitle();
          this.root.querySelector<HTMLInputElement>('#join-code-input')?.focus();
        }
      }
      return;
    }

    if (this.game.phase === 'aiming') {
      const activeIdx =
        this.game.mode === 'multi' ? this.game.mp.mySlotId : this.game.activeAimPlayerIndex;
      const active = this.game.players[activeIdx];
      if (!active || active.isBot || active.launched) return;

      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        this.game.setLaunchAngle(active.id, active.launchAngle + 5);
      } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        this.game.setLaunchAngle(active.id, active.launchAngle - 5);
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        this.game.pressLaunch(active.id);
      }
    } else if (this.game.phase === 'racing') {
      if (e.key === '1') this.game.setCameraMode('p0');
      else if (e.key === '2') this.game.setCameraMode('p1');
      else if (e.key === '3') this.game.setCameraMode('p2');
      else if (e.key === '4') this.game.setCameraMode('p3');
      else if (e.key === 'o' || e.key === 'O') this.game.setCameraMode('overhead');
      else if (e.key === '0' || e.key === 'm' || e.key === 'M') {
        const mySlot = this.game.getMyControlledSlotId();
        this.game.setCameraMode(`p${mySlot >= 0 ? mySlot : 0}` as CameraMode);
      }
    }
  };

  public render(): void {
    const phase = this.game.phase;
    if (phase === 'title') {
      this.renderTitle();
    } else if (phase === 'lobby') {
      this.renderLobby();
    } else if (phase === 'aiming') {
      this.renderAiming();
    } else if (phase === 'racing') {
      this.renderRacing();
    } else if (phase === 'finished') {
      this.renderResults();
    }
  }

  private formatCompass(deg: number): string {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
    return `${deg}° ${dirs[idx]}`;
  }

  public updateLiveHud(): void {
    if (this.game.phase === 'lobby') {
      const list = this.root.querySelector<HTMLElement>('#chat-messages');
      if (list) {
        list.innerHTML = this.buildChatItems();
        list.scrollTop = list.scrollHeight;
      }
      return;
    }

    if (this.game.phase === 'aiming') {
      const idx =
        this.game.mode === 'multi' ? this.game.mp.mySlotId : this.game.activeAimPlayerIndex;
      const p = this.game.players[idx];
      if (!p) return;
      const valEl = this.root.querySelector<HTMLElement>('#aim-angle-value');
      const sliderEl = this.root.querySelector<HTMLInputElement>('#aim-angle-slider');
      if (valEl) valEl.textContent = this.formatCompass(p.launchAngle);
      if (sliderEl && document.activeElement !== sliderEl) {
        sliderEl.value = String(p.launchAngle);
      }
      return;
    }

    if (this.game.phase === 'racing') {
      const clockEl = this.root.querySelector<HTMLElement>('#race-clock');
      if (clockEl) clockEl.textContent = formatTime(this.game.raceTime);

      const pylonEl = this.root.querySelector<HTMLElement>('#nascar-pylon-rows');
      if (pylonEl) pylonEl.innerHTML = this.buildPylonRows();

      const trackEl = this.root.querySelector<HTMLElement>('#distance-track-markers');
      if (trackEl) trackEl.innerHTML = this.buildDistanceMarkers();

      // Update driver telemetry pod for currently watched ball (or our own ball in overhead)
      const mySlot = this.game.getMyControlledSlotId();
      const watchedIdx =
        this.game.cameraMode === 'overhead'
          ? mySlot >= 0
            ? mySlot
            : 0
          : Number(this.game.cameraMode.slice(1));
      const me = this.game.players[watchedIdx >= 0 && watchedIdx < 4 ? watchedIdx : 0];
      if (me) {
        const speedEl = this.root.querySelector<HTMLElement>('#telem-speed');
        const distEl = this.root.querySelector<HTMLElement>('#telem-dist');
        if (speedEl) speedEl.textContent = String(Math.round(me.currentSpeed * 2.237)); // MPH
        if (distEl) {
          distEl.textContent =
            me.status === 'finished' ? 'FINISHED' : `${me.distanceToFinish}m`;
        }
      }
    }
  }

  private renderTopBar(extraRightHtml = ''): string {
    const roomBadge =
      this.game.mode === 'multi' && this.game.roomCode
        ? `<span class="room-pill">PIT ROOM ${escapeHtml(this.game.roomCode)}</span>
           <button class="btn btn-ghost btn-sm" data-action="copy-invite">
             ${this.copiedInvite ? '✓ COPIED!' : '📋 INVITE LINK'}
           </button>`
        : '';

    return `
      <header class="top-bar">
        <div class="brand nascar-slant">
          <span class="brand-stripes"></span>
          <span class="brand-badge">PEAK BALLZ</span>
          <span class="seed-pill">#${this.game.seed} · ${escapeHtml(this.game.mountain?.archetypeName || 'Alpine Peak')}</span>
          ${roomBadge}
        </div>
        <div class="top-actions">
          ${extraRightHtml}
          <button class="btn btn-ghost" data-action="toggle-mute">
            ${this.game.sound.muted ? '🔇 MUTED' : '🔊 AUDIO'}
          </button>
        </div>
      </header>
    `;
  }

  private setTitleMenuSelection(idx: number): void {
    this.titleMenuIdx = idx;
    const ball = this.root.querySelector<HTMLElement>('#menu-selector-ball');
    const items = this.root.querySelectorAll<HTMLElement>('.alpine-menu-item');
    items.forEach((el, i) => el.classList.toggle('is-selected', i === idx));
    if (ball) {
      // Physically roll the 3D-shaded ball down/up the menu rail!
      const yOffset = idx * 72;
      const rot = idx * 240;
      ball.style.transform = `translateY(${yOffset}px) rotate(${rot}deg)`;
    }
  }

  private renderTitle(): void {
    const connecting = this.game.mpStatus === 'connecting';
    const errHtml = this.game.mpError
      ? `<div class="alpine-open-error">${escapeHtml(this.game.mpError)}</div>`
      : '';
    const ballY = this.titleMenuIdx * 72;
    const ballRot = this.titleMenuIdx * 240;

    this.root.innerHTML = `
      <div class="alpine-open-title">
        <div class="alpine-topbar">
          <div class="alpine-name-pill">
            <span class="alpine-name-label">🏔️</span>
            <input
              id="player-name-input"
              type="text"
              maxlength="18"
              value="${escapeHtml(this.game.playerName)}"
              placeholder="Your Name"
              aria-label="Player Name"
            />
          </div>
          <button class="btn btn-alpine-ghost" data-action="toggle-mute">
            ${this.game.sound.muted ? '🔇 Muted' : '🔊 Audio'}
          </button>
        </div>

        <div class="alpine-open-center">
          <div class="alpine-brand-lockup">
            <svg viewBox="0 0 140 34" class="alpine-ridge-svg" aria-hidden="true">
              <path d="M2 31 L34 10 L54 22 L84 3 L112 20 L138 31" fill="none" stroke="rgba(240,249,255,0.85)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
              <path d="M74 10 L84 3 L94 10 L87 13 L84 9 L80 13 Z" fill="#ffffff"/>
            </svg>
            <h1 class="alpine-open-logo">PEAK BALLZ</h1>
            <p class="alpine-open-tagline">Choose your line. Drop the summit.</p>
          </div>

          <nav class="alpine-ball-menu" aria-label="Main Menu">
            <div class="menu-ball-track">
              <div
                id="menu-selector-ball"
                class="menu-selector-ball"
                style="transform: translateY(${ballY}px) rotate(${ballRot}deg)"
              ></div>
            </div>

            <div class="alpine-menu-list">
              <button
                class="alpine-menu-item ${this.titleMenuIdx === 0 ? 'is-selected' : ''}"
                data-action="start-single"
                data-menu-idx="0"
                ${connecting ? 'disabled' : ''}
              >
                <span class="menu-item-title">SINGLE PLAYER</span>
                <span class="menu-item-sub">Solo vs 3 mountain bots</span>
              </button>

              <button
                class="alpine-menu-item ${this.titleMenuIdx === 1 ? 'is-selected' : ''}"
                data-action="create-multi"
                data-menu-idx="1"
                ${connecting ? 'disabled' : ''}
              >
                <span class="menu-item-title">${connecting ? 'CONNECTING...' : 'CREATE ROOM'}</span>
                <span class="menu-item-sub">Multiplayer up to 4 players</span>
              </button>

              <button
                class="alpine-menu-item ${this.titleMenuIdx === 2 ? 'is-selected' : ''}"
                data-action="open-join"
                data-menu-idx="2"
                ${connecting ? 'disabled' : ''}
              >
                <span class="menu-item-title">JOIN ROOM</span>
                <span class="menu-item-sub">Enter a friend's room code</span>
              </button>
            </div>
          </nav>

          ${
            this.showJoinInput
              ? `
            <div class="alpine-inline-join">
              <input
                id="join-code-input"
                type="text"
                maxlength="10"
                placeholder="ROOM CODE"
                value="${escapeHtml(this.game.roomCode)}"
              />
              <button class="btn btn-alpine-primary btn-sm" data-action="join-multi" ${connecting ? 'disabled' : ''}>
                GO →
              </button>
            </div>
          `
              : ''
          }

          ${errHtml}

          <div class="alpine-style-toggle-row">
            <button
              class="alpine-style-pill ${this.game.mountainStyle === 'complex' ? 'is-on' : ''}"
              data-action="toggle-mountain-style"
            >
              <span class="style-dot"></span>
              <span>Complex Mountain: <strong>${this.game.mountainStyle === 'complex' ? 'ON' : 'OFF'}</strong></span>
              ${
                this.game.mountainStyle === 'complex' && this.game.mountain
                  ? `<span class="style-arch">(${escapeHtml(this.game.mountain.archetypeName)})</span>`
                  : ''
              }
            </button>
          </div>
        </div>

        <div class="alpine-open-footer">
          <span>↑ / ↓ or Hover to roll • Click / Enter to play</span>
        </div>
      </div>
    `;

    // Roll the selector ball smoothly on hover!
    this.root.querySelectorAll<HTMLElement>('.alpine-menu-item').forEach((item) => {
      const idx = Number(item.dataset.menuIdx);
      item.addEventListener('mouseenter', () => this.setTitleMenuSelection(idx));
      item.addEventListener('focus', () => this.setTitleMenuSelection(idx));
    });

    this.bindEvents();
  }

  private buildChatItems(): string {
    return this.game.chatMessages
      .map(
        (m) => `
          <div class="chat-msg ${m.system ? 'is-system' : ''}">
            <span class="chat-sender" style="color:${m.color}">${escapeHtml(m.sender)}:</span>
            <span class="chat-text">${escapeHtml(m.text)}</span>
          </div>
        `
      )
      .join('');
  }

  private renderLobby(): void {
    const isMulti = this.game.mode === 'multi';
    const mySlotId = this.game.mp.mySlotId;
    const humanCount = this.game.players.filter((p) => !p.isBot).length;

    const cardsHtml = this.game.players
      .map((p) => {
        const mass = ballWeightToMass(p.config.weight).toFixed(1);
        const radius = ballSizeToRadius(p.config.size).toFixed(2);
        const weightRel = formatRelativePercent(p.config.weight);
        const sizeRel = formatRelativePercent(p.config.size);
        const canEdit = isMulti ? p.id === mySlotId : true;
        const canToggleBot = !isMulti && (p.isBot || humanCount > 1);
        const isMe = isMulti && p.id === mySlotId;

        const swatches = BALL_COLORS.map(
          (c) => `
            <button
              class="swatch ${p.config.color.toLowerCase() === c.hex.toLowerCase() ? 'active' : ''}"
              style="background:${c.hex}"
              title="${c.name}"
              data-action="set-color"
              data-player="${p.id}"
              data-color="${c.hex}"
              ${!canEdit ? 'disabled' : ''}
            ></button>
          `
        ).join('');

        return `
          <div class="player-card ${p.ready ? 'is-ready' : ''} ${isMe ? 'is-me' : ''}" style="--accent:${p.config.color}">
            <div class="card-header">
              <div class="card-title">
                <span class="car-num" style="background:${p.config.color}">#${p.id + 1}</span>
                <strong>${escapeHtml(p.name)}</strong>
                ${isMe ? '<span class="you-tag">YOU</span>' : ''}
              </div>
              <button
                class="pill-toggle ${p.isBot ? 'bot' : 'human'}"
                data-action="toggle-bot"
                data-player="${p.id}"
                ${!canToggleBot ? 'disabled' : ''}
              >
                ${p.isBot ? '🤖 AI' : '👤 DRIVER'}
              </button>
            </div>

            <div class="color-picker-row">
              <div class="swatch-row">${swatches}</div>
              <label class="custom-color-wrap" title="Pick any custom paint color">
                <input
                  type="color"
                  class="custom-color-input"
                  value="${p.config.color}"
                  data-action="set-custom-color"
                  data-player="${p.id}"
                  ${!canEdit ? 'disabled' : ''}
                />
                <span class="custom-color-icon">🎨</span>
              </label>
            </div>

            <div class="slider-group">
              <div class="slider-label">
                <span>WEIGHT (±50%)</span>
                <span class="mono" id="weight-val-${p.id}">${weightRel} · ${mass}kg</span>
              </div>
              <input
                type="range"
                min="50"
                max="150"
                step="5"
                value="${p.config.weight}"
                data-action="set-weight"
                data-player="${p.id}"
                ${!canEdit ? 'disabled' : ''}
              />
            </div>

            <div class="slider-group">
              <div class="slider-label">
                <span>SIZE (±50%)</span>
                <span class="mono" id="size-val-${p.id}">${sizeRel} · ${radius}m</span>
              </div>
              <input
                type="range"
                min="50"
                max="150"
                step="5"
                value="${p.config.size}"
                data-action="set-size"
                data-player="${p.id}"
                ${!canEdit ? 'disabled' : ''}
              />
            </div>

            <div class="card-footer">
              ${
                p.isBot
                  ? `<div class="bot-ready-badge">✓ AI READY ON GRID</div>`
                  : canEdit
                    ? `<button class="btn ${p.ready ? 'btn-ready-on' : 'btn-nascar-yellow'} btn-full" data-action="toggle-ready" data-player="${p.id}">
                        ${p.ready ? '✓ READY ON GRID (CANCEL)' : '🏁 READY UP'}
                      </button>`
                    : `<div class="bot-ready-badge" style="opacity:0.85">${p.ready ? '✓ DRIVER READY' : 'IN GARAGE...'}</div>`
              }
            </div>
          </div>
        `;
      })
      .join('');

    const newMtnBtn = this.game.isHost()
      ? `<button class="btn btn-secondary" data-action="new-mountain">🏔️ NEW MOUNTAIN</button>`
      : '';

    const chatHtml = isMulti
      ? `
      <aside class="chat-panel">
        <div class="chat-header">
          <span>📻 PIT RADIO CHAT</span>
          <span class="chat-mode-tag">LIVE ROOM</span>
        </div>
        <div id="chat-messages" class="chat-messages">${this.buildChatItems()}</div>
        <form id="chat-form" class="chat-form">
          <input id="chat-input" type="text" maxlength="200" placeholder="Transmit to pit radio..." autocomplete="off" />
          <button type="submit" class="btn btn-nascar-yellow btn-sm">SEND</button>
        </form>
      </aside>
    `
      : '';

    this.root.innerHTML = `
      ${this.renderTopBar(
        `${newMtnBtn}<button class="btn btn-ghost" data-action="go-title">← TITLE</button>`
      )}

      ${chatHtml}

      <section class="lobby-dock">
        ${cardsHtml}
      </section>
    `;

    const list = this.root.querySelector<HTMLElement>('#chat-messages');
    if (list) list.scrollTop = list.scrollHeight;

    this.bindEvents();
  }

  private renderAiming(): void {
    const isMulti = this.game.mode === 'multi';
    const activeIdx = isMulti ? this.game.mp.mySlotId : this.game.activeAimPlayerIndex;
    const active = this.game.players[activeIdx >= 0 ? activeIdx : 0];
    const angleText = this.formatCompass(active.launchAngle);
    const canAim = !isMulti || (activeIdx >= 0 && !active.launched);

    const statusChips = this.game.players
      .map(
        (p) => `
        <div class="status-chip ${p.launched ? 'locked' : p.id === active.id ? 'active' : ''}">
          <span class="car-num sm" style="background:${p.config.color}">#${p.id + 1}</span>
          <span>${escapeHtml(p.name)}</span>
          <span class="chip-state">${p.launched ? '✓ LOCKED' : p.id === active.id ? 'AIMING' : 'GRID'}</span>
        </div>
      `
      )
      .join('');

    const backBtn = this.game.isHost()
      ? `<button class="btn btn-ghost" data-action="back-lobby">← GARAGE</button>`
      : '';

    this.root.innerHTML = `
      ${this.renderTopBar(backBtn)}

      <section class="aim-panel">
        <div class="checkered-bar thin"></div>
        <div class="status-chips">${statusChips}</div>

        <div class="aim-controls">
          <div class="aim-header">
            <div class="aim-player-tag">
              <span class="car-num" style="background:${active.config.color}">#${active.id + 1}</span>
              <strong>${escapeHtml(active.name)}</strong> — ${
                canAim ? 'SET 360° LAUNCH HEADING' : 'WAITING FOR GREEN FLAG...'
              }
            </div>
            <div id="aim-angle-value" class="mono angle-readout">${angleText}</div>
          </div>

          <div class="aim-slider-row">
            <span class="aim-dir-label">0° N</span>
            <input
              id="aim-angle-slider"
              type="range"
              min="0"
              max="359"
              step="1"
              value="${active.launchAngle}"
              data-action="set-angle"
              data-player="${active.id}"
              ${!canAim ? 'disabled' : ''}
            />
            <span class="aim-dir-label">360°</span>
          </div>

          <div class="aim-footer">
            <span class="key-hint"><strong>Drag screen</strong>, <strong>A / D</strong>, or <strong>← / →</strong> to aim 360° • <strong>SPACE</strong> Launch</span>
            <button
              class="btn btn-launch"
              data-action="press-launch"
              data-player="${active.id}"
              ${!canAim ? 'disabled' : ''}
            >
              ${canAim ? `🏁 LAUNCH #${active.id + 1}` : '✓ LOCKED IN'}
            </button>
          </div>
        </div>
      </section>
    `;

    this.bindEvents();
  }

  private getSortedPlayers(): PlayerState[] {
    return [...this.game.players].sort((a, b) => {
      if (a.finishRank !== null && b.finishRank !== null) return a.finishRank - b.finishRank;
      if (a.finishRank !== null) return -1;
      if (b.finishRank !== null) return 1;
      if (a.status === 'racing' && b.status !== 'racing') return -1;
      if (b.status === 'racing' && a.status !== 'racing') return 1;
      return b.progress - a.progress;
    });
  }

  private buildPylonRows(): string {
    const sorted = this.getSortedPlayers();
    const mySlot = this.game.getMyControlledSlotId();

    return sorted
      .map((p, idx) => {
        const mph = Math.round(p.currentSpeed * 2.237);
        const isMe = p.id === mySlot;
        let gapText = `${p.distanceToFinish}m`;
        let rowClass = isMe ? 'is-me-row' : '';

        if (p.status === 'finished') {
          gapText = `🏁 ${formatTime(p.finishTime)}`;
          rowClass += ' is-finished';
        } else if (p.status === 'dnf') {
          gapText = 'OUT';
          rowClass += ' is-dnf';
        }

        return `
          <div class="pylon-row ${rowClass}">
            <span class="pylon-pos">${idx + 1}</span>
            <span class="car-num sm" style="background:${p.config.color}">#${p.id + 1}</span>
            <span class="pylon-name">${escapeHtml(p.name)}</span>
            <span class="pylon-speed mono">${p.status === 'racing' ? `${mph}` : '--'}</span>
            <span class="pylon-dist mono">${gapText}</span>
          </div>
        `;
      })
      .join('');
  }

  private buildDistanceMarkers(): string {
    const mySlot = this.game.getMyControlledSlotId();
    return this.game.players
      .map((p) => {
        const pct = Math.max(0, Math.min(100, p.progress * 100));
        const isMe = p.id === mySlot;
        const label =
          p.status === 'finished'
            ? '🏁'
            : p.status === 'dnf'
              ? 'OUT'
              : `${p.distanceToFinish}m`;
        return `
          <div
            class="dist-marker ${isMe ? 'is-me' : ''} ${p.status === 'dnf' ? 'is-dnf' : ''}"
            style="left:${pct}%; --accent:${p.config.color}"
          >
            <div class="dist-marker-tag mono">${label}</div>
            <div class="dist-marker-dot" style="background:${p.config.color}">#${p.id + 1}</div>
          </div>
        `;
      })
      .join('');
  }

  private renderRacing(): void {
    const winner = this.game.players.find((p) => p.finishRank === 1);
    const mySlot = this.game.getMyControlledSlotId();
    const myCamMode = `p${mySlot >= 0 ? mySlot : 0}` as CameraMode;
    const watchedIdx =
      this.game.cameraMode === 'overhead'
        ? mySlot >= 0
          ? mySlot
          : 0
        : Number(this.game.cameraMode.slice(1));
    const watched = this.game.players[watchedIdx >= 0 && watchedIdx < 4 ? watchedIdx : 0];

    const ballCamButtons = this.game.players
      .map((p) => {
        const mode = `p${p.id}` as CameraMode;
        const isActive = this.game.cameraMode === mode;
        const isMine = p.id === mySlot;
        return `
          <button
            class="cam-pill ball-cam-pill ${isActive ? 'active' : ''}"
            data-action="set-cam"
            data-cam="${mode}"
            title="Follow ${escapeHtml(p.name)}"
          >
            <span class="color-dot" style="background:${p.config.color}"></span>
            <span>#${p.id + 1}${isMine ? ' (You)' : ''}</span>
          </button>
        `;
      })
      .join('');

    this.root.innerHTML = `
      <div class="race-hud">
        <!-- NASCAR Left Scoring Pylon -->
        <aside class="nascar-pylon">
          <div class="pylon-header">
            <div class="pylon-flag ${winner ? 'checkered' : 'green'}">
              ${winner ? '🏁 CHECKERED' : '🟢 GREEN FLAG'}
            </div>
            <div id="race-clock" class="pylon-clock mono">${formatTime(this.game.raceTime)}</div>
          </div>
          <div class="pylon-subhead">
            <span>POS</span>
            <span>DRIVER</span>
            <span>MPH</span>
            <span>TO GO</span>
          </div>
          <div id="nascar-pylon-rows">${this.buildPylonRows()}</div>
        </aside>

        <!-- NASCAR Distance-to-Finish Live Track Representation -->
        <div class="distance-tracker-wrap">
          <div class="distance-tracker-header">
            <span>🏔️ SUMMIT (${FINISH_RADIUS}m)</span>
            <span class="dt-title">LIVE DISTANCE TO FINISH</span>
            <span>🏁 FINISH (0m)</span>
          </div>
          <div class="distance-track-rail">
            <div class="dt-ticks">
              <span>800m</span><span>600m</span><span>400m</span><span>200m</span>
            </div>
            <div id="distance-track-markers" class="dt-markers">
              ${this.buildDistanceMarkers()}
            </div>
          </div>
          ${
            winner
              ? `<div class="winner-toast">🏆 ${escapeHtml(winner.name)} TAKES THE CHECKERED FLAG IN ${formatTime(winner.finishTime)}!</div>`
              : ''
          }
        </div>

        <!-- Top-Right Controls -->
        <div class="race-top-right">
          <button class="btn btn-ghost" data-action="toggle-mute">
            ${this.game.sound.muted ? '🔇' : '🔊'}
          </button>
          <button class="btn btn-secondary" data-action="force-finish">
            🏁 END RACE
          </button>
        </div>

        <!-- Bottom Camera Switcher & Telemetry Dock -->
        <div class="race-bottom-dock">
          <div class="cam-switcher-bar">
            <button
              class="cam-pill ${this.game.cameraMode === 'overhead' ? 'active' : ''}"
              data-action="set-cam"
              data-cam="overhead"
              title="Overhead view tracking all 4 balls (Key: O)"
            >
              🚁 Overhead (All)
            </button>
            <span class="cam-sep"></span>
            ${ballCamButtons}
            ${
              this.game.cameraMode !== myCamMode
                ? `<button class="cam-pill cam-reset-btn" data-action="set-cam" data-cam="${myCamMode}">↩ My Ball</button>`
                : ''
            }
          </div>

          <div class="telemetry-pod">
            <div class="telem-driver">
              <span class="car-num" style="background:${watched.config.color}">#${watched.id + 1}</span>
              <div class="telem-driver-info">
                <div class="telem-driver-name">${escapeHtml(watched.name)}</div>
                <div class="telem-cam-lock">
                  ${this.game.cameraMode === 'overhead' ? '🚁 OVERHEAD VIEW (ALL BALLS)' : `🎥 CHASE CAM • #${watched.id + 1}`}
                </div>
              </div>
            </div>
            <div class="telem-divider"></div>
            <div class="telem-metric">
              <span class="telem-label">SPEED</span>
              <div class="telem-val mono"><span id="telem-speed">0</span> <small>MPH</small></div>
            </div>
            <div class="telem-divider"></div>
            <div class="telem-metric">
              <span class="telem-label">TO FINISH</span>
              <div class="telem-val mono accent-yellow" id="telem-dist">${watched.distanceToFinish}m</div>
            </div>
          </div>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private renderResults(): void {
    const sorted = this.getSortedPlayers();
    const winner = sorted[0];
    const hasWinner = winner && winner.status === 'finished';

    // Build Alpine Podium (2nd | 1st | 3rd)
    const podiumOrder = [1, 0, 2];
    const podiumHtml = podiumOrder
      .map((rankIdx) => {
        const p = sorted[rankIdx];
        if (!p) return '';
        const isFirst = rankIdx === 0;
        const stepClass = isFirst ? 'podium-1' : rankIdx === 1 ? 'podium-2' : 'podium-3';
        const badge =
          p.status === 'finished'
            ? isFirst
              ? '🥇 1ST'
              : rankIdx === 1
                ? '🥈 2ND'
                : '🥉 3RD'
            : 'DNF';
        const timeStr =
          p.status === 'finished'
            ? formatTime(p.finishTime)
            : `${p.distanceToFinish}m left`;

        return `
          <div class="alpine-podium-col ${stepClass} ${p.status === 'dnf' ? 'is-dnf' : ''}">
            <div class="podium-ball-wrap">
              ${isFirst && hasWinner ? '<div class="podium-crown">👑</div>' : ''}
              <div class="podium-ball" style="--ball-col:${p.config.color}">
                <span>#${p.id + 1}</span>
              </div>
            </div>
            <div class="podium-name">${escapeHtml(p.name)}</div>
            <div class="podium-time mono">${timeStr}</div>
            <div class="podium-block">
              <span class="podium-rank">${badge}</span>
            </div>
          </div>
        `;
      })
      .join('');

    const rowsHtml = sorted
      .map((p, idx) => {
        const mass = ballWeightToMass(p.config.weight).toFixed(1);
        const radius = ballSizeToRadius(p.config.size).toFixed(2);
        const topMph = Math.round(p.maxSpeed * 2.237);
        const place =
          p.status === 'finished'
            ? p.finishRank === 1
              ? '🥇 1st'
              : p.finishRank === 2
                ? '🥈 2nd'
                : p.finishRank === 3
                  ? '🥉 3rd'
                  : `${p.finishRank}th`
            : 'DNF';

        const timeDisplay =
          p.status === 'finished'
            ? formatTime(p.finishTime)
            : `${formatTime(p.dnfTime)} (${p.dnfReason || 'Stopped'})`;

        return `
          <tr class="${idx === 0 && hasWinner ? 'alpine-winner-row' : ''} ${p.status === 'dnf' ? 'alpine-dnf-row' : ''}">
            <td class="place-cell">${place}</td>
            <td>
              <div class="table-player">
                <span class="color-dot" style="background:${p.config.color}"></span>
                <strong>${escapeHtml(p.name)}</strong>
              </div>
            </td>
            <td class="mono">${mass}kg · ${radius}m</td>
            <td class="mono">${topMph} mph</td>
            <td class="mono">${p.distanceToFinish}m</td>
            <td class="mono time-cell">${timeDisplay}</td>
          </tr>
        `;
      })
      .join('');

    const hostControls = this.game.isHost()
      ? `
        <button class="btn btn-alpine-primary" data-action="race-again">🏔️ Race Again (Same Peak)</button>
        <button class="btn btn-alpine-frost" data-action="new-mountain">❄️ New Mountain</button>
        <button class="btn btn-alpine-ghost" data-action="back-lobby">← Summit Lobby</button>
      `
      : `<span class="waiting-host-note">Waiting for room host to start the next descent...</span>
         <button class="btn btn-alpine-ghost" data-action="go-title">← Leave Room</button>`;

    this.root.innerHTML = `
      ${this.renderTopBar()}
      <div class="alpine-results-backdrop">
        <div class="alpine-results-modal">
          <div class="alpine-results-header">
            <svg viewBox="0 0 120 32" class="alpine-results-svg" aria-hidden="true">
              <path d="M4 29 L38 9 L56 20 L78 3 L116 29 Z" fill="rgba(186,230,253,0.18)" stroke="#bae6fd" stroke-width="2" stroke-linejoin="round"/>
              <path d="M68 11 L78 3 L89 11 L82 14 L78 10 L73 14 Z" fill="#f8fafc"/>
            </svg>
            <div class="alpine-results-kicker">PEAK #${this.game.seed} • DESCENT COMPLETE</div>
            <h2>
              ${
                hasWinner
                  ? `${escapeHtml(winner.name)} Conquered the Peak!`
                  : 'All Balls Stopped Before the Base'
              }
            </h2>
            ${
              hasWinner
                ? `<p class="alpine-results-sub">Winning Time <strong class="mono">${formatTime(winner.finishTime)}</strong></p>`
                : ''
            }
          </div>

          <div class="alpine-podium">${podiumHtml}</div>

          <table class="alpine-results-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Player</th>
                <th>Ball Setup</th>
                <th>Top Speed</th>
                <th>Remaining</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>

          <div class="results-actions">${hostControls}</div>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    const nameInput = this.root.querySelector<HTMLInputElement>('#player-name-input');
    if (nameInput) {
      nameInput.addEventListener('input', () => {
        this.game.setPlayerName(nameInput.value);
      });
    }

    const joinInput = this.root.querySelector<HTMLInputElement>('#join-code-input');
    if (joinInput) {
      joinInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && joinInput.value.trim()) {
          this.game.joinMultiplayerRoom(joinInput.value);
        }
      });
    }

    const chatForm = this.root.querySelector<HTMLFormElement>('#chat-form');
    if (chatForm) {
      chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = this.root.querySelector<HTMLInputElement>('#chat-input');
        if (!input) return;
        const text = input.value.trim();
        if (!text) return;
        this.game.sendChat(text);
        input.value = '';
      });
    }

    this.root.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
      const action = el.dataset.action!;
      const playerId = Number(el.dataset.player);

      if (el.tagName === 'INPUT') {
        const inputEl = el as HTMLInputElement;
        if (action === 'set-custom-color') {
          inputEl.addEventListener('change', () => {
            this.game.updateBallConfig(playerId, { color: inputEl.value });
          });
          return;
        }
        inputEl.addEventListener('input', () => {
          const val = Number(inputEl.value);
          if (action === 'set-weight') {
            this.game.updateBallConfig(playerId, { weight: val }, false);
            const label = this.root.querySelector<HTMLElement>(`#weight-val-${playerId}`);
            if (label) {
              label.textContent = `${formatRelativePercent(val)} · ${ballWeightToMass(val).toFixed(1)}kg`;
            }
          } else if (action === 'set-size') {
            this.game.updateBallConfig(playerId, { size: val }, false);
            const label = this.root.querySelector<HTMLElement>(`#size-val-${playerId}`);
            if (label) {
              label.textContent = `${formatRelativePercent(val)} · ${ballSizeToRadius(val).toFixed(2)}m`;
            }
          } else if (action === 'set-angle') {
            this.game.setLaunchAngle(playerId, val);
          }
        });
        return;
      }

      el.addEventListener('click', () => {
        switch (action) {
          case 'start-single':
            this.game.startSinglePlayer();
            break;
          case 'create-multi':
            this.game.createMultiplayerRoom();
            break;
          case 'open-join':
            this.showJoinInput = !this.showJoinInput;
            this.renderTitle();
            if (this.showJoinInput) {
              this.root.querySelector<HTMLInputElement>('#join-code-input')?.focus();
            }
            break;
          case 'join-multi': {
            const codeInput = this.root.querySelector<HTMLInputElement>('#join-code-input');
            if (codeInput && codeInput.value.trim()) {
              this.game.joinMultiplayerRoom(codeInput.value);
            }
            break;
          }
          case 'go-title':
            this.game.returnToTitle();
            break;
          case 'copy-invite': {
            const url = `${window.location.origin}/?room=${encodeURIComponent(this.game.roomCode)}`;
            navigator.clipboard?.writeText(url).catch(() => {});
            this.copiedInvite = true;
            this.render();
            setTimeout(() => {
              this.copiedInvite = false;
              if (this.game.phase === 'lobby') this.render();
            }, 1800);
            break;
          }
          case 'toggle-mute':
            this.game.sound.setMuted(!this.game.sound.muted);
            this.render();
            break;
          case 'toggle-mountain-style':
            this.game.toggleMountainStyle();
            break;
          case 'new-mountain':
            this.game.generateNewMountain();
            break;
          case 'toggle-bot':
            this.game.toggleBot(playerId);
            break;
          case 'set-color':
            this.game.sound.playClick(600);
            this.game.updateBallConfig(playerId, { color: el.dataset.color! });
            break;
          case 'toggle-ready':
            this.game.toggleReady(playerId);
            break;
          case 'press-launch':
            this.game.pressLaunch(playerId);
            break;
          case 'set-cam':
            this.game.setCameraMode(el.dataset.cam as CameraMode);
            break;
          case 'force-finish':
            this.game.forceFinishRace();
            break;
          case 'race-again':
            this.game.raceAgainSameMountain();
            break;
          case 'back-lobby':
            this.game.returnToLobby();
            break;
        }
      });
    });
  }
}
