/**
 * Orkiestrator, glowna petla programu.
 *
 * Jeden obieg petli to jedna decyzja: czy wolno teraz grac, a jesli tak,
 * to co i jak dlugo. Kolejnosc bramek jest istotna i celowa:
 *
 *   1. pauza z panelu      , czlowiek ma zawsze pierwszenstwo,
 *   2. okno doby           , godziny pracy albo godziny ciszy (wzajemnie sie wykluczaja),
 *   3. limit dobowy        , twardy sufit minut,
 *   4. inne urzadzenie konta, jesli wlasciciel sam czegos slucha, ustepujemy,
 *   5. sesja + przerwa     , wlasciwe odtwarzanie.
 *
 * Bledy nie koncza procesu: kazdy obieg jest osobno chroniony, a po serii
 * niepowodzen orkiestrator przeladowuje przegladarke od zera.
 *
 * Drugi, rownolegly watek tego pliku to WIDOCZNOSC. Program z natury spedza
 * wiekszosc doby na czekaniu, a czekanie w ciszy jest nieodroznialne od
 * zawieszenia. Dlatego kazda dluga faza melduje postep w logu, a niezalezny
 * od niej heartbeat odswieza slad w bazie, zeby panel nigdy nie wmawial
 * awarii procesowi, ktory po prostu ma teraz nic nie robic.
 */
import type { Env } from '../config/env.js';
import type {
  NowPlaying,
  Playlist,
  SessionCounters,
  StatusSnapshot,
  WorkerState,
} from '../types.js';
import type { Logger } from '../util/logger.js';
import type { Notifier } from '../util/notifier.js';
import type { Recorder } from '../db/repository.js';
import { ProgressTicker, withProgress } from '../util/progress.js';
import { chance, randomInt } from '../util/random.js';
import {
  HOUR,
  MINUTE,
  SECOND,
  formatDuration,
  nextMidnight,
  sleep,
  withTimeout,
} from '../util/time.js';
import { checkWidevine, launchBrowser, type BrowserSession } from './browser.js';
import { ensureLoggedIn } from './auth.js';
import type { HealthMonitor, HealthReport } from './health.js';
import { PlaybackError, SpotifyPlayer } from './player.js';
import { PlaylistPicker } from './picker.js';
import type { StateStore } from './state.js';
import {
  DEVICE_PERSONAS,
  personaSessionMinutes,
  personaShouldSeek,
  personaShouldSkip,
  personaVolume,
  pickPersona,
  type DevicePersona,
} from './persona.js';
import {
  activeStartsAt,
  clampSessionToBudget,
  describeWindow,
  isActiveNow,
  isQuietNow,
  minutesLeftInWindow,
  planBreak,
  quietEndsAt,
  resolveActiveWindow,
  resolveQuietWindow,
} from './scheduler.js';

/** Persona zastepcza, gdy symulacja urzadzen jest wylaczona. */
const NEUTRAL_PERSONA: DevicePersona = {
  name: 'Web Player',
  kind: 'desktop',
  weight: 1,
  sessionScale: 1,
  skipScale: 1,
  seekChance: 0.05,
  volumeRange: [0.3, 0.5],
  preferredHours: [],
};

function emptyCounters(): SessionCounters {
  return { playedSeconds: 0, skips: 0, seeks: 0, microPauses: 0, recoveries: 0 };
}

/**
 * Jak czesto worker odswieza swoj slad w bazie, niezaleznie od tego, co robi.
 *
 * Panel uznaje workera za zywego, gdy wpis jest mlodszy niz piec minut.
 * Wczesniej status szedl do bazy WYLACZNIE przy zmianie fazy, wiec kazda
 * przerwa, cisza nocna czy ustepowanie urzadzeniu po pieciu minutach
 * zapalalo w panelu komunikat o braku kontaktu - przy programie pracujacym
 * dokladnie tak, jak zaplanowano.
 */
const HEARTBEAT_MS = 20 * SECOND;

/** Co ile mowic w logu, ze trwajaca sesja ma sie dobrze. */
const SESSION_PULSE_MS = 5 * MINUTE;

/** Jak czesto powtarzac w logu, ze pauza z panelu nadal obowiazuje. */
const PAUSE_NOTICE_MS = 5 * MINUTE;

/** Ile czasu dajemy przegladarce na zapis sesji i zamkniecie sie. */
const BROWSER_TEARDOWN_MS = 30 * SECOND;

/** Ile czekamy po zmianie celu Connect, zanim uznamy ja za prawdziwa. */
const HANDOVER_CONFIRM_MS = 4 * SECOND;

/**
 * Odstep miedzy meldunkami w trakcie dlugiego czekania.
 * Krotka przerwa zasluguje na czestszy sygnal niz cisza nocna - inaczej albo
 * program milczy pol godziny, albo zasypuje log przez cala noc.
 */
function waitReportInterval(totalMs: number): number {
  if (totalMs <= 30 * MINUTE) return 5 * MINUTE;
  if (totalMs <= 3 * HOUR) return 15 * MINUTE;
  return 30 * MINUTE;
}

/** Czym skonczyla sie sesja i co z tego wynika dla kolejnego obiegu. */
interface SessionOutcome {
  /** Powod zakonczenia, trafia takze do historii w bazie. */
  reason: string;
  /** Urzadzenie, ktore przejelo konto, gdy powodem byl konflikt. */
  foreignDevice: string | null;
  /** Ile sekund faktycznie zagralo, do decyzji o cofnieciu rejestracji. */
  playedSeconds: number;
  /** Czy sesja zdazyla trafic do licznika doby. */
  registered: boolean;
}

export class Orchestrator {
  private browser: BrowserSession | null = null;
  private player: SpotifyPlayer | null = null;
  private consecutiveFailures = 0;

  /** Zegar heartbeatu; null, gdy jeszcze nie ruszyl albo juz stanal. */
  private heartbeat: NodeJS.Timeout | null = null;

  /** Blokada przed nachodzeniem na siebie dwoch zapisow heartbeatu. */
  private beating = false;

  /** Ostatnio pokazana pauza z panelu, zeby nie powtarzac jej co kwadrans. */
  private pauseNotice = { signature: '', at: 0 };

  /** Wynik testu Widevine dla biezacej przegladarki; null = jeszcze nie sprawdzono. */
  private drmAvailable: boolean | null = null;

  /** Ostatnio opublikowana migawka, panel czyta ja z bazy. */
  private snapshot: StatusSnapshot = {
    state: 'starting',
    detail: 'Uruchamianie',
    playlistName: '',
    deviceName: '',
    trackTitle: '',
    trackArtist: '',
    phaseEndsAt: null,
    listenedTodayMinutes: 0,
    dailyLimitMinutes: 0,
    sessionsToday: 0,
    healthState: 'off',
    healthDetail: '',
    healthCheckedAt: null,
  };

  constructor(
    private readonly env: Env,
    private playlists: Playlist[],
    private picker: PlaylistPicker,
    private readonly state: StateStore,
    private readonly recorder: Recorder,
    private readonly notifier: Notifier,
    private readonly health: HealthMonitor,
    private readonly log: Logger,
    private readonly signal: AbortSignal,
  ) {}

  /**
   * Podmienia liste playlist bez restartu procesu.
   * Wolane, gdy panel zapisze nowe music.json, zmiana wchodzi w zycie
   * przy nastepnym losowaniu, biezaca sesja gra do konca.
   */
  reloadPlaylists(playlists: Playlist[]): void {
    this.playlists = playlists;
    this.picker = new PlaylistPicker(playlists, this.env.NO_REPEAT_WINDOW);
    this.log.info(`Przeladowano playlisty:\n  ${this.picker.describe()}`);
  }

  // ---------------------------------------------------------------- status

  /** Publikuje stan do bazy, zeby panel widzial go na zywo. */
  private async publish(patch: Partial<StatusSnapshot>): Promise<void> {
    const current = this.state.current;
    this.snapshot = {
      ...this.snapshot,
      ...patch,
      listenedTodayMinutes: Math.round(current.listenedMinutesToday),
      dailyLimitMinutes: this.env.DAILY_MAX_LISTEN_MINUTES,
      sessionsToday: current.sessionsToday,
    };
    await this.recorder.updateStatus(this.snapshot);
  }

  private async setPhase(
    state: WorkerState,
    detail: string,
    phaseEndsAt: Date | null = null,
  ): Promise<void> {
    await this.publish({ state, detail, phaseEndsAt });
  }

  /**
   * Puls dla panelu, niezalezny od tego, co robi glowna petla.
   *
   * Timer chodzi obok przeplywu sterowania, wiec odswieza wpis takze wtedy,
   * gdy program czeka na Playwrighta albo spi przez pol nocy. To jedyny
   * sposob, zeby "nie zapisal stanu od 20 minut" znaczylo naprawde awarie.
   */
  private startHeartbeat(): void {
    if (this.heartbeat) return;

    this.heartbeat = setInterval(() => void this.beat(), HEARTBEAT_MS);
    this.heartbeat.unref?.();
  }

  private stopHeartbeat(): void {
    if (!this.heartbeat) return;
    clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  /** Pojedyncze uderzenie pulsu, bez prawa do przewrocenia odtwarzania. */
  private async beat(): Promise<void> {
    if (this.beating || this.signal.aborted) return;

    this.beating = true;
    try {
      await this.publish({});
    } catch {
      // heartbeat jest wygoda panelu, nie warunkiem grania
    } finally {
      this.beating = false;
    }
  }

  // -------------------------------------------------------------- przegladarka

  /**
   * Zapewnia dzialajaca, zalogowana przegladarke.
   *
   * Dwa osobne meldunki postepu, bo to dwie zupelnie rozne skale czasu:
   * start Chrome to sekundy, a logowanie potrafi czekac kwadrans na kod
   * z e-maila wpisany przez czlowieka.
   */
  private async ensureBrowser(): Promise<SpotifyPlayer> {
    if (this.player && this.browser) return this.player;

    const browser = await withProgress(
      this.log,
      'Start przegladarki',
      () => launchBrowser(this.env, this.log.child('browser')),
      { tickMs: 15 * SECOND, warnAfterMs: 60 * SECOND },
    );
    this.browser = browser;

    await withProgress(
      this.log,
      'Sprawdzanie sesji Spotify',
      () =>
        ensureLoggedIn(browser.page, this.env, this.log.child('auth'), this.signal, this.notifier),
      { tickMs: MINUTE, warnAfterMs: 2 * MINUTE },
    );

    await browser.saveAuthState();
    await this.verifyDrm();

    this.player = new SpotifyPlayer(browser.page, this.env, this.log.child('player'));
    return this.player;
  }

  /**
   * Test Widevine tuz po zalogowaniu.
   *
   * Bez modulu DRM web player wyglada normalnie i przycisk play daje sie klikac,
   * tylko muzyka nigdy nie rusza. Sprawdzenie tego raz na przegladarke zamienia
   * pozniejsza zagadke w konkretny komunikat.
   */
  private async verifyDrm(): Promise<void> {
    if (!this.browser) return;

    const drm = await checkWidevine(this.browser.page);
    this.drmAvailable = drm.ok;

    if (drm.ok) {
      this.log.info(`Widevine dziala (${drm.detail}), odtwarzanie jest mozliwe`);
      return;
    }

    this.log.error(
      `Przegladarka nie ma dzialajacego modulu Widevine (${drm.detail}). ` +
        `Spotify nie odtworzy ani jednej sekundy. Sprawdz kolejno: ` +
        `BROWSER_CHANNEL musi wskazywac prawdziwego Chrome (nie Chromium), ` +
        `HEADLESS=false (na VPS pod xvfb-run), ` +
        `a katalog WidevineCdm musi istniec w instalacji Chrome.`,
    );
    await this.recorder.logEvent('error', 'drm_missing', `Widevine niedostepny: ${drm.detail}`);
    this.notifier.notify({
      level: 'error',
      kind: 'drm_missing',
      title: 'Brak modulu Widevine, Spotify nie zagra',
      message:
        'Przegladarka nie ma dzialajacego DRM, wiec odtwarzanie nie ruszy ani na chwile. ' +
        'Sprawdz BROWSER_CHANNEL (musi byc prawdziwy Chrome, nie Chromium), HEADLESS=false ' +
        'oraz obecnosc katalogu WidevineCdm w instalacji Chrome.',
      fields: { Szczegoly: drm.detail, Przegladarka: this.env.BROWSER_CHANNEL },
    });
  }

  // ------------------------------------------------------- kontrola zdrowia

  /**
   * Kontrola konta przez Web API, raz przy starcie.
   *
   * Odpowiednik testu Widevine, tyle ze po drugiej stronie: tamten sprawdza,
   * czy przegladarka UMIE odtwarzac, ten - czy konto MA CZYM. Konto bez
   * Premium jest sciana, o ktora program rozbijalby sie w kolko przez cala
   * noc, wiec lepiej powiedziec to w pierwszej minucie.
   */
  private async verifyAccount(): Promise<void> {
    if (!this.health.enabled) {
      this.log.info(
        'Kontrola przez Web API Spotify: wylaczona (SPOTIFY_API_ENABLED=false). ' +
          'Program wie o odtwarzaniu tylko tyle, ile widzi w przegladarce.',
      );
      return;
    }

    const account = await this.health.verifyAccount();
    await this.applyHealthReport(account);

    if (account.verdict === 'ok') {
      this.log.info(`Kontrola przez Web API Spotify: ${account.detail}`);
    }
  }

  /**
   * Zapisuje werdykt kontroli tam, gdzie ktos go zobaczy: w logu, w panelu,
   * w dzienniku zdarzen i - gdy sprawa jest powazna - na webhooku.
   *
   * Sam werdykt nie zmienia biegu programu. Decyzje o przerwaniu sesji
   * podejmuje `runSession`, bo tylko ona wie, co wlasnie robi.
   */
  private async applyHealthReport(health: HealthReport): Promise<void> {
    await this.publish({
      healthState: health.verdict,
      healthDetail: health.detail,
      healthCheckedAt: health.checkedAt,
    });

    // 'unknown' to nieudane zapytanie, czyli brak wiedzy, a nie zla wiadomosc.
    // Zerwana siec na VPS nie ma prawa zasypywac logu ani Discorda.
    if (health.verdict === 'ok' || health.verdict === 'unknown' || health.verdict === 'off') return;

    const level = health.verdict === 'bad' ? 'error' : 'warn';

    if (level === 'error') this.log.error(`Kontrola Spotify: ${health.detail}`);
    else this.log.warn(`Kontrola Spotify: ${health.detail}`);

    await this.recorder.logEvent(level, health.kind, health.detail);
    this.notifier.notify({
      level,
      kind: health.kind,
      title:
        health.verdict === 'bad'
          ? 'Spotify nie potwierdza odtwarzania'
          : 'Kontrola przez Spotify ma zastrzezenia',
      message: health.detail,
      fields: {
        Playlista: this.snapshot.playlistName || '-',
        ...(health.foreignDevice ? { Urzadzenie: health.foreignDevice } : {}),
        'Z rzedu': `${this.health.problemsInRow}/${this.env.SPOTIFY_API_FAIL_LIMIT}`,
      },
    });
  }

  /**
   * Zamyka przegladarke, zeby nastepny obieg wystartowal od czystego stanu.
   *
   * Obie operacje maja twardy limit czasu. Zaklinowany renderer Chrome potrafi
   * zawiesic `storageState()` albo `close()` na zawsze, a to jedyne miejsce
   * w calym programie, w ktorym "wyglada na zawieszone" bywalo faktycznym
   * zawieszeniem: bez logu, bez heartbeatu i bez wyjscia.
   */
  private async teardownBrowser(): Promise<void> {
    const browser = this.browser;

    // referencje zwalniamy od razu: nawet jesli zamykanie sie zaklinuje,
    // kolejny obieg ma zbudowac przegladarke od nowa, a nie czekac na trupa
    this.browser = null;
    this.player = null;
    this.drmAvailable = null;
    if (!browser) return;

    // sesja musi trafic na dysk PRZED zamknieciem: ciasteczka logowania Spotify
    // sa sesyjne, wiec zamkniety Chrome zabiera je ze soba i kolejny start
    // znowu prosilby o kod z e-maila
    try {
      await withTimeout(browser.saveAuthState(), BROWSER_TEARDOWN_MS, 'Zapis sesji przegladarki');
    } catch (err) {
      this.log.warn('Nie zapisalem sesji przegladarki, kolejny start moze poprosic o kod', err);
    }

    try {
      await withTimeout(browser.close(), BROWSER_TEARDOWN_MS, 'Zamkniecie przegladarki');
    } catch (err) {
      this.log.warn(
        'Przegladarka nie zamknela sie w wyznaczonym czasie, zostawiam ja systemowi',
        err,
      );
    }
  }

  // ------------------------------------------------------------------ bramki

  /**
   * Czy panel zada teraz pauzy. Pauza z zegarem, ktorej czas minal,
   * juz nie obowiazuje.
   */
  private async pauseRequested(): Promise<boolean> {
    const control = await this.recorder.readControl();
    if (control.mode !== 'pause') return false;
    return control.pausedUntil === null || control.pausedUntil.getTime() > Date.now();
  }

  /**
   * Sen w trakcie sesji, przerywany pauza z panelu.
   *
   * Sprawdzenia stanu odtwarzania dziela od siebie dziesiatki sekund
   * (HEALTH_CHECK_*), wiec pojedynczy dlugi sen oznaczalby, ze pauza z panelu
   * czeka nawet dwie minuty, mimo ze CONTROL_POLL_SECONDS obiecuje kilkanascie.
   * Dlatego spimy kawalkami i miedzy nimi zagladamy do tabeli control.
   *
   * Zwraca SAM przespany czas, bez czasu spedzonego na odpytywaniu bazy.
   * To rozroznienie ma znaczenie: gdy baza nie odpowiada, kazde zapytanie
   * kosztuje sekundy, a zegar scienny liczylby je jako sluchanie. Program
   * dopisywalby sobie wtedy minuty, ktorych Spotify nigdy nie widzialo,
   * i szybciej dobijal do limitu dobowego.
   */
  private async waitInSession(
    totalMs: number,
  ): Promise<{ elapsedMs: number; pauseRequested: boolean }> {
    const deadline = Date.now() + totalMs;
    const pollMs = this.env.CONTROL_POLL_SECONDS * SECOND;
    let sleptMs = 0;

    while (Date.now() < deadline && !this.signal.aborted) {
      const before = Date.now();
      await sleep(Math.min(pollMs, deadline - Date.now()), this.signal);
      sleptMs += Date.now() - before;
      if (this.signal.aborted) break;

      if (await this.pauseRequested()) {
        return { elapsedMs: sleptMs, pauseRequested: true };
      }
    }

    return { elapsedMs: sleptMs, pauseRequested: false };
  }

  /**
   * Sprawdza polecenie z panelu.
   * Zwraca true, gdy program ma teraz stac.
   */
  private async handleManualPause(): Promise<boolean> {
    const control = await this.recorder.readControl();
    if (control.mode !== 'pause') return false;

    const until = control.pausedUntil;
    if (until && until.getTime() <= Date.now()) return false; // pauza wygasla

    const detail = until
      ? `Wstrzymane z panelu do ${until.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` +
        (control.reason ? `, ${control.reason}` : '')
      : `Wstrzymane z panelu bezterminowo` + (control.reason ? `, ${control.reason}` : '');

    // Bramka odpytuje sterowanie co CONTROL_POLL_SECONDS, wiec doslowne
    // logowanie dawalo cztery identyczne linie na minute, czyli okolo dwustu
    // na godzine pauzy. Powtarzamy sie dopiero wtedy, gdy zmieni sie tresc
    // polecenia albo minie kwadrans - reszte i tak widac w panelu.
    this.noticePause(detail, `${until?.getTime() ?? 'bezterminowo'}|${control.reason}`);
    await this.player?.pause();
    await this.setPhase('paused_manual', detail, until);

    // czekamy do konca pauzy albo do najblizszego odpytania sterowania -
    // dzieki temu wznowienie z panelu dziala niemal natychmiast
    const pollMs = this.env.CONTROL_POLL_SECONDS * SECOND;
    const waitMs = until ? Math.min(until.getTime() - Date.now(), pollMs) : pollMs;
    await sleep(Math.max(1_000, waitMs), this.signal);
    return true;
  }

  /** Mowi o pauzie raz, a potem juz tylko wtedy, gdy jest o czym mowic. */
  private noticePause(detail: string, signature: string): void {
    const now = Date.now();
    const changed = signature !== this.pauseNotice.signature;

    if (!changed && now - this.pauseNotice.at < PAUSE_NOTICE_MS) return;

    this.pauseNotice = { signature, at: now };
    this.log.info(changed ? detail : `${detail} (nadal obowiazuje)`);
  }

  /** Godziny ciszy. Zwraca true, gdy program ma spac. */
  private async handleQuietHours(): Promise<boolean> {
    const window = resolveQuietWindow(this.env, this.state);
    if (!isQuietNow(window)) return false;

    const wakeAt = quietEndsAt(window);
    const detail = `Cisza nocna (${describeWindow(window)}), start za ${formatDuration(wakeAt - Date.now())}`;

    this.log.info(detail);
    await this.player?.pause();
    await this.setPhase('quiet_hours', detail, new Date(wakeAt));

    // przegladarka nie musi stac otwarta przez pol nocy i marnowac pamieci VPS-a
    await this.teardownBrowser();
    await this.recorder.logEvent('info', 'quiet_hours', detail);
    this.notifier.notify({
      level: 'info',
      kind: 'quiet_hours',
      title: 'Cisza nocna',
      message: detail,
      fields: { Okno: describeWindow(window) },
    });

    // budzimy sie tez na czas, gdyby panel chcial wczesniej wznowic
    await this.sleepInterruptible(wakeAt - Date.now(), 'Cisza nocna');
    return true;
  }

  /**
   * Godziny pracy, odwrotnosc ciszy nocnej.
   * Gdy ACTIVE_HOURS_ENABLED=true, program gra wylacznie w zadanym oknie
   * (np. 00:00-08:00) i przesypia cala reszte doby. Zwraca true, gdy
   * jestesmy teraz poza oknem.
   */
  private async handleActiveHours(): Promise<boolean> {
    const window = resolveActiveWindow(this.env, this.state);
    if (isActiveNow(window)) return false;

    const wakeAt = activeStartsAt(window);
    const detail =
      `Poza godzinami pracy (${describeWindow(window)}), ` +
      `start za ${formatDuration(wakeAt - Date.now())}`;

    this.log.info(detail);
    await this.player?.pause();
    await this.setPhase('outside_hours', detail, new Date(wakeAt));

    // do rana przegladarka tylko zjadalaby pamiec VPS-a
    await this.teardownBrowser();
    await this.recorder.logEvent('info', 'outside_hours', detail);
    this.notifier.notify({
      level: 'info',
      kind: 'outside_hours',
      title: 'Poza godzinami pracy',
      message: detail,
      fields: { Okno: describeWindow(window) },
    });

    await this.sleepInterruptible(wakeAt - Date.now(), 'Poza godzinami pracy');
    return true;
  }

  /** Limit dobowy. Zwraca true, gdy budzet na dzis jest wyczerpany. */
  private async handleDailyLimit(): Promise<boolean> {
    const remaining = this.state.remainingMinutes(this.env.DAILY_MAX_LISTEN_MINUTES);
    if (remaining >= 5) return false;

    const resetAt = nextMidnight();
    const detail =
      `Limit dobowy wyczerpany (${Math.round(this.state.current.listenedMinutesToday)}/` +
      `${this.env.DAILY_MAX_LISTEN_MINUTES} min), reset o polnocy`;

    this.log.info(detail);
    await this.player?.pause();
    await this.setPhase('daily_limit', detail, new Date(resetAt));
    await this.teardownBrowser();
    await this.recorder.logEvent('info', 'daily_limit', detail);
    this.notifier.notify({
      level: 'info',
      kind: 'daily_limit',
      title: 'Limit dobowy wyczerpany',
      message: detail,
      fields: {
        Odsluchane: `${Math.round(this.state.current.listenedMinutesToday)} min`,
        Limit: `${this.env.DAILY_MAX_LISTEN_MINUTES} min`,
      },
    });

    await this.sleepInterruptible(resetAt - Date.now(), 'Limit dobowy wyczerpany');
    return true;
  }

  /**
   * Ustepowanie miejsca wlascicielowi konta.
   * Gdy Spotify raportuje odtwarzanie na innym sprzecie, program nie przejmuje
   * sterowania, czeka i sprawdza ponownie co YIELD_RECHECK_MINUTES.
   */
  private async handleForeignDevice(player: SpotifyPlayer): Promise<boolean> {
    if (!this.env.YIELD_ON_FOREIGN_DEVICE) return false;

    const device = await player.detectForeignDevice();
    if (!device) {
      // jedna linia na sesje, zeby w logu bylo widac, ze kontrola sie odbyla
      this.log.info('Kontrola urzadzen: konto nie gra nigdzie indziej');
      return false;
    }

    await this.yieldToDevice(device, 'Konto gra na innym urzadzeniu');
    return true;
  }

  /**
   * Jedyna sciezka ustepowania miejsca, wspolna dla bramki przed sesja
   * i dla przejecia konta w jej trakcie.
   *
   * Wczesniej byly dwie i mowily co innego. Bramka uczciwie zapowiadala
   * powrot za YIELD_RECHECK_MINUTES, a konflikt w trakcie sesji spadal do
   * zwyklej przerwy miedzysesyjnej: 7-40 minut bez podanej przyczyny, czyli
   * slynne "program po zmianie urzadzenia chce robic pol godziny przerwy".
   * Co czwarty taki konflikt trafial dodatkowo na przerwe dluga i zabieral
   * nawet trzy godziny.
   */
  private async yieldToDevice(device: string, cause: string): Promise<void> {
    const recheckMs = this.env.YIELD_RECHECK_MINUTES * MINUTE;
    const detail =
      `${cause} (${device}), ustepuje mu miejsca i sprawdzam ponownie za ` +
      `${this.env.YIELD_RECHECK_MINUTES} min`;

    this.log.warn(detail);

    // tytul z przerwanej sesji zostawiony w panelu wygladalby tak, jakby
    // program dalej cos gral, a wlasnie oddal sprzet komus innemu
    await this.publish({
      state: 'yielding_device',
      detail,
      phaseEndsAt: new Date(Date.now() + recheckMs),
      trackTitle: '',
      trackArtist: '',
    });
    await this.recorder.logEvent('warn', 'device_conflict', detail);
    this.notifier.notify({
      level: 'info',
      kind: 'device_conflict',
      title: 'Konto gra na innym urzadzeniu',
      message: detail,
      fields: { Urzadzenie: device },
    });

    await this.sleepInterruptible(recheckMs, `Ustepowanie urzadzeniu "${device}"`);
  }

  /**
   * Dlugie czekanie pociete na kawalki, z zerkaniem na polecenia z panelu
   * i z meldunkiem o postepie.
   *
   * Trzy rzeczy dzieja sie tu naraz:
   *   * pauza z panelu przerywa czekanie, wiec przycisk dziala takze w srodku
   *     dwugodzinnej przerwy, a nie dopiero po niej (panel obiecuje reakcje
   *     "w ciagu kilkunastu sekund" i teraz jest to prawda w kazdej fazie),
   *   * wznowienie przerywa czekanie tak jak wczesniej,
   *   * co kilka minut idzie linia do logu i odswiezony opis do panelu, zeby
   *     bylo widac, ze to zaplanowane czekanie, a nie zawieszony proces.
   */
  private async sleepInterruptible(totalMs: number, label: string): Promise<void> {
    const deadline = Date.now() + Math.max(0, totalMs);
    const pollMs = this.env.CONTROL_POLL_SECONDS * SECOND;
    const ticker = new ProgressTicker(waitReportInterval(totalMs));
    const wasPaused = this.snapshot.state === 'paused_manual';

    while (Date.now() < deadline && !this.signal.aborted) {
      await sleep(Math.min(pollMs, deadline - Date.now()), this.signal);
      if (this.signal.aborted) return;

      const control = await this.recorder.readControl();

      // panel moze zazadac natychmiastowego wznowienia, wtedy przerywamy sen
      if (control.mode === 'run' && wasPaused) return;

      // ...albo pauzy, ktora ma pierwszenstwo przed kazdym harmonogramem
      const pauseActive =
        control.mode === 'pause' &&
        (control.pausedUntil === null || control.pausedUntil.getTime() > Date.now());

      if (!wasPaused && pauseActive) {
        this.log.info(`${label}: przerwane pauza z panelu`);
        return;
      }

      if (ticker.due()) {
        const left = Math.max(0, deadline - Date.now());
        this.log.info(`${label}: zostalo ${formatDuration(left)}, program pracuje`);
        await this.publish({ detail: `${label}, koniec za ${formatDuration(left)}` });
      }
    }
  }

  // ------------------------------------------------------------------- sesja

  /**
   * Co zrobic, gdy w trakcie sesji cel Spotify Connect przestal wskazywac
   * nasza karte. Zwraca nazwe urzadzenia, ktoremu trzeba ustapic, albo null,
   * gdy sesja moze grac dalej.
   *
   * Wczesniej wystarczylo samo przesuniecie celu, zeby zabic sesje. To za
   * malo na taki wyrok z dwoch powodow. Po pierwsze baner "Playing on ..."
   * potrafi mrugnac przy synchronizacji Connect, na przyklad gdy aplikacja
   * na telefonie tylko sie budzi. Po drugie CEL to nie to samo co GRANIE:
   * otwarta i zapauzowana aplikacja desktopowa bywa celem, choc nie leci
   * na niej ani jedna nuta, a wtedy nie ma komu ustepowac.
   *
   * Stad trzy kroki: potwierdzenie po chwili, sprawdzenie czy tam faktycznie
   * gra muzyka, a gdy nie gra - spokojny powrot sterowania do siebie, dokladnie
   * tak, jak przed startem sesji. Zasada "nigdy nie odbieramy grajacego
   * sprzetu" zostaje nienaruszona.
   */
  private async resolveDeviceHandover(player: SpotifyPlayer): Promise<string | null> {
    const device = await player.targetDeviceName();
    if (!device) return null;

    await sleep(HANDOVER_CONFIRM_MS, this.signal);
    if (this.signal.aborted) return null;

    const still = await player.targetDeviceName();
    if (!still) {
      this.log.debug(`Baner urzadzenia "${device}" zniknal sam, gram dalej`);
      return null;
    }

    // gra tam muzyka, czyli ktos swiadomie przejal sprzet
    if (await player.isPlaying(2_500)) return still;

    this.log.warn(
      `Odtwarzanie celuje w "${still}", ale nic tam nie gra, probuje odzyskac sterowanie`,
    );

    if (await player.connectToWebPlayer()) {
      this.log.info('Sterowanie wrocilo do web playera, sesja leci dalej');
      return null;
    }

    return still;
  }

  /**
   * Rozpoczyna odtwarzanie playlisty i pilnuje go przez zadany czas.
   * Zwraca opis zakonczenia sesji, bo od niego zalezy, co robi petla dalej.
   */
  private async runSession(
    player: SpotifyPlayer,
    playlist: Playlist,
    persona: DevicePersona,
    minutes: number,
  ): Promise<SessionOutcome> {
    const counters = emptyCounters();
    const endsAt = Date.now() + minutes * MINUTE;

    await player.openPlaylist(playlist);

    // bez tego Spotify Connect skierowalby muzyke na ostatnio uzywane urzadzenie
    // konta (np. otwarta aplikacje desktopowa) i program sterowalby nia zamiast
    // grac u siebie
    if (!(await player.connectToWebPlayer())) {
      // najczesciej: wlasciciel konta wlaczyl muzyke, gdy ladowala sie strona
      // playlisty. Odpuszczamy cala sesje - zaden wpis w historii nie powstaje,
      // a po przerwie bramka sprawdzi sytuacje od nowa
      const device = (await player.targetDeviceName()) ?? 'inne urzadzenie';
      this.log.warn('Odpuszczam sesje, odtwarzanie nalezy teraz do innego urzadzenia');
      await this.recorder.logEvent(
        'warn',
        'device_conflict',
        'Sesja pominieta, odtwarzania nie udalo sie przeniesc na web player',
      );
      return {
        reason: 'device_conflict',
        foreignDevice: device,
        playedSeconds: 0,
        registered: false,
      };
    }

    if (!(await player.startPlayback())) {
      // test DRM zrobiony przy starcie przegladarki pozwala od razu wskazac winnego
      const cause =
        this.drmAvailable === false
          ? 'Przegladarka nie ma modulu Widevine (szczegoly w logu przy starcie przegladarki).'
          : 'Widevine dziala, wiec sprawdz przede wszystkim, czy konto ma aktywne Premium.';

      throw new PlaybackError(
        `Nie udalo sie uruchomic odtwarzania playlisty "${playlist.name}". ${cause}`,
      );
    }

    await player.applySessionSettings();
    await player.setVolume(personaVolume(persona));

    const sessionId = await this.recorder.startSession({
      playlistId: playlist.id,
      playlistName: playlist.name,
      deviceName: persona.name,
      deviceKind: persona.kind,
    });
    this.state.registerSession(playlist.id);

    // kontrola dostaje wlasny punkt zerowy: od tej chwili liczy sie to,
    // co Spotify zapisze w historii, a nie to, co zapisalo wczesniej
    this.health.beginSession();

    this.log.info(
      `Sesja: "${playlist.name}" na ${minutes} min (urzadzenie: ${persona.name})`,
    );
    await this.publish({
      state: 'playing',
      detail: `Odtwarzanie, koniec sesji za ${formatDuration(endsAt - Date.now())}`,
      playlistName: playlist.name,
      deviceName: persona.name,
      phaseEndsAt: new Date(endsAt),
    });

    // Pierwszy odczyt utworu jeszcze przed petla. Bez tego panel przez pierwsze
    // 45-120 sekund sesji (do pierwszego sprawdzenia stanu) pokazywalby pusty
    // tytul, mimo ze muzyka juz gra.
    let lastTrack: NowPlaying | null = await player.nowPlaying();
    if (lastTrack) {
      await this.publish({ trackTitle: lastTrack.title, trackArtist: lastTrack.artist });
    }

    let trackSeconds = 0;
    let endReason = 'completed';
    let failedResumes = 0;
    let takenOverBy: string | null = null;

    // Sesja potrafi trwac dwie godziny, a przez caly ten czas log nie mial
    // powodu odezwac sie ani razu. Puls zamienia te cisze w regularny dowod
    // zycia, z minutami, tytulem i czasem do konca.
    const pulse = new ProgressTicker(SESSION_PULSE_MS);

    while (Date.now() < endsAt && !this.signal.aborted) {
      // panel ma prawo przerwac sesje w dowolnym momencie
      if (await this.pauseRequested()) {
        endReason = 'paused_manual';
        break;
      }

      const plannedMs = Math.min(
        randomInt(this.env.HEALTH_CHECK_MIN_SECONDS, this.env.HEALTH_CHECK_MAX_SECONDS) * SECOND,
        Math.max(1_000, endsAt - Date.now()),
      );
      const { elapsedMs: waitMs, pauseRequested } = await this.waitInSession(plannedMs);
      if (this.signal.aborted) {
        endReason = 'aborted';
        break;
      }

      // Kontrola urzadzenia idzie PRZED liczeniem minut. Gdy wlasciciel konta
      // wlaczy muzyke na telefonie czy w aplikacji, web player staje sie tylko
      // pilotem: licznik pozycji dalej rosnie, wiec bez tego sprawdzenia program
      // dopisywalby sobie cudze sluchanie.
      const foreign = await this.resolveDeviceHandover(player);
      if (foreign) {
        this.log.warn(`Ustepuje, konto zostalo przejete przez "${foreign}"`);
        endReason = 'device_conflict';
        takenOverBy = foreign;
        break;
      }

      if (await player.isPlaying()) {
        const seconds = waitMs / SECOND;
        counters.playedSeconds += seconds;
        trackSeconds += seconds;
        // licznik dobowy aktualizujemy na biezaco, awaria w polowie sesji
        // nie moze skasowac calego dorobku minut
        this.state.addListenedMinutes(seconds / 60);
        failedResumes = 0;

        // Druga opinia. Przegladarka wlasnie powiedziala, ze gra - pytamy
        // Spotify, czy sie z tym zgadza i czy cokolwiek z tego zapisuje.
        // Kontrola sama pilnuje odstepow (SPOTIFY_API_CHECK_MINUTES), wiec
        // wolno ja wolac przy kazdym obiegu.
        const health = await this.health.checkPlayback();
        if (health) {
          await this.applyHealthReport(health);

          // Seria potwierdzonych problemow znaczy, ze granie jest teraz
          // bezuzyteczne. PlaybackError wchodzi w istniejaca sciezke
          // odzyskiwania: petla glowna wymieni przegladarke i zacznie od nowa.
          if (health.verdict === 'bad' && this.health.shouldRecover) {
            throw new PlaybackError(
              `Spotify nie potwierdza odtwarzania ${this.health.problemsInRow} kontrole z rzedu. ` +
                health.detail,
            );
          }
        }
      } else {
        counters.recoveries += 1;
        this.log.warn('Odtwarzanie stanelo, probuje wznowic');
        if (!(await player.resume())) {
          failedResumes += 1;
          if (failedResumes >= 3) {
            throw new PlaybackError('Trzy nieudane proby wznowienia odtwarzania z rzedu');
          }
        }
      }

      // Pauza przerwala sen w polowie. Minuty sa juz policzone wyzej, wiec
      // konczymy sesje dopiero teraz, nie tracac przegranego czasu.
      if (pauseRequested) {
        endReason = 'paused_manual';
        break;
      }

      // --- rozpoznanie zmiany utworu -------------------------------------
      const track = await player.nowPlaying();
      if (track && (track.title !== lastTrack?.title || track.artist !== lastTrack?.artist)) {
        if (lastTrack && trackSeconds > 0) {
          await this.recorder.recordTrack(sessionId, playlist.id, lastTrack, trackSeconds);
        }
        lastTrack = track;
        trackSeconds = 0;
        await this.publish({ trackTitle: track.title, trackArtist: track.artist });
      }

      // --- zachowania czlowieka -------------------------------------------
      if (personaShouldSkip(persona, this.env.SKIP_TRACK_CHANCE)) {
        await player.skipTrack();
        counters.skips += 1;
      } else if (this.env.SEEK_ENABLED && personaShouldSeek(persona)) {
        if (await player.seekWithinTrack()) counters.seeks += 1;
      }

      if (chance(this.env.MICRO_PAUSE_CHANCE)) {
        const pauseSeconds = randomInt(
          this.env.MICRO_PAUSE_MIN_SECONDS,
          this.env.MICRO_PAUSE_MAX_SECONDS,
        );
        // Do 210 sekund ciszy w srodku sesji. Jako `debug` bylo to niewidoczne
        // przy LOG_LEVEL=info, wiec log potrafil zamilknac na kilka minut
        // dokladnie wtedy, gdy wszystko dzialo sie zgodnie z planem.
        this.log.info(`Krotka przerwa: ${pauseSeconds} s, potem gram dalej`);
        counters.microPauses += 1;

        await player.pause();
        await this.publish({ detail: `Krotka przerwa (${pauseSeconds} s)` });
        await sleep(pauseSeconds * SECOND, this.signal);
        await player.resume();
      }

      await this.publish({
        state: 'playing',
        detail: `Odtwarzanie, koniec sesji za ${formatDuration(Math.max(0, endsAt - Date.now()))}`,
      });

      // minuty ida do bazy na biezaco, a nie dopiero na koniec sesji: panel
      // pokazuje dzieki temu prawdziwe "dzisiaj", a ubity proces nie zabiera
      // ze soba calego dorobku dwugodzinnej sesji
      await this.recorder.updateSession(sessionId, counters);

      if (pulse.due()) {
        this.log.info(
          `Sesja "${playlist.name}": ${Math.round(counters.playedSeconds / 60)}/${minutes} min, ` +
            `${lastTrack ? `gra "${lastTrack.title}"` : 'bez informacji o utworze'}, ` +
            `koniec za ${formatDuration(Math.max(0, endsAt - Date.now()))}` +
            (this.recorder.offline ? ' (baza nie odpowiada, panel stoi w miejscu)' : ''),
        );
      }
    }

    // ostatni utwor tez zasluguje na wpis w historii
    if (lastTrack && trackSeconds > 0) {
      await this.recorder.recordTrack(sessionId, playlist.id, lastTrack, trackSeconds);
    }

    await player.pause();
    await this.recorder.endSession(sessionId, counters, endReason);

    this.log.info(
      `Koniec sesji (${endReason}): ${Math.round(counters.playedSeconds / 60)} min, ` +
        `${counters.skips} pominiec, ${counters.seeks} przewiniec, ${counters.microPauses} przerw`,
    );

    return {
      reason: endReason,
      foreignDevice: takenOverBy,
      playedSeconds: counters.playedSeconds,
      registered: true,
    };
  }

  /** Przerwa miedzy sesjami. */
  private async takeBreak(): Promise<void> {
    const plan = planBreak(this.env, this.state.current.sessionsToday);
    const endsAt = Date.now() + plan.minutes * MINUTE;
    const label = plan.isLong ? 'Dluzsza przerwa' : 'Przerwa';

    this.log.info(`${label}: ${plan.minutes} min`);
    await this.setPhase(
      'break',
      `${label}, powrot za ${formatDuration(endsAt - Date.now())}`,
      new Date(endsAt),
    );

    // przy dlugiej przerwie nie ma sensu trzymac otwartej przegladarki
    if (plan.isLong) await this.teardownBrowser();

    await this.sleepInterruptible(endsAt - Date.now(), label);
  }

  // -------------------------------------------------------------- petla glowna

  /** Jeden pelny obieg decyzyjny. */
  private async cycle(): Promise<void> {
    this.state.rollDay();

    if (await this.handleManualPause()) return;
    // godziny pracy i godziny ciszy opisuja te sama doba z dwoch stron,
    // wiec obowiazuje dokladnie jedno z nich
    if (this.env.ACTIVE_HOURS_ENABLED) {
      if (await this.handleActiveHours()) return;
    } else if (await this.handleQuietHours()) {
      return;
    }
    if (await this.handleDailyLimit()) return;

    // Od tej chwili do pierwszej nuty potrafi minac ponad minuta: start Chrome,
    // sprawdzenie sesji, otwarcie playlisty, rozruch DRM. Bez wlasnej fazy panel
    // pokazywal w tym czasie opis POPRZEDNIEJ przerwy z odliczaniem, ktore dawno
    // doszlo do zera - czyli nieruchomy licznik, nie do odroznienia od zwiechy.
    await this.setPhase('preparing', 'Przygotowanie: przegladarka i sesja Spotify');
    const player = await this.ensureBrowser();

    if (await this.handleForeignDevice(player)) return;

    const playlist = this.picker.pick(this.state.current.recentPlaylistIds);
    const persona = this.env.PERSONAS_ENABLED ? pickPersona() : NEUTRAL_PERSONA;

    const baseMin = playlist.minMinutes ?? this.env.SESSION_MIN_MINUTES;
    const baseMax = playlist.maxMinutes ?? this.env.SESSION_MAX_MINUTES;
    const requested = personaSessionMinutes(persona, baseMin, baseMax);

    // budzet to limit dobowy, a przy wlaczonych godzinach pracy dodatkowo to,
    // co zostalo do zamkniecia okna: sesja nie ma prawa przekroczyc jego konca
    let budgetMinutes = this.state.remainingMinutes(this.env.DAILY_MAX_LISTEN_MINUTES);
    if (this.env.ACTIVE_HOURS_ENABLED) {
      const window = resolveActiveWindow(this.env, this.state);
      budgetMinutes = Math.min(budgetMinutes, minutesLeftInWindow(window));
    }

    const minutes = clampSessionToBudget(requested, budgetMinutes);
    if (minutes === 0) {
      // resztka budzetu jest za krotka na sensowna sesje. Bez tej pauzy petla
      // krecilaby sie na pusto az do najblizszej bramki (konca okna albo polnocy)
      const detail = 'Resztka budzetu za krotka na sesje, czekam minute';
      this.log.info(detail);
      await this.setPhase('break', detail, new Date(Date.now() + MINUTE));
      await sleep(MINUTE, this.signal);
      return;
    }

    await this.setPhase('preparing', `Przygotowanie: otwieram playliste "${playlist.name}"`);
    const outcome = await this.runSession(player, playlist, persona, minutes);

    // Po pauzie z panelu dluga przerwa byla by nie na miejscu: program
    // wygladalby na spiacego z wlasnej woli. Wracamy wiec na poczatek obiegu,
    // gdzie handleManualPause pokaze wstrzymanie i zareaguje na wznowienie
    // w ciagu CONTROL_POLL_SECONDS.
    if (outcome.reason === 'paused_manual') return;

    if (outcome.reason === 'device_conflict') {
      // Sesja urwana w pierwszej minucie nie jest sluchaniem i nie ma prawa
      // przesuwac rytmu doby. Bez tego cofniecia kilka konfliktow pod rzad
      // dobijalo licznik do LONG_BREAK_EVERY_SESSIONS i program szedl na
      // przerwe dluga - do trzech godzin za sesje, ktora nie zagrala nic.
      if (outcome.registered && outcome.playedSeconds < 60) {
        this.state.rollbackSession(playlist.id);
        this.log.info('Sesja nie zdazyla nic zagrac, nie liczy sie do rytmu doby');
      }

      // ustepujemy miejsca zamiast udawac zwykla przerwe miedzysesyjna
      await this.yieldToDevice(
        outcome.foreignDevice ?? 'inne urzadzenie',
        'Konto przejal inny sprzet',
      );
      return;
    }

    await this.takeBreak();
  }

  /**
   * Petla nadrzedna z odzyskiwaniem po bledach.
   * Konczy sie dopiero po przerwaniu sygnalem, kazdy inny problem
   * jest tu wylapywany, logowany i po chwili ponawiany.
   */
  async run(): Promise<void> {
    this.log.info('Start orkiestratora');
    this.log.info(`Playlisty w losowaniu:\n  ${this.picker.describe()}`);
    this.log.info(
      `Blokada powtorzen: ostatnie ${this.picker.effectiveWindow} z ${this.playlists.length} playlist`,
    );
    if (this.env.PERSONAS_ENABLED) {
      this.log.info(`Persony urzadzen: ${DEVICE_PERSONAS.map((p) => p.name).join(', ')}`);
    }

    await this.setPhase('starting', 'Uruchamianie');

    // od tej chwili panel ma staly dowod zycia, niezaleznie od tego,
    // jak dluga faza wlasnie sie zaczyna
    this.startHeartbeat();
    await this.recorder.logEvent('info', 'worker_start', `Worker wystartowal (PID ${process.pid})`);

    // Poprzedni proces mogl zostac ubity w trakcie sesji. Taki wiersz zostaje
    // otwarty na zawsze i klamie w statystykach, wiec domykamy go tutaj.
    const dangling = await this.recorder.closeDanglingSessions();
    if (dangling > 0) {
      this.log.warn(`Domknieto ${dangling} sesji porzuconych przez poprzedni proces`);
    }
    this.notifier.notify({
      level: 'info',
      kind: 'worker_start',
      title: 'Worker wystartowal',
      message: `Program ruszyl i zaczyna prace wedlug harmonogramu.`,
      fields: {
        Harmonogram: this.env.ACTIVE_HOURS_ENABLED
          ? `godziny pracy ${this.env.ACTIVE_HOURS_START}-${this.env.ACTIVE_HOURS_END}`
          : `cisza nocna ${this.env.QUIET_HOURS_START}-${this.env.QUIET_HOURS_END}`,
        'Limit dobowy': `${this.env.DAILY_MAX_LISTEN_MINUTES} min`,
        Playlisty: String(this.playlists.filter((playlist) => playlist.weight > 0).length),
        Kontrola: this.health.enabled ? 'Web API Spotify' : 'tylko przegladarka',
      },
    });

    // zanim ruszy pierwsza sesja: czy konto w ogole jest w stanie cokolwiek zagrac
    await this.verifyAccount();

    while (!this.signal.aborted) {
      try {
        await this.cycle();

        // powrot do normy po serii bledow zasluguje na osobna wiadomosc,
        // inaczej na Discordzie zostaje sam alarm bez informacji o koncu awarii
        if (this.consecutiveFailures > 0) {
          this.log.info('Obieg petli znowu przeszedl bez bledu');
          this.notifier.notify({
            level: 'warn',
            kind: 'recovered',
            title: 'Wrocilo do normy',
            message: `Po ${this.consecutiveFailures} nieudanych probach program dziala poprawnie.`,
          });
        }
        this.consecutiveFailures = 0;
      } catch (err) {
        if (this.signal.aborted) break;

        this.consecutiveFailures += 1;
        const message = err instanceof Error ? err.message : String(err);

        this.log.error(
          `Blad w obiegu petli (${this.consecutiveFailures}/${this.env.MAX_CONSECUTIVE_FAILURES})`,
          err,
        );
        await this.recorder.logEvent('error', 'cycle_error', message);
        await this.setPhase('error', `Blad: ${message}`.slice(0, 250));
        this.notifier.notify({
          level: 'error',
          kind: 'cycle_error',
          title: 'Blad w petli programu',
          message,
          fields: {
            Proba: `${this.consecutiveFailures}/${this.env.MAX_CONSECUTIVE_FAILURES}`,
            Playlista: this.snapshot.playlistName || '-',
          },
        });

        // przegladarka po bledzie bywa w stanie nie do odratowania -
        // taniej jest ja wymienic niz zgadywac, co dokladnie sie zepsulo
        await this.teardownBrowser();

        if (this.consecutiveFailures >= this.env.MAX_CONSECUTIVE_FAILURES) {
          const cooldown = this.env.FAILURE_COOLDOWN_MINUTES;
          this.log.error(`Seria bledow, pauza ${cooldown} min przed kolejna proba`);
          await this.recorder.logEvent(
            'error',
            'cooldown',
            `Seria ${this.consecutiveFailures} bledow, przerwa ${cooldown} min`,
          );
          this.notifier.notify({
            level: 'error',
            kind: 'cooldown',
            title: 'Seria bledow, program robi przerwe',
            message:
              `Program nie zdolal wykonac ${this.consecutiveFailures} obiegow petli z rzedu ` +
              `i wstrzymuje sie na ${cooldown} min. Zajrzyj do logu, jesli to sie powtarza.`,
            fields: { 'Ostatni blad': message.slice(0, 900) },
          });
          await this.setPhase(
            'error',
            `Seria bledow, kolejna proba za ${cooldown} min`,
            new Date(Date.now() + cooldown * MINUTE),
          );
          await this.sleepInterruptible(cooldown * MINUTE, 'Przerwa po serii bledow');
          this.consecutiveFailures = 0;
        } else {
          // krotka, rosnaca zwloka przy pojedynczych potknieciach
          await sleep(this.consecutiveFailures * 20 * SECOND, this.signal);
        }
      }
    }

    await this.shutdown();
  }

  /** Uporzadkowane zamkniecie: pauza, zamkniecie przegladarki, wpis w bazie. */
  async shutdown(): Promise<void> {
    this.log.info('Zatrzymywanie orkiestratora');
    this.stopHeartbeat();
    try {
      await this.player?.pause();
    } catch {
      // przy zamykaniu bledy pauzy sa bez znaczenia
    }
    await this.setPhase('stopped', 'Zatrzymany');
    await this.recorder.logEvent('info', 'worker_stop', 'Worker zatrzymany');
    this.notifier.notify({
      level: 'warn',
      kind: 'worker_stop',
      title: 'Worker zatrzymany',
      message:
        'Program konczy prace. Jesli nie zatrzymales go samodzielnie, sprawdz ' +
        'pm2 status albo systemctl status spotify-wrapped-boost.',
    });
    await this.teardownBrowser();
    await this.notifier.flush();
  }
}
