import { BallRaceGame } from './game';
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

  constructor(root: HTMLElement, game: BallRaceGame) {
    this.root = root;
    this.game = game;
    window.addEventListener('keydown', this.handleKeyDown);
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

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
      if (e.key === ' ') {
        e.preventDefault();
        this.game.requestNudge();
      } else if (e.key === '1') this.game.setCameraMode('p0');
      else if (e.key === '2') this.game.setCameraMode('p1');
      else if (e.key === '3') this.game.setCameraMode('p2');
      else if (e.key === '4') this.game.setCameraMode('p3');
      else if (e.key === '0' || e.key === 'l' || e.key === 'L') this.game.setCameraMode('leader');
      else if (e.key === 'f' || e.key === 'F') this.game.setCameraMode('free');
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

      const boardEl = this.root.querySelector<HTMLElement>('#live-leaderboard');
      if (boardEl) boardEl.innerHTML = this.buildLeaderboardRows();

      const nudgeEl = this.root.querySelector<HTMLElement>('#nudge-slot');
      if (nudgeEl) {
        const stuckId = this.game.getStuckHumanPlayerId();
        if (stuckId >= 0) {
          const sp = this.game.players[stuckId];
          const onCd = sp.nudgeCooldown > 0;
          nudgeEl.innerHTML = `
            <button
              class="btn btn-nudge"
              data-action="nudge-ball"
              data-player="${sp.id}"
              ${onCd ? 'disabled' : ''}
            >
              ⚡ ${onCd ? `Nudge (${sp.nudgeCooldown.toFixed(1)}s)` : `NUDGE ${sp.name.toUpperCase()}! (Space)`}
              <span class="nudge-count">${sp.nudgesLeft} left</span>
            </button>
          `;
          nudgeEl.querySelector<HTMLElement>('[data-action="nudge-ball"]')?.addEventListener('click', () => {
            this.game.requestNudge(sp.id);
          });
        } else {
          nudgeEl.innerHTML = '';
        }
      }
    }
  }

  private renderTopBar(extraRightHtml = ''): string {
    const roomBadge =
      this.game.mode === 'multi' && this.game.roomCode
        ? `<span class="room-pill">ROOM ${escapeHtml(this.game.roomCode)}</span>
           <button class="btn btn-ghost btn-sm" data-action="copy-invite">
             ${this.copiedInvite ? '✓ Copied!' : '📋 Invite Link'}
           </button>`
        : '';

    return `
      <header class="top-bar">
        <div class="brand">
          <span class="brand-badge">PEAK ROLL</span>
          <span class="seed-pill">Mountain #${this.game.seed}</span>
          ${roomBadge}
        </div>
        <div class="top-actions">
          ${extraRightHtml}
          <button class="btn btn-ghost" data-action="toggle-mute">
            ${this.game.sound.muted ? '🔇 Muted' : '🔊 Sound'}
          </button>
        </div>
      </header>
    `;
  }

  private renderTitle(): void {
    const connecting = this.game.mpStatus === 'connecting';
    const errHtml = this.game.mpError
      ? `<div class="title-error">${escapeHtml(this.game.mpError)}</div>`
      : '';

    this.root.innerHTML = `
      <div class="title-overlay">
        <div class="title-card">
          <div class="title-kicker">360° PROCEDURAL MOUNTAIN RACING</div>
          <h1 class="title-logo">PEAK ROLL</h1>
          <p class="title-desc">
            Customize your ball's size, weight &amp; color, pick any downward trail around the 360° summit, and race to the finish ring!
          </p>

          <div class="title-field">
            <label for="player-name-input">YOUR RACER NAME</label>
            <input
              id="player-name-input"
              type="text"
              maxlength="18"
              value="${escapeHtml(this.game.playerName)}"
              placeholder="Enter your name..."
            />
          </div>

          <div class="title-buttons">
            <button class="btn btn-primary btn-lg" data-action="start-single" ${connecting ? 'disabled' : ''}>
              🏔️ Single Player (vs Bots)
            </button>
            <button class="btn btn-launch btn-lg" data-action="create-multi" ${connecting ? 'disabled' : ''}>
              ${connecting ? '⏳ Connecting...' : '🌐 Create Multiplayer Room'}
            </button>
          </div>

          <div class="join-row">
            <input
              id="join-code-input"
              type="text"
              maxlength="10"
              placeholder="Room Code (e.g. ALP42)"
              value="${escapeHtml(this.game.roomCode)}"
            />
            <button class="btn btn-secondary" data-action="join-multi" ${connecting ? 'disabled' : ''}>
              🔑 Join Room
            </button>
          </div>

          ${errHtml}
        </div>
      </div>
    `;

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
                <span class="color-dot" style="background:${p.config.color}"></span>
                <strong>${escapeHtml(p.name)}</strong>
                ${isMe ? '<span class="you-tag">YOU</span>' : ''}
              </div>
              <button
                class="pill-toggle ${p.isBot ? 'bot' : 'human'}"
                data-action="toggle-bot"
                data-player="${p.id}"
                ${!canToggleBot ? 'disabled' : ''}
              >
                ${p.isBot ? '🤖 Bot' : '👤 Human'}
              </button>
            </div>

            <div class="color-picker-row">
              <div class="swatch-row">${swatches}</div>
              <label class="custom-color-wrap" title="Pick any custom color">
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
                <span>Weight (±50%)</span>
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
                <span>Size (±50%)</span>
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
                  ? `<div class="bot-ready-badge">✓ Bot Ready</div>`
                  : canEdit
                    ? `<button class="btn ${p.ready ? 'btn-ready-on' : 'btn-primary'} btn-full" data-action="toggle-ready" data-player="${p.id}">
                        ${p.ready ? '✓ Ready! (Cancel)' : 'Ready Up'}
                      </button>`
                    : `<div class="bot-ready-badge" style="opacity:0.85">${p.ready ? '✓ Player Ready' : 'Customizing...'}</div>`
              }
            </div>
          </div>
        `;
      })
      .join('');

    const newMtnBtn = this.game.isHost()
      ? `<button class="btn btn-secondary" data-action="new-mountain">🏔️ New Mountain</button>`
      : '';

    this.root.innerHTML = `
      ${this.renderTopBar(
        `${newMtnBtn}<button class="btn btn-ghost" data-action="go-title">← Title</button>`
      )}

      <aside class="chat-panel">
        <div class="chat-header">
          <span>💬 LOBBY CHAT</span>
          <span class="chat-mode-tag">${isMulti ? 'LIVE ROOM' : 'LOCAL'}</span>
        </div>
        <div id="chat-messages" class="chat-messages">${this.buildChatItems()}</div>
        <form id="chat-form" class="chat-form">
          <input id="chat-input" type="text" maxlength="200" placeholder="Type a message..." autocomplete="off" />
          <button type="submit" class="btn btn-primary btn-sm">Send</button>
        </form>
      </aside>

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
          <span class="color-dot" style="background:${p.config.color}"></span>
          <span>${escapeHtml(p.name)}</span>
          <span class="chip-state">${p.launched ? '✓ Locked' : p.id === active.id ? 'Aiming' : 'Waiting'}</span>
        </div>
      `
      )
      .join('');

    const backBtn = this.game.isHost()
      ? `<button class="btn btn-ghost" data-action="back-lobby">← Lobby</button>`
      : '';

    this.root.innerHTML = `
      ${this.renderTopBar(backBtn)}

      <section class="aim-panel">
        <div class="status-chips">${statusChips}</div>

        <div class="aim-controls">
          <div class="aim-header">
            <div class="aim-player-tag">
              <span class="color-dot" style="background:${active.config.color}"></span>
              <strong>${escapeHtml(active.name)}</strong> — ${
                canAim ? 'Choose 360° Launch Direction' : 'Waiting for other players to launch...'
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
            <span class="key-hint">Keys: <strong>A / D</strong> or <strong>← / →</strong> to rotate 360° • <strong>Space</strong> to Launch • Drag to scout trails</span>
            <button
              class="btn btn-launch"
              data-action="press-launch"
              data-player="${active.id}"
              ${!canAim ? 'disabled' : ''}
            >
              ${canAim ? `🚀 LAUNCH ${escapeHtml(active.name.toUpperCase())}` : '✓ LOCKED IN'}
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

  private buildLeaderboardRows(): string {
    const sorted = this.getSortedPlayers();
    return sorted
      .map((p, idx) => {
        const pct = Math.round(p.progress * 100);
        const kmh = Math.round(p.currentSpeed * 3.6);
        let statusText = `${pct}% • ${kmh} km/h`;
        let rowClass = '';

        if (p.status === 'finished') {
          const medal = p.finishRank === 1 ? '🥇' : p.finishRank === 2 ? '🥈' : p.finishRank === 3 ? '🥉' : `#${p.finishRank}`;
          statusText = `${medal} ${formatTime(p.finishTime)}`;
          rowClass = 'is-finished';
        } else if (p.status === 'dnf') {
          statusText = `⛔ ${p.dnfReason || 'DNF'} (${formatTime(p.dnfTime)})`;
          rowClass = 'is-dnf';
        }

        return `
          <div class="lb-row ${rowClass}">
            <div class="lb-top">
              <div class="lb-name">
                <span class="lb-pos">${idx + 1}</span>
                <span class="color-dot" style="background:${p.config.color}"></span>
                <span>${escapeHtml(p.name)}</span>
              </div>
              <span class="lb-stat mono">${statusText}</span>
            </div>
            <div class="lb-bar-track">
              <div class="lb-bar-fill" style="width:${pct}%; background:${p.config.color}"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  private renderRacing(): void {
    const winner = this.game.players.find((p) => p.finishRank === 1);
    const camModes: Array<{ mode: CameraMode; label: string }> = [
      { mode: 'leader', label: 'Auto Leader' },
      { mode: 'p0', label: 'P1' },
      { mode: 'p1', label: 'P2' },
      { mode: 'p2', label: 'P3' },
      { mode: 'p3', label: 'P4' },
      { mode: 'free', label: 'Free Cam' },
    ];

    const camButtons = camModes
      .map(
        (c) => `
          <button
            class="cam-pill ${this.game.cameraMode === c.mode ? 'active' : ''}"
            data-action="set-cam"
            data-cam="${c.mode}"
          >
            ${c.label}
          </button>
        `
      )
      .join('');

    this.root.innerHTML = `
      <div class="race-hud">
        <aside class="leaderboard-panel">
          <div class="lb-title">RACE STANDINGS</div>
          <div id="live-leaderboard">${this.buildLeaderboardRows()}</div>
        </aside>

        <div class="race-clock-wrap">
          <div id="race-clock" class="race-clock mono">${formatTime(this.game.raceTime)}</div>
          ${
            winner
              ? `<div class="winner-toast">🏆 ${escapeHtml(winner.name)} WINS in ${formatTime(winner.finishTime)}!</div>`
              : ''
          }
        </div>

        <div class="race-top-right">
          <button class="btn btn-ghost" data-action="toggle-mute">
            ${this.game.sound.muted ? '🔇' : '🔊'}
          </button>
          <button class="btn btn-secondary" data-action="force-finish">
            Finish &amp; Results
          </button>
        </div>

        <div id="nudge-slot" class="nudge-slot"></div>

        <div class="camera-bar">
          <span class="cam-label">CAM:</span>
          ${camButtons}
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private renderResults(): void {
    const sorted = this.getSortedPlayers();
    const winner = sorted[0];
    const hasWinner = winner && winner.status === 'finished';

    const rowsHtml = sorted
      .map((p, idx) => {
        const mass = ballWeightToMass(p.config.weight).toFixed(1);
        const radius = ballSizeToRadius(p.config.size).toFixed(2);
        const topKmh = Math.round(p.maxSpeed * 3.6);
        const place =
          p.status === 'finished'
            ? p.finishRank === 1
              ? '🥇 1st'
              : p.finishRank === 2
                ? '🥈 2nd'
                : p.finishRank === 3
                  ? '🥉 3rd'
                  : `${p.finishRank}th`
            : '⛔ DNF';

        const timeDisplay =
          p.status === 'finished'
            ? formatTime(p.finishTime)
            : `${formatTime(p.dnfTime)} (${p.dnfReason || 'Stopped'})`;

        return `
          <tr class="${idx === 0 && hasWinner ? 'winner-row' : ''}">
            <td class="place-cell">${place}</td>
            <td>
              <div class="table-player">
                <span class="color-dot" style="background:${p.config.color}"></span>
                <strong>${escapeHtml(p.name)}</strong>
              </div>
            </td>
            <td class="mono">${mass}kg • ${radius}m</td>
            <td class="mono">${topKmh} km/h</td>
            <td class="mono">${Math.round(p.progress * 100)}%</td>
            <td class="mono time-cell">${timeDisplay}</td>
          </tr>
        `;
      })
      .join('');

    const hostControls = this.game.isHost()
      ? `
        <button class="btn btn-primary" data-action="race-again">🔁 Race Again (Same Mountain)</button>
        <button class="btn btn-secondary" data-action="new-mountain">🏔️ New Mountain</button>
        <button class="btn btn-ghost" data-action="back-lobby">⚙️ Back to Lobby</button>
      `
      : `<span class="waiting-host-note">Waiting for Room Host to start next race...</span>
         <button class="btn btn-ghost" data-action="go-title">← Leave Room</button>`;

    this.root.innerHTML = `
      ${this.renderTopBar()}
      <div class="results-backdrop">
        <div class="results-modal">
          <div class="results-header">
            <div class="results-kicker">MOUNTAIN #${this.game.seed} • RACE COMPLETE</div>
            <h2>
              ${
                hasWinner
                  ? `🏆 ${escapeHtml(winner.name)} Wins the Mountain!`
                  : 'All Balls Stopped Before the Finish!'
              }
            </h2>
            ${
              hasWinner
                ? `<p class="results-sub">Winning Time: <strong class="mono">${formatTime(winner.finishTime)}</strong></p>`
                : ''
            }
          </div>

          <table class="results-table">
            <thead>
              <tr>
                <th>Place</th>
                <th>Racer</th>
                <th>Ball Specs</th>
                <th>Top Speed</th>
                <th>Distance</th>
                <th>Run Time</th>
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
    // Title screen inputs
    const nameInput = this.root.querySelector<HTMLInputElement>('#player-name-input');
    if (nameInput) {
      nameInput.addEventListener('input', () => {
        this.game.setPlayerName(nameInput.value);
      });
    }

    // Lobby chat form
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
            this.game.sound.muted = !this.game.sound.muted;
            this.render();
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
