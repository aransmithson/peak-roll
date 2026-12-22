import './style.css';
import { BallRaceGame } from './game';
import { GameUI } from './ui';

function updateLoadingBar(percent: number, status: string) {
  const fill = document.getElementById('load-bar-fill');
  const text = document.getElementById('load-status-text');
  const pct = document.getElementById('load-pct');
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  if (fill) fill.style.width = `${clamped}%`;
  if (text) text.textContent = status;
  if (pct) pct.textContent = `${clamped}%`;
}

async function bootstrap() {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui-root') as HTMLElement;

  updateLoadingBar(8, 'Starting Peak Ballz...');
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  let ui: GameUI | null = null;
  const game = new BallRaceGame(
    canvas,
    () => ui?.render(),
    () => ui?.updateLiveHud()
  );

  ui = new GameUI(uiRoot, game);
  await game.init(updateLoadingBar);
  ui.render();
}

bootstrap().catch((err) => {
  console.error('Failed to start PEAK BALLZ:', err);
  const uiRoot = document.getElementById('ui-root');
  if (uiRoot) {
    const msg = err instanceof Error ? err.message : String(err);
    uiRoot.innerHTML = `
      <div style="position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#0b1726;color:#f8fafc;font-family:Outfit,system-ui,sans-serif;padding:24px;text-align:center;">
        <h2 style="font-size:24px;color:#f87171;">Could not load Peak Ballz</h2>
        <p style="max-width:440px;color:#cbd5e1;font-size:14px;">${msg}</p>
        <button onclick="location.reload()" style="padding:10px 20px;border-radius:10px;border:none;background:#38bdf8;color:#0b1726;font-weight:800;cursor:pointer;">Reload Game</button>
      </div>
    `;
  }
});
