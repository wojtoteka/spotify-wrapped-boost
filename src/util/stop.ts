/**
 * Prosba o zatrzymanie workera zlozona przez plik.
 *
 * Po co osobny kanal, skoro jest SIGTERM: na Windowsie sygnalow nie ma.
 * `process.kill(pid, 'SIGTERM')` konczy tam proces natychmiast, w polowie
 * zdania - biezaca sesja nie zostaje domknieta, statystyki nie trafiaja do
 * bazy, blokada zostaje osierocona, a przegladarka potrafi zostac w pamieci
 * i grac dalej bez okna. Ubicie procesu nie jest zatrzymaniem programu.
 *
 * Plik dziala wszedzie tak samo: kto chce zatrzymac workera, zostawia mu
 * kartke, a worker sam zamyka sie tak, jak po Ctrl+C. Korzysta z tego panel
 * ("Zatrzymaj") i `npm run stop`.
 *
 * Kartka jest imienna - nosi numer procesu, do ktorego jest adresowana.
 * Bez tego zalegly plik po poprzednim zatrzymaniu ubijalby kolejnego workera
 * w sekunde po starcie.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Nazwa pliku z prosba o zatrzymanie. Ta sama jest w panel/src/lib/worker.ts,
 * po obu stronach musi pozostac zgodna.
 */
export const STOP_FILE = 'worker.stop';

/** Jak czesto worker zaglada, czy ktos nie prosi go o zatrzymanie. */
const CHECK_INTERVAL_MS = 2_000;

interface StopRequest {
  /** Numer workera, do ktorego prosba jest adresowana. */
  pid?: number;
  /** Kto prosil, do wpisu w logu. */
  by?: string;
  at?: number;
}

export function stopFilePath(dataDir: string): string {
  return resolve(dataDir, STOP_FILE);
}

/** Zostawia workerowi prosbe o zatrzymanie. */
export function requestStop(dataDir: string, pid: number, by: string): void {
  const request: StopRequest = { pid, by, at: Date.now() };
  writeFileSync(stopFilePath(dataDir), JSON.stringify(request), 'utf8');
}

/** Sprzata prosbe, np. gdy worker juz sie zatrzymal albo wlasnie wstaje. */
export function clearStopRequest(dataDir: string): void {
  try {
    rmSync(stopFilePath(dataDir), { force: true });
  } catch {
    // nieusunieta kartka najwyzej zostanie odrzucona po numerze procesu
  }
}

/** Tresc prosby albo null, gdy pliku nie ma lub jest nieczytelny. */
function readStopRequest(path: string): StopRequest | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as StopRequest;
  } catch {
    return null;
  }
}

export interface StopWatch {
  stop(): void;
}

/**
 * Pilnuje prosby o zatrzymanie i wola `onStop` dokladnie raz.
 *
 * Prosba bez numeru procesu jest uznana za skierowana do kazdego workera -
 * dzieki temu `npm run stop` dziala takze wtedy, gdy blokada nie mowi, kto
 * dokladnie gra.
 */
export function watchStopRequest(dataDir: string, onStop: (reason: string) => void): StopWatch {
  const path = stopFilePath(dataDir);

  // kartka sprzed startu tego procesu nie moze byc do niego adresowana:
  // numer w blokadzie proszacy poznaje dopiero po tym, jak worker ja zalozyl
  clearStopRequest(dataDir);

  let finished = false;

  const timer = setInterval(() => {
    if (finished) return;

    const request = readStopRequest(path);
    if (request === null) return;

    // prosba do kogos innego zostaje nietknieta - to nie nasza sprawa
    if (typeof request.pid === 'number' && request.pid !== process.pid) return;

    finished = true;
    clearInterval(timer);
    clearStopRequest(dataDir);

    onStop(request.by ? `Prosba o zatrzymanie (${request.by})` : 'Prosba o zatrzymanie');
  }, CHECK_INTERVAL_MS);

  // odpiety timer nie przedluza zycia procesu ani o chwile
  timer.unref?.();

  return {
    stop(): void {
      finished = true;
      clearInterval(timer);
    },
  };
}
