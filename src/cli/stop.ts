/**
 * npm run stop, zatrzymanie dzialajacego workera z wiersza polecen.
 *
 * Po co osobne polecenie, skoro jest Ctrl+C i przycisk w panelu: bo zdarza sie,
 * ze nie ma ani jednego, ani drugiego. Worker uruchomiony z panelu chodzi
 * w tle, bez wlasnego okna, a jego przegladarka jest ukryta poza ekranem
 * (HIDE_BROWSER_WINDOW). Gdy panel zniknie - zamkniety, ubity, przewrocony
 * bledem - zostaje proces, ktorego nie widac i nie ma czym zatrzymac.
 * Menedzer zadan nie jest odpowiedzia: ubity worker nie domknie sesji, nie
 * zapisze statystyk i zostawi po sobie grajaca przegladarke.
 *
 * Polecenie dziala na kazdego workera, niezaleznie od tego, jak zostal
 * uruchomiony, i zawsze prosi go najpierw o porzadne zamkniecie.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { LOCK_STALE_MS } from '../util/lock.js';
import { clearStopRequest, requestStop } from '../util/stop.js';

/** Ile czasu worker dostaje na porzadne zamkniecie, zanim uznamy je za nieudane. */
const WAIT_MS = 60_000;

/** Jak czesto sprawdzac, czy proces juz zniknal. */
const POLL_MS = 500;

/**
 * Katalog danych bez pelnej walidacji konfiguracji.
 *
 * `loadEnv()` przerywa prace, gdy w .env brakuje czegokolwiek - a zatrzymanie
 * musi dzialac takze wtedy, gdy plik jest w trakcie poprawiania. Worker
 * uruchomil sie kiedys z poprawna konfiguracja i jego blokada lezy tam, gdzie
 * powinna; do jej znalezienia wystarczy jedna wartosc.
 */
function dataDir(): string {
  loadDotenv();
  return resolvePath(process.env.DATA_DIR?.trim() || './data');
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM oznacza, ze proces istnieje, ale nalezy do innego uzytkownika
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Numer dzialajacego workera albo null, gdy zaden nie dziala.
 *
 * Sam PID nie wystarcza: system potrafi oddac numer po zamknietym procesie
 * czemus zupelnie innemu. Zywy worker odswieza blokade co pol minuty, wiec
 * plik nietkniety od kilku minut pochodzi po martwym procesie - i wtedy
 * numer w nim nie nalezy juz do nikogo, kogo mielibysmy zatrzymywac.
 */
function runningWorkerPid(lockFile: string): number | null {
  if (!existsSync(lockFile)) return null;

  const raw = readFileSync(lockFile, 'utf8');
  const pid = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(pid) || pid <= 0) return null;

  // starsza wersja workera nie odswiezala pliku, wiec brak swiezosci nie jest
  // tam zadnym dowodem - przy takiej blokadzie zostajemy przy samym PID-zie
  const refreshes = raw.includes('"startedAt"');
  if (refreshes && Date.now() - statSync(lockFile).mtimeMs > LOCK_STALE_MS) return null;

  return isProcessAlive(pid) ? pid : null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function main(): Promise<void> {
  const dir = dataDir();
  const lockFile = resolvePath(dir, 'worker.lock');
  const pid = runningWorkerPid(lockFile);

  if (pid === null) {
    // zalegla kartka po poprzednim zatrzymaniu tylko myli, a przy okazji
    // moglaby ubic kolejnego workera zaraz po jego starcie
    clearStopRequest(dir);
    console.log('Worker nie dziala, nie ma czego zatrzymywac.');
    return;
  }

  console.log(`Prosze workera (PID ${pid}) o zatrzymanie...`);
  requestStop(dir, pid, 'npm run stop');

  const startedAt = Date.now();
  let announced = false;

  while (Date.now() - startedAt < WAIT_MS) {
    if (!isProcessAlive(pid)) {
      console.log('Worker zatrzymany. Sesja domknieta, statystyki zapisane.');
      return;
    }

    // czekanie bez slowa wyglada jak zawieszenie, a domykanie sesji
    // i zamykanie przegladarki potrafi zajac kilkanascie sekund
    if (!announced && Date.now() - startedAt > 5_000) {
      announced = true;
      console.log('Domyka biezaca sesje i zamyka przegladarke, chwile to potrwa...');
    }

    await sleep(POLL_MS);
  }

  clearStopRequest(dir);
  console.error(
    `Worker (PID ${pid}) nie zatrzymal sie w ciagu ${WAIT_MS / 1_000} s.\n` +
      'Sprawdz logi programu. Jesli proces zawisl na dobre, zakoncz go razem\n' +
      'z przegladarka:\n' +
      (process.platform === 'win32'
        ? `  taskkill /PID ${pid} /T /F`
        : `  kill -9 ${pid}`),
  );
  process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error('Nie udalo sie zatrzymac workera:', err instanceof Error ? err.message : err);
  process.exit(1);
});
