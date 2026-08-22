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

/** Ile czasu Next dostaje na zamkniecie po Ctrl+C, zanim panel skonczy sam. */
const EXIT_DEADLINE_MS = 10_000;

/**
 * Ctrl+C dostaje cala grupa procesow, wiec Next i tak zostanie o nim
 * powiadomiony. Przechwycenie sygnalu sluzy tu jednemu: nie zginac przed
 * dzieckiem, zeby zdazyc powiedziec, co dzieje sie z workerem. Druga proba
 * konczy sprawe od razu, na wypadek gdyby Next sie zawiesil.
 *
 * Czekanie ma jednak termin, i to nie z niecierpliwosci. Zycie tego procesu
 * jest miara zycia panelu - to jego numer worker pilnuje jako wlasciciela
 * (src/util/owner.ts). Panel wiszacy w nieskonczonosc na niedomknietym Next
 * wygladalby dla workera na zywy, wiec granie szloby dalej mimo Ctrl+C.
 * Termin robi wiec to samo, co drugie nacisniecie Ctrl+C, tyle ze sam.
 */
function surviveFirstSignal() {
  let received = 0;

  const onSignal = () => {
    received += 1;
    if (received >= 2) leave(130);

    const deadline = setTimeout(() => leave(130), EXIT_DEADLINE_MS);
    deadline.unref?.();
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

/** Jedyne wyjscie z tego procesu: zawsze ze slowem o tym, co z workerem. */
function leave(code) {
  announceWorkerShutdown();
  process.exit(code);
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

  child.on('exit', (code) => leave(code ?? 0));

  return child;
}
