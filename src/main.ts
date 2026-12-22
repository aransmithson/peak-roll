import './style.css';
import { BallRaceGame } from './game';
import { GameUI } from './ui';

async function bootstrap() {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui-root') as HTMLElement;

  uiRoot.innerHTML = `
    <div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#f8fafc;font-family:Outfit,sans-serif;font-size:18px;font-weight:700;">
      Generating Procedural Mountain &amp; Physics World...
    </div>
  `;

  let ui: GameUI | null = null;
  const game = new BallRaceGame(
    canvas,
    () => ui?.render(),
    () => ui?.updateLiveHud()
  );

  ui = new GameUI(uiRoot, game);
  await game.init();
  ui.render();
}

bootstrap().catch((err) => {
  console.error('Failed to start PEAK ROLL:', err);
});
