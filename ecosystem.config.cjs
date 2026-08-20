/**
 * Konfiguracja PM2 — trzy procesy trzymane przy zyciu na VPS.
 *
 *   swa-xvfb   wirtualny ekran :99
 *   swa-worker wlasciwy program (odtwarzanie)
 *   swa-panel  panel webowy (tylko przy PANEL=true)
 *
 * Dlaczego wirtualny ekran, a nie tryb headless:
 * Spotify odtwarza muzyke przez Widevine (DRM), a ten nie dziala w Chromie
 * uruchomionym bezokiennie. Rozwiazaniem jest normalny Chrome rysujacy
 * na ekranie, ktorego nikt nie oglada. Dzwiek jest wyciszony flaga --mute-audio,
 * wiec karta dzwiekowa na serwerze nie jest do niczego potrzebna.
 *
 * Uruchomienie:
 *   pm2 start ecosystem.config.cjs
 *   pm2 save && pm2 startup     # start po restarcie maszyny
 *   pm2 logs swa-worker
 */
const path = require('node:path');

const root = __dirname;
const DISPLAY = ':99';

/** Panel startuje tylko wtedy, gdy jest wlaczony w .env. */
function panelEnabled() {
  try {
    const raw = require('node:fs').readFileSync(path.join(root, '.env'), 'utf8');
    const match = /^\s*PANEL\s*=\s*(.+)$/m.exec(raw);
    if (!match) return false;
    return ['true', '1', 'yes', 'tak', 'on'].includes(match[1].trim().toLowerCase());
  } catch {
    return false;
  }
}

const apps = [
  {
    name: 'swa-xvfb',
    script: 'Xvfb',
    args: `${DISPLAY} -screen 0 1440x900x24 -nolisten tcp -ac`,
    cwd: root,
    autorestart: true,
    max_restarts: 50,
    restart_delay: 2000,
    out_file: path.join(root, 'logs', 'xvfb.out.log'),
    error_file: path.join(root, 'logs', 'xvfb.err.log'),
  },
  {
    name: 'swa-worker',
    script: path.join(root, 'dist', 'index.js'),
    cwd: root,
    // jedna instancja i ani jednej wiecej — dwie kopie grajace na jednym koncie
    // to najprostszy sposob na sciagniecie na siebie uwagi Spotify
    instances: 1,
    exec_mode: 'fork',

    autorestart: true,
    // proces konczacy sie bledem podnosi sie z rosnaca zwloka zamiast
    // wpadac w petle restartow co sekunde
    exp_backoff_restart_delay: 5000,
    max_restarts: 100,
    // restart po przekroczeniu pamieci ratuje przed wyciekami w dlugiej pracy
    max_memory_restart: '900M',
    kill_timeout: 20000,

    env: {
      NODE_ENV: 'production',
      DISPLAY,
    },

    out_file: path.join(root, 'logs', 'worker.out.log'),
    error_file: path.join(root, 'logs', 'worker.err.log'),
    merge_logs: true,
    time: true,
  },
];

if (panelEnabled()) {
  apps.push({
    name: 'swa-panel',
    script: 'npm',
    args: 'run start',
    cwd: path.join(root, 'panel'),
    instances: 1,
    exec_mode: 'fork',
    autorestart: true,
    exp_backoff_restart_delay: 5000,
    max_restarts: 100,
    max_memory_restart: '600M',
    env: { NODE_ENV: 'production' },
    out_file: path.join(root, 'logs', 'panel.out.log'),
    error_file: path.join(root, 'logs', 'panel.err.log'),
    merge_logs: true,
    time: true,
  });
}

module.exports = { apps };
