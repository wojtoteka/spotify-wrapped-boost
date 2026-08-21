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
import { chance, randomInt } from '../util/random.js';
import { MINUTE, SECOND, formatDuration, nextMidnight, sleep, sleepUntil } from '../util/time.js';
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

export class Orchestrator {
  private browser: BrowserSession | null = null;
  private player: SpotifyPlayer | null = null;
  private consecutiveFailures = 0;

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

  // -------------------------------------------------------------- przegladarka

  /** Zapewnia dzialajaca, zalogowana przegladarke. */
  private async ensureBrowser(): Promise<SpotifyPlayer> {
    if (this.player && this.browser) return this.player;

    this.browser = await launchBrowser(this.env, this.log.child('browser'));
    await ensureLoggedIn(this.browser.page, this.env, this.log.child('auth'), this.signal, this.notifier);
    await this.browser.saveAuthState();
    await this.verifyDrm();

    this.player = new SpotifyPlayer(this.browser.page, this.env, this.log.child('player'));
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

  /** Zamyka przegladarke, zeby nastepny obieg wystartowal od czystego stanu. */
  private async teardownBrowser(): Promise<void> {
    // sesja musi trafic na dysk PRZED zamknieciem: ciasteczka logowania Spotify
    // sa sesyjne, wiec zamkniety Chrome zabiera je ze soba i kolejny start
    // znowu prosilby o kod z e-maila
    try {
      await this.browser?.saveAuthState();
    } catch {
      // brak zapisu to najwyzej ponowne logowanie, nie powod do przerwania
    }

    try {
      await this.browser?.close();
    } catch {
      // zamkniecie juz zamknietej przegladarki jest nieszkodliwe
    }
    this.browser = null;
    this.player = null;
    this.drmAvailable = null;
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
   * Zwraca faktycznie przespany czas, bo z niego liczone sa minuty sesji.
   */
  private async waitInSession(
    totalMs: number,
  ): Promise<{ elapsedMs: number; pauseRequested: boolean }> {
    const startedAt = Date.now();
    const deadline = startedAt + totalMs;
    const pollMs = this.env.CONTROL_POLL_SECONDS * SECOND;

    while (Date.now() < deadline && !this.signal.aborted) {
      await sleep(Math.min(pollMs, deadline - Date.now()), this.signal);
      if (this.signal.aborted) break;

      if (await this.pauseRequested()) {
        return { elapsedMs: Date.now() - startedAt, pauseRequested: true };
      }
    }

    return { elapsedMs: Date.now() - startedAt, pauseRequested: false };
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

    this.log.info(detail);
    await this.player?.pause();
    await this.setPhase('paused_manual', detail, until);

    // czekamy do konca pauzy albo do najblizszego odpytania sterowania -
    // dzieki temu wznowienie z panelu dziala niemal natychmiast
    const pollMs = this.env.CONTROL_POLL_SECONDS * SECOND;
    const waitMs = until ? Math.min(until.getTime() - Date.now(), pollMs) : pollMs;
    await sleep(Math.max(1_000, waitMs), this.signal);
    return true;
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
    await this.sleepInterruptible(wakeAt - Date.now());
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

    await this.sleepInterruptible(wakeAt - Date.now());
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

    await this.sleepInterruptible(resetAt - Date.now());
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

    const recheckMs = this.env.YIELD_RECHECK_MINUTES * MINUTE;
    const detail = `Konto gra na innym urzadzeniu (${device}), ustepuje, sprawdzam ponownie za ${this.env.YIELD_RECHECK_MINUTES} min`;

    this.log.warn(detail);
    await this.setPhase('yielding_device', detail, new Date(Date.now() + recheckMs));
    await this.recorder.logEvent('warn', 'device_conflict', detail);
    this.notifier.notify({
      level: 'info',
      kind: 'device_conflict',
      title: 'Konto gra na innym urzadzeniu',
      message: detail,
      fields: { Urzadzenie: device },
    });

    await this.sleepInterruptible(recheckMs);
    return true;
  }

  /**
   * Dlugie czekanie pociete na kawalki, z zerkaniem na polecenia z panelu.
   * Bez tego wznowienie z panelu w trakcie ciszy nocnej dzialaloby dopiero rano.
   */
  private async sleepInterruptible(totalMs: number): Promise<void> {
    const deadline = Date.now() + Math.max(0, totalMs);
    const pollMs = this.env.CONTROL_POLL_SECONDS * SECOND;

    while (Date.now() < deadline && !this.signal.aborted) {
      await sleep(Math.min(pollMs, deadline - Date.now()), this.signal);

      // panel moze zazadac natychmiastowego wznowienia, wtedy przerywamy sen
      const control = await this.recorder.readControl();
      if (control.mode === 'run' && this.snapshot.state === 'paused_manual') return;
    }
  }

  // ------------------------------------------------------------------- sesja

  /**
   * Rozpoczyna odtwarzanie playlisty i pilnuje go przez zadany czas.
   * Zwraca powod zakonczenia sesji, bo od niego zalezy, co robi petla dalej.
   */
  private async runSession(
    player: SpotifyPlayer,
    playlist: Playlist,
    persona: DevicePersona,
    minutes: number,
  ): Promise<string> {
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
      this.log.warn('Odpuszczam sesje, odtwarzanie nalezy teraz do innego urzadzenia');
      await this.recorder.logEvent(
        'warn',
        'device_conflict',
        'Sesja pominieta, odtwarzania nie udalo sie przeniesc na web player',
      );
      return 'device_conflict';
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
      //
      // W trakcie sesji wystarczy samo PRZESUNIECIE celu. Sesje zaczelismy grajac
      // u siebie, wiec jesli cel juz nam nie wskazuje, ktos swiadomie przejal
      // sprzet - i nie czekamy, az zdazy wystartowac utwor.
      const foreign = await player.targetDeviceName();
      if (foreign) {
        this.log.warn(`Ustepuje, konto zostalo przejete przez "${foreign}"`);
        endReason = 'device_conflict';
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
        this.log.debug(`Krotka przerwa: ${pauseSeconds} s`);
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

    return endReason;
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

    await this.sleepInterruptible(endsAt - Date.now());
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
      await sleep(MINUTE, this.signal);
      return;
    }

    const endReason = await this.runSession(player, playlist, persona, minutes);

    // Po pauzie z panelu dluga przerwa byla by nie na miejscu: program
    // wygladalby na spiacego z wlasnej woli, a wznowienie z panelu nie mialoby
    // czego przerwac (sleepInterruptible budzi sie tylko ze stanu
    // paused_manual). Wracamy wiec na poczatek obiegu, gdzie handleManualPause
    // pokaze wstrzymanie i zareaguje na wznowienie w ciagu CONTROL_POLL_SECONDS.
    if (endReason === 'paused_manual') return;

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
          await sleep(cooldown * MINUTE, this.signal);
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
