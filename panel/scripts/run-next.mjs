/**
 * Wspolne uruchamianie Next z poprawka na exFAT.
 *
 * Kazde wywolanie Next (dev, build, start) idzie przez ten helper, dzieki
 * czemu `scripts/exfat-readlink-fix.cjs` jest doladowany w procesie Next
 * i we wszystkich jego procesach potomnych. Szczegoly problemu opisane sa
 * w naglowku tamtego pliku.
 *
 * Ten proces jest takze miara zycia panelu. Trwa dokladnie tyle, co panel
 * (Next sam w sobie nie: w trybie deweloperskim potrafi wymieniac procesy
 * potomne w trakcie pracy), wiec to jego numer trafia do SWB_PANEL_PID
 * i dalej, do workera, jako numer wlasciciela. Worker uruchomiony z panelu
 * pilnuje tego numeru i konczy prace razem z nim - opisuje to src/util/owner.ts.
 */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { announceWorkerShutdown } from './farewell.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
// ukosniki w przod, bo NODE_OPTIONS traktuje `\` jako znak ucieczki i zjada go
const fixPath = resolve(scriptsDir, 'exfat-readlink-fix.cjs').replace(/\\/g, '/');

/** NODE_OPTIONS przyjmuje sciezki w cudzyslowach, wiec spacje sa bezpieczne. */
function withFix(nodeOptions) {
  const preload = `--require "${fixPath}"`;
  return nodeOptions ? `${nodeOptions} ${preload}` : preload;
}

/**
 * Ctrl+C dostaje cala grupa procesow, wiec Next i tak zostanie o nim
 * powiadomiony. Przechwycenie sygnalu sluzy tu jednemu: nie zginac przed
 * dzieckiem, zeby zdazyc powiedziec, co dzieje sie z workerem. Druga proba
 * konczy sprawe od razu, na wypadek gdyby Next sie zawiesil.
 */
function surviveFirstSignal() {
  let received = 0;

  const onSignal = () => {
    received += 1;
    if (received >= 2) process.exit(130);
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

export function runNext(args) {
  surviveFirstSignal();

  const child = spawn('npx', ['next', ...args], {
    stdio: 'inherit',
    shell: true,
    env: {
      ...process.env,
      NODE_OPTIONS: withFix(process.env.NODE_OPTIONS),
      // numer, ktorego worker bedzie pilnowal jako wlasciciela
      SWB_PANEL_PID: String(process.pid),
    },
  });

  child.on('exit', (code) => {
    announceWorkerShutdown();
    process.exit(code ?? 0);
  });

  return child;
}
