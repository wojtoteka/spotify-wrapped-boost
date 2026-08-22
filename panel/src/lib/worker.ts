/**
 * Uruchamianie i zatrzymywanie procesu workera z panelu.
 *
 * To jedyne miejsce, w ktorym panel wychodzi poza baze danych i dotyka
 * bezposrednio systemu operacyjnego. Reszta sterowania (pauza, wznowienie)
 * idzie przez tabele `control`, bo dziala nawet wtedy, gdy panel i worker
 * stoja na roznych maszynach. Start procesu z natury tak nie umie: panel
 * moze uruchomic wylacznie workera stojacego obok siebie, na tym samym
 * systemie plikow.
 *
 * Worker uruchomiony stad nalezy do panelu i konczy prace razem z nim.
 * Zamkniecie panelu ma znaczyc to, na co wyglada: bez tego ktos zamyka okno
 * w przekonaniu, ze wylaczyl program, a ten gra dalej w tle - bez zadnego
 * sladu na ekranie. Sam mechanizm siedzi po stronie workera (src/util/owner.ts),
 * bo panel ubity twardo nie ma jak wydac ostatniego polecenia; tutaj zostaje
 * przekazanie numeru procesu i zapis, ktorego workera panel prowadzi.
 * Workera odpalonego recznie (`npm start`) ani przez PM2 to nie dotyczy -
 * tamten nie ma wlasciciela i zyje wlasnym zyciem.
 *
 * Skoro obietnicy dotrzymuje worker, a nie panel, panel jej nie zaklada, tylko
 * jej slucha: po starcie czeka na potwierdzenie nadzoru i workera, ktory milczy,
 * zatrzymuje od razu. Cicha porazka tego mechanizmu wygladalaby bowiem dokladnie
 * tak, jak sytuacja, ktorej ma zapobiegac.
 *
 * Zrodlem prawdy o tym, czy worker dziala, jest ten sam plik blokady
 * (data/worker.lock), ktorego worker uzywa do pilnowania pojedynczej
 * instancji. Dzieki temu panel i worker nigdy nie maja dwoch roznych zdan
 * na temat tego, czy proces zyje - lacznie z regula swiezosci: zywy worker
 * odswieza blokade co pol minuty, wiec plik nietkniety od kilku minut
 * pochodzi po martwym procesie, nawet jesli system zdazyl oddac jego numer
 * czemus innemu.
 */
import 'server-only';
import { execFile, spawn } from 'node:child_process';
import { existsSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import { panelEnv } from './env';
import { execute } from './db';

/** Panel dziala z katalogu panel/, projekt workera lezy pietro wyzej. */
const projectRoot = resolve(process.cwd(), '..');

/** Dokladnie to, co uruchamia `npm start` w katalogu glownym. */
const entryFile = resolve(projectRoot, 'dist', 'index.js');

const lockFile = resolve(panelEnv.dataDir, 'worker.lock');

/**
 * Zapis o tym, ktorego workera panel prowadzi. Czyta go worker, zeby odroznic
 * zywego wlasciciela od procesu, ktoremu system oddal numer po panelu.
 * Ta sama nazwa jest w src/util/owner.ts, po obu stronach musi pozostac zgodna.
 */
const ownerFile = resolve(panelEnv.dataDir, 'worker-owner.json');

/**
 * Potwierdzenie nadzoru pisane przez workera.
 *
 * Panel obiecuje, ze uruchomiony przez niego worker skonczy prace razem z nim,
 * ale sam nie ma jak tej obietnicy dotrzymac - caly mechanizm siedzi po stronie
 * workera. Dlatego pyta go o zdanie zamiast zakladac. Worker, ktory nie
 * potwierdzi, przezylby panel po cichu, a to jest dokladnie to, czemu ten
 * mechanizm ma zapobiegac.
 *
 * Ta sama nazwa jest w src/util/owner.ts, po obu stronach musi pozostac zgodna.
 */
const ackFile = resolve(panelEnv.dataDir, 'worker-owner.ack');

/**
 * Prosba o porzadne zatrzymanie. Panel zostawia workerowi kartke, a ten zamyka
 * sie sam - domyka sesje, zapisuje statystyki, zamyka przegladarke.
 * Ta sama nazwa jest w src/util/stop.ts, po obu stronach musi pozostac zgodna.
 */
const stopFile = resolve(panelEnv.dataDir, 'worker.stop');

/**
 * Numer procesu, ktorego zycie wyznacza zycie panelu.
 *
 * Nie zawsze jest to `process.pid`: w trybie deweloperskim Next potrafi trzymac
 * obsluge zadan w procesie potomnym, wymienianym w trakcie pracy. Workera ma
 * zatrzymywac dopiero zamkniecie calego panelu, dlatego opakowanie
 * (panel/scripts/run-next.mjs) podaje w SWB_PANEL_PID swoj wlasny numer - ten
 * trwa dokladnie tyle, co panel. Bez opakowania zostaje wlasny proces.
 */
const panelPid = ((): number => {
  const declared = Number.parseInt(process.env.SWB_PANEL_PID ?? '', 10);
  return Number.isInteger(declared) && declared > 0 ? declared : process.pid;
})();

/**
 * Wyjscie standardowe workera. Swoje logi worker pisze sam do LOG_FILE,
 * ale bledy startu (zla konfiguracja, zajeta blokada) lecza na stdout,
 * zanim logger w ogole wstanie. Bez tego pliku panel nie mialby czym
 * wytlumaczyc nieudanego startu.
 */
const stdoutFile = resolve(panelEnv.dataDir, 'worker-stdout.log');

export interface WorkerProcess {
  running: boolean;
  pid: number | null;
  /** Czy worker jest zbudowany, bez dist/index.js nie ma czego uruchamiac. */
  built: boolean;
  /** Czy to panel go uruchomil, a wiec czy zniknie razem z panelem. */
  startedByPanel: boolean;
}

/**
 * Po jakim czasie bez odswiezenia blokada jest uznana za osierocona.
 * Odpowiednik LOCK_STALE_MS z src/util/lock.ts; worker odswieza plik co 30 s.
 */
const LOCK_STALE_MS = 150_000;

/** Ile czasu worker dostaje na potwierdzenie, ze pilnuje panelu. */
const ACK_TIMEOUT_MS = 10_000;

/**
 * Ile czasu worker dostaje na porzadne zatrzymanie po prosbie.
 * Domkniecie sesji i zamkniecie przegladarki to zwykle kilka sekund; dluzsze
 * czekanie oznacza, ze cos utknelo, i wtedy lepszy jest koniec twardy niz
 * panel czekajacy w nieskonczonosc.
 */
const GRACEFUL_STOP_MS = 30_000;

/** Czy proces o danym PID nadal zyje. Ta sama logika co w util/lock.ts. */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM oznacza, ze proces istnieje, ale nalezy do innego uzytkownika
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** PID z pliku blokady albo null, gdy blokady nie ma lub jest nieczytelna. */
function lockedPid(): number | null {
  try {
    const raw = readFileSync(lockFile, 'utf8');

    // Blokada z metadanymi umie sie odswiezac, wiec jej data modyfikacji jest
    // wiarygodna. Stara blokada (sam PID) takiej gwarancji nie daje, tam
    // zostajemy przy samym numerze procesu.
    if (raw.includes('"startedAt"') && Date.now() - statSync(lockFile).mtimeMs > LOCK_STALE_MS) {
      return null;
    }

    const pid = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Numer workera zapisany w znaczniku; null, gdy znacznika nie ma. */
function ownedWorkerPid(): number | null {
  try {
    const marker: unknown = JSON.parse(readFileSync(ownerFile, 'utf8'));
    const pid = (marker as { workerPid?: unknown }).workerPid;
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Oglasza, ze ten worker nalezy do tego panelu. */
function claimWorker(workerPid: number): void {
  try {
    writeFileSync(
      ownerFile,
      JSON.stringify({ workerPid, ownerPid: panelPid, startedAt: Date.now() }),
      'utf8',
    );
  } catch {
    // Brak zapisu nie jest powodem do przerwania startu: worker dostal numer
    // panelu w zmiennej srodowiskowej i to on jest wlasciwym nadzorem.
    // Znacznik tylko go doprecyzowuje.
  }
}

/** Zdejmuje znacznik i potwierdzenie, gdy panel przestaje prowadzic workera. */
function releaseWorker(): void {
  try {
    rmSync(ownerFile, { force: true });
    rmSync(ackFile, { force: true });
  } catch {
    // slady po martwym procesie i tak nie sa brane pod uwage
  }
}

/**
 * Czy worker o danym numerze potwierdzil, ze pilnuje tego panelu.
 * Liczy sie tylko potwierdzenie zlozone po jego starcie: plik po poprzednim
 * workerze nie mowi nic o tym, ktory chodzi teraz.
 */
function acknowledgedSupervision(workerPid: number, notBefore: number): boolean {
  try {
    const ack: unknown = JSON.parse(readFileSync(ackFile, 'utf8'));
    const { workerPid: pid, ownerPid, at } = ack as Record<string, unknown>;
    return pid === workerPid && ownerPid === panelPid && typeof at === 'number' && at >= notBefore;
  } catch {
    return false;
  }
}

/** Zostawia workerowi prosbe o porzadne zatrzymanie. */
function requestStop(pid: number, by: string): void {
  try {
    writeFileSync(stopFile, JSON.stringify({ pid, by, at: Date.now() }), 'utf8');
  } catch {
    // nieudany zapis oznacza tylko tyle, ze zostanie samo zakonczenie procesu
  }
}

/** Sprzata prosbe o zatrzymanie, zeby nie zastala kolejnego workera. */
function clearStopRequest(): void {
  try {
    rmSync(stopFile, { force: true });
  } catch {
    // kartka z cudzym numerem procesu i tak zostanie przez workera odrzucona
  }
}

/**
 * Konczy proces razem z calym drzewem potomkow (Windows).
 *
 * Chrome zwykle sam zauwaza, ze rura sterujaca do Playwrighta zamilkla, i konczy
 * prace za ubitym workerem. "Zwykle" jest tu jednak slowem kluczowym, a mowa
 * o ostatecznosci - o procesie, ktory nie zareagowal juz na nic. `/T` nie
 * polega na niczyjej dobrej woli i zabiera potomkow wprost, `/F` nie pyta
 * o zgode. Cena jest zadna, a stawka to ukryte okno grajace bez opiekuna.
 */
function killTree(pid: number): Promise<void> {
  return new Promise((done) => {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => done());
  });
}

/** Stan procesu workera widziany przez panel. */
export function readWorkerProcess(): WorkerProcess {
  const pid = lockedPid();
  const running = pid !== null && isProcessAlive(pid);

  return {
    running,
    pid: running ? pid : null,
    built: existsSync(entryFile),
    // znacznik po poprzednim, juz zamknietym workerze nie mowi nic o tym,
    // ktory chodzi teraz - liczy sie wylacznie zgodnosc z zywym numerem
    startedByPanel: running && ownedWorkerPid() === pid,
  };
}

/** Wpis do dziennika zdarzen, zeby bylo wiadomo, kto ruszal procesem. */
async function recordEvent(kind: string, message: string): Promise<void> {
  try {
    await execute('INSERT INTO events (level, kind, message) VALUES (?, ?, ?)', [
      'info',
      kind,
      message.slice(0, 500),
    ]);
  } catch {
    // dziennik jest wygoda, a nie warunkiem sterowania procesem -
    // niedostepna baza nie moze blokowac zatrzymania workera
  }
}

/** Czeka, az warunek bedzie spelniony; zwraca false po przekroczeniu czasu. */
async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((done) => setTimeout(done, 200));
  }
  return check();
}

/** Ostatnie linie wyjscia workera, do wytlumaczenia nieudanego startu. */
async function tailStdout(lines = 6): Promise<string> {
  try {
    const text = await readFile(stdoutFile, 'utf8');
    return text.trimEnd().split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/** Wpisy z pliku .env albo pusty zestaw, gdy pliku nie ma lub jest nieczytelny. */
function readEnvFile(path: string): Record<string, string> {
  try {
    return parseDotenv(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Srodowisko dla workera, czyli to samo, co zobaczylby po `npm start`
 * w swiezo otwartym terminalu.
 *
 * Panel wczytuje glowny .env do wlasnego procesu raz, przy starcie, i od tej
 * pory trzyma jego migawke. Worker korzysta z dotenv, a ten z zalozenia nie
 * nadpisuje zmiennych juz obecnych w srodowisku - odziedziczona migawka
 * wygralaby wiec z plikiem i "Restart" oddawalby workera z ustawieniami
 * sprzed godzin, mimo ze .env dawno poprawiony. A po to wlasnie jest restart.
 * Dlatego plik jest czytany tutaj, na nowo, przy kazdym uruchomieniu, i to on
 * ma pierwszenstwo przed tym, co panel nosi w sobie.
 */
function workerEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };

  // panel/.env sluzy wylacznie panelowi; worker go nie czyta, wiec nie moze
  // go dostac takze tylnymi drzwiami, przez dziedziczone srodowisko
  for (const key of Object.keys(readEnvFile(resolve(process.cwd(), '.env')))) delete env[key];

  return { ...env, ...readEnvFile(resolve(projectRoot, '.env')) };
}

/**
 * Odpala proces i czeka, az sie zglosi. Bez wpisu w dzienniku i bez sprawdzania,
 * czy przypadkiem juz nie dziala - o to pytaja funkcje wyzej, bo kazda z nich
 * odpowiada na to inaczej (start protestuje, restart wlasnie po to zatrzymal
 * poprzedni proces).
 *
 * Proces jest odlaczony (detached) po to, zeby nie dostawal Ctrl+C razem
 * z panelem - urwanie go w polowie sesji byloby gorsze niz porzadne zamkniecie.
 * Nie znaczy to jednak, ze panel przezywa: worker dostaje w SWB_OWNER_PID numer
 * procesu panelu, pilnuje go i po jego zniknieciu zamyka sie sam, ta sama droga
 * co po Ctrl+C. Szczegoly w src/util/owner.ts.
 */
async function spawnWorker(): Promise<WorkerProcess> {
  if (!existsSync(entryFile)) {
    throw new Error(
      'Brak pliku dist/index.js, worker nie jest zbudowany.\n' +
        'Zbuduj go w katalogu glownym projektu:  npm run build',
    );
  }

  // kartka po poprzednim zatrzymaniu nie moze zatrzymac tego, co wlasnie wstaje
  clearStopRequest();

  const spawnedAt = Date.now();

  // stdout i stderr do pliku; bez tego wyjscie odlaczonego procesu przepada
  // i nieudany start byloby widac wylacznie jako "proces nie wstal"
  const out = openSync(stdoutFile, 'a');

  const child = spawn(process.execPath, [entryFile], {
    cwd: projectRoot, // worker czyta .env, music.json i data/ ze sciezek wzglednych
    detached: true,
    stdio: ['ignore', out, out],
    // .env czytany teraz, a nie migawka sprzed startu panelu; numer wlasciciela
    // dopisany na koncu, zeby wpis w .env nie mial jak go podmienic
    env: { ...workerEnv(), SWB_OWNER_PID: String(panelPid) },
  });

  // Znacznik idzie od razu po starcie, na dlugo przed pierwszym sprawdzeniem
  // po stronie workera, wiec nie ma tu wyscigu.
  if (child.pid !== undefined) claimWorker(child.pid);

  let exitedEarly: number | null = null;
  child.on('exit', (code) => {
    exitedEarly = code ?? 0;
  });

  // worker zaklada blokade od razu po starcie, wiec jej pojawienie sie jest
  // dowodem, ze proces przeszedl walidacje konfiguracji i faktycznie ruszyl
  const started = await waitFor(() => exitedEarly !== null || readWorkerProcess().running, 15_000);

  child.unref();

  if (exitedEarly !== null) {
    const reason = await tailStdout();
    throw new Error(
      `Worker zakonczyl sie zaraz po starcie (kod ${exitedEarly}).` +
        (reason ? `\n\n${reason}` : '\nSzczegoly w data/worker-stdout.log'),
    );
  }

  if (!started) {
    throw new Error(
      'Worker nie zglosil sie w ciagu 15 sekund. Sprawdz data/worker-stdout.log i logi aplikacji.',
    );
  }

  const workerPid = readWorkerProcess().pid;

  // Panel obiecuje, ze ten worker skonczy prace razem z nim. Obietnicy dotrzymuje
  // worker, nie panel, wiec panel musi ja od niego uslyszec zamiast zakladac.
  // Milczenie znaczy, ze zostalby po panelu proces grajacy bez okna, bez panelu
  // i bez oczywistego sposobu na zatrzymanie - czyli to, czemu ten mechanizm
  // ma zapobiegac.
  const supervised = await waitFor(
    () => workerPid !== null && acknowledgedSupervision(workerPid, spawnedAt),
    ACK_TIMEOUT_MS,
  );

  if (!supervised) {
    if (workerPid !== null) await terminate(workerPid);
    releaseWorker();
    throw new Error(
      'Worker wystartowal, ale nie potwierdzil, ze zakonczy prace razem z panelem. ' +
        'Zostal zatrzymany, zeby nie zostac w tle bez nadzoru.\n\n' +
        'Panel uruchamia skompilowany plik dist/index.js, a nie zrodla, wiec najczestsza ' +
        'przyczyna jest dist/ zbudowane przed powstaniem tego nadzoru.\n' +
        'Zbuduj workera na nowo w katalogu glownym projektu:  npm run build',
    );
  }

  return readWorkerProcess();
}

/**
 * Doprowadza proces workera do konca i czeka, az zniknie. Bez wpisu w dzienniku.
 *
 * Kolejnosc idzie od najlagodniejszego do ostatecznego, bo zatrzymanie to nie
 * to samo co ubicie. Worker poproszony po ludzku domyka biezaca sesje,
 * zapisuje statystyki, zamyka przegladarke i zwalnia blokade; worker ubity
 * zostawia to wszystko w polowie.
 *
 *   1. Kartka z prosba o zatrzymanie (src/util/stop.ts). Dziala na kazdym
 *      systemie tak samo, takze na Windowsie, gdzie sygnalow po prostu nie ma.
 *   2. SIGTERM, poza Windowsem. Ta sama droga co Ctrl+C, a dla workera, ktory
 *      juz sie zamyka, jest to polecenie "konczmy to teraz".
 *   3. Koniec twardy. Na Windowsie razem z drzewem potomkow, zeby zawieszony
 *      worker nie zostawil po sobie ukrytego okna przegladarki.
 *
 * Na Windowsie krok 2 jest pominiety celowo. `process.kill` konczy tam proces
 * natychmiast, wiec nie bylby lagodniejszy od kroku 3, a zostawialby Chrome.
 */
async function terminate(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) return; // zdazyl sam zniknac

  // Uprawnienia sprawdzamy od razu, zanim zacznie sie czekanie: bez nich zaden
  // z krokow nie zadziala, a czlowiek ma sie o tym dowiedziec teraz.
  try {
    process.kill(pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EPERM') {
      throw new Error(
        `Brak uprawnien do zatrzymania procesu ${pid}. ` +
          'Worker nalezy do innego uzytkownika - zatrzymaj go tak, jak zostal uruchomiony.',
      );
    }
  }

  try {
    requestStop(pid, 'panel');
    if (await waitFor(() => !isProcessAlive(pid), GRACEFUL_STOP_MS)) return;

    if (process.platform !== 'win32') {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // ESRCH znaczy tylko tyle, ze zdazyl zniknac; sprawdzi to warunek nizej
      }
      if (await waitFor(() => !isProcessAlive(pid), 20_000)) return;
    }

    // ostatecznosc, gdy proces zawisl i nie reaguje na zadna prosbe
    if (process.platform === 'win32') {
      await killTree(pid);
    } else {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // nawet nieudany SIGKILL nie zmienia tego, co panel ma teraz pokazac
      }
    }
    await waitFor(() => !isProcessAlive(pid), 5_000);
  } finally {
    // niezaleznie od tego, jak sie skonczylo: kartka nie moze zostac i zatrzymac
    // kolejnego workera zaraz po jego starcie
    clearStopRequest();
  }
}

/** Uruchamia workera, dokladnie tak jak `npm start`. */
export async function startWorker(by: string): Promise<WorkerProcess> {
  const current = readWorkerProcess();

  if (current.running) {
    throw new Error(`Worker juz dziala (PID ${current.pid}), nie ma czego uruchamiac.`);
  }

  const running = await spawnWorker();
  await recordEvent('panel_start', `Worker uruchomiony z panelu przez ${by} (PID ${running.pid})`);

  return running;
}

/** Zatrzymuje workera, odpowiednik Ctrl+C w terminalu. */
export async function stopWorker(by: string): Promise<WorkerProcess> {
  const current = readWorkerProcess();

  if (!current.running || current.pid === null) {
    throw new Error('Worker nie dziala, nie ma czego zatrzymywac.');
  }

  await terminate(current.pid);
  releaseWorker(); // panel nikogo juz nie prowadzi
  await recordEvent('panel_stop', `Worker zatrzymany z panelu przez ${by} (PID ${current.pid})`);

  return readWorkerProcess();
}

/**
 * Zatrzymuje workera i uruchamia go od nowa.
 *
 * Po co osobne polecenie, skoro sa juz stop i start: wiekszosc ustawien z .env
 * (godziny pracy, limit dobowy, powiadomienia, klucze do Web API) worker czyta
 * raz, przy starcie. Zmiana w pliku nie ma jak do niego dotrzec bez restartu,
 * a klikanie "Zatrzymaj", pilnowanie, az proces faktycznie zniknie, i dopiero
 * potem "Uruchom" to trzy okazje do pomylki zamiast jednej decyzji.
 *
 * Zatrzymany worker nie jest bledem: restart robi wtedy sam start. Panel woli
 * dokonczyc to, o co poproszono, niz protestowac, ze stan sie nie zgadza.
 */
export async function restartWorker(by: string): Promise<WorkerProcess> {
  const current = readWorkerProcess();

  // najpierw sprawdzenie budowy, potem zabijanie: nie wolno zostawic
  // uzytkownika z zatrzymanym workerem i komunikatem "nie ma czego uruchomic"
  if (!current.built) {
    throw new Error(
      'Brak pliku dist/index.js, worker nie jest zbudowany.\n' +
        'Zbuduj go w katalogu glownym projektu:  npm run build',
    );
  }

  const previousPid = current.pid;
  if (current.running && previousPid !== null) await terminate(previousPid);

  const running = await spawnWorker();
  await recordEvent(
    'panel_restart',
    `Worker zrestartowany z panelu przez ${by}` +
      (previousPid !== null ? ` (PID ${previousPid} -> ${running.pid})` : ` (PID ${running.pid})`),
  );

  return running;
}
