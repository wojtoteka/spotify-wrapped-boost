/**
 * Kontrola stanu zdrowia, czyli "czy to, co robimy, ma jeszcze sens".
 *
 * Reszta programu wie tylko tyle, ile widzi w przegladarce. Ten modul pyta
 * o to samo Spotify i porownuje obie odpowiedzi. Interesuja go trzy pytania,
 * ustawione od najgrozniejszego:
 *
 *   1. Czy konto ma Premium?          Bez niego web player nie zagra ani sekundy,
 *                                     a program probowalby w nieskonczonosc.
 *   2. Czy Spotify widzi odtwarzanie? Karta moze wygladac na grajaca, gdy strumien
 *                                     dawno padl albo przeniosl sie gdzie indziej.
 *   3. Czy cokolwiek trafia do historii? To jedyne pytanie, ktore naprawde sie liczy.
 *                                     Granie, ktorego Spotify nie zapisuje, jest
 *                                     wylacznie mieleniem procesora.
 *
 * Modul niczego nie naprawia i nie wysyla powiadomien - wydaje werdykt.
 * Co z nim zrobic, decyduje orkiestrator, tak samo jak przy bledach playera.
 *
 * Werdykty:
 *   ok      , Spotify potwierdza to, co widzi przegladarka,
 *   warn    , cos sie nie zgadza, ale nie jest to awaria (np. przejete urzadzenie),
 *   bad     , potwierdzony problem, granie jest teraz bezuzyteczne,
 *   unknown , nie udalo sie zapytac (siec, limit zapytan) - to NIE jest oskarzenie,
 *   off     , kontrola wylaczona w .env.
 */
import type { Env } from '../config/env.js';
import type { Logger } from '../util/logger.js';
import { MINUTE } from '../util/time.js';
import { SpotifyApiError, type ApiProfile, type SpotifyApi } from './spotify-api.js';

export type HealthVerdict = 'ok' | 'warn' | 'bad' | 'unknown' | 'off';

export interface HealthReport {
  verdict: HealthVerdict;
  /** Krotki opis do logu, panelu i powiadomienia. */
  detail: string;
  /** Rodzaj problemu, po nim dziala wyciszanie powtorek na webhooku. */
  kind: string;
  /** Urzadzenie, na ktorym Spotify widzi odtwarzanie, gdy to nie web player. */
  foreignDevice: string | null;
  checkedAt: Date;
}

/** Wynik kontroli konta przy starcie, razem z tym, co Spotify o nim mowi. */
export interface AccountReport extends HealthReport {
  profile: ApiProfile | null;
}

function report(
  verdict: HealthVerdict,
  kind: string,
  detail: string,
  foreignDevice: string | null = null,
): HealthReport {
  return { verdict, kind, detail, foreignDevice, checkedAt: new Date() };
}

export class HealthMonitor {
  /** Kiedy wolno zadac Spotify kolejne pytanie o stan odtwarzania. */
  private nextCheckAt = 0;

  /**
   * Znacznik ostatniego wpisu w historii Spotify, jaki widzielismy.
   * Sluzy za kursor: kolejne zapytanie prosi wylacznie o to, co doszlo pozniej.
   */
  private lastScrobbleAt = 0;

  /** Ile kontroli z rzedu wypadlo zle. Podstawa decyzji o restarcie. */
  private problemStreak = 0;

  constructor(
    private readonly api: SpotifyApi,
    private readonly env: Env,
    private readonly log: Logger,
  ) {}

  get enabled(): boolean {
    return this.api.enabled;
  }

  /** Ile kontroli z rzedu zakonczylo sie werdyktem `bad`. */
  get problemsInRow(): number {
    return this.problemStreak;
  }

  /**
   * Czy nazbieralo sie tyle potwierdzonych problemow, ze warto wywrocic
   * sesje i pozwolic orkiestratorowi zbudowac przegladarke od nowa.
   */
  get shouldRecover(): boolean {
    return (
      this.env.SPOTIFY_API_AUTO_RECOVER && this.problemStreak >= this.env.SPOTIFY_API_FAIL_LIMIT
    );
  }

  /**
   * Kontrola konta, robiona raz przy starcie.
   *
   * Sprawdza dwie rzeczy naraz: czy klucze API w ogole dzialaja i czy konto
   * ma Premium. Konto bez Premium jest przypadkiem beznadziejnym - web player
   * nie odtworzy na nim niczego, wiec lepiej powiedziec to na starcie, niz
   * pozwolic programowi klikac przez cala noc w martwy przycisk.
   */
  async verifyAccount(): Promise<AccountReport> {
    if (!this.enabled) {
      return { ...report('off', 'api_off', 'Kontrola przez Web API wylaczona'), profile: null };
    }

    try {
      const profile = await this.api.profile();
      const who = profile.displayName || 'konto bez nazwy';

      if (profile.product !== 'premium') {
        return {
          ...report(
            'bad',
            'api_no_premium',
            `Konto "${who}" nie ma Premium (plan: ${profile.product}). ` +
              'Web player Spotify odtwarza muzyke wylacznie na kontach Premium, ' +
              'wiec program nie zagra ani jednej sekundy.',
          ),
          profile,
        };
      }

      return {
        ...report(
          'ok',
          'api_account_ok',
          `Konto "${who}" ma Premium${profile.country ? ` (${profile.country})` : ''}, ` +
            'kontrola przez Web API dziala',
        ),
        profile,
      };
    } catch (err) {
      return { ...this.describeApiError(err, 'kontrola konta'), profile: null };
    }
  }

  /**
   * Nowa sesja: kasuje liczniki i ustawia kursor historii na "teraz".
   *
   * Kursor musi ruszyc razem z sesja, inaczej pierwsze zapytanie o historie
   * zwrocilo by wpisy sprzed godzin i program uznalby, ze wszystko gra,
   * mimo ze biezaca sesja nie zapisala jeszcze niczego.
   */
  beginSession(): void {
    this.lastScrobbleAt = Date.now();
    this.nextCheckAt = Date.now() + this.env.SPOTIFY_API_CHECK_MINUTES * MINUTE;
  }

  /**
   * Kontrola w trakcie sesji. Zwraca `null`, gdy jeszcze nie czas na kolejne
   * pytanie - to normalny wynik, a nie brak odpowiedzi.
   *
   * Wolac WYLACZNIE wtedy, gdy przegladarka twierdzi, ze gra. Kontrola
   * odpowiada na pytanie "czy Spotify sie z tym zgadza", wiec zadana w chwili,
   * gdy sami wiemy o postoju, produkowalaby wylacznie falszywe alarmy.
   */
  async checkPlayback(): Promise<HealthReport | null> {
    if (!this.enabled) return null;
    if (Date.now() < this.nextCheckAt) return null;

    this.nextCheckAt = Date.now() + this.env.SPOTIFY_API_CHECK_MINUTES * MINUTE;

    let result: HealthReport;
    try {
      result = await this.inspect();
    } catch (err) {
      result = this.describeApiError(err, 'kontrola odtwarzania');
    }

    // tylko potwierdzony problem podbija licznik; nieudane zapytanie nie jest
    // dowodem na nic, a ostrzezenie o obcym urzadzeniu ma wlasna sciezke
    if (result.verdict === 'bad') this.problemStreak += 1;
    else if (result.verdict === 'ok') this.problemStreak = 0;

    return result;
  }

  /** Wlasciwa kontrola: stan odtwarzania, a po nim historia. */
  private async inspect(): Promise<HealthReport> {
    const playback = await this.api.playback();

    if (!playback) {
      return report(
        'bad',
        'api_playback_missing',
        'Przegladarka pokazuje odtwarzanie, ale Spotify nie widzi zadnego aktywnego ' +
          'urzadzenia. Ten czas nie zostanie nigdzie zaliczony.',
      );
    }

    if (!playback.isPlaying) {
      return report(
        'bad',
        'api_playback_paused',
        'Przegladarka pokazuje odtwarzanie, ale Spotify widzi je jako zatrzymane ' +
          `na "${playback.deviceName}".`,
      );
    }

    // Historia jest sprawdzana ZAWSZE, niezaleznie od tego, na jakim urzadzeniu
    // Spotify widzi granie. Rozpoznawanie wlasnego web playera po nazwie jest
    // zgadywaniem, a pomylka nie ma prawa wylaczyc jedynej kontroli, ktora
    // odpowiada na pytanie "czy to sie w ogole liczy".
    const history = await this.checkHistory(playback.trackTitle);
    if (history.verdict !== 'ok' || playback.isWebPlayer) return history;

    // Obce urzadzenie jest tu wylacznie informacja. O ustepowaniu miejsca
    // decyduje odczyt z DOM-u (player.targetDeviceName), ktory patrzy na
    // nasza wlasna karte i nie musi niczego zgadywac po nazwie - tam tez jest
    // powiadomienie o przejeciu konta. Alarm z dwoch zrodel naraz, z ktorych
    // jedno bywa w bledzie, byl by gorszy niz jeden pewny.
    return {
      ...history,
      detail:
        `${history.detail} Odtwarzanie celuje w "${playback.deviceName}" ` +
        `(${playback.deviceType}), a nie w web player.`,
      foreignDevice: playback.deviceName,
    };
  }

  /**
   * Czy Spotify faktycznie zapisuje to, co gramy.
   *
   * Jedyna kontrola, ktora sprawdza to, o co w calym projekcie chodzi.
   * Utwor trafia do historii dopiero po okolo 30 sekundach grania, a sam wpis
   * potrafi pojawic sie z opoznieniem, wiec werdykt zapada dopiero po
   * SPOTIFY_API_SCROBBLE_GRACE_MINUTES ciszy - kilkanascie minut zapasu jest
   * tansze niz jeden falszywy alarm o drugiej w nocy.
   */
  private async checkHistory(currentTrack: string): Promise<HealthReport> {
    const plays = await this.api.recentlyPlayed(this.lastScrobbleAt);

    if (plays.length > 0) {
      const newest = Math.max(...plays.map((play) => play.playedAt.getTime()));
      this.lastScrobbleAt = Math.max(this.lastScrobbleAt, newest);

      return report(
        'ok',
        'api_ok',
        `Spotify potwierdza odtwarzanie${currentTrack ? ` ("${currentTrack}")` : ''} ` +
          `i zapisalo ${plays.length} ${plays.length === 1 ? 'utwor' : 'utworow'} w historii.`,
      );
    }

    const silentMinutes = Math.round((Date.now() - this.lastScrobbleAt) / MINUTE);
    if (silentMinutes >= this.env.SPOTIFY_API_SCROBBLE_GRACE_MINUTES) {
      return report(
        'bad',
        'api_no_history',
        `Spotify od ${silentMinutes} min nie zapisalo w historii ani jednego utworu, ` +
          'mimo ze odtwarzanie trwa. Te minuty nie policza sie do podsumowania roku.',
      );
    }

    return report(
      'ok',
      'api_ok',
      `Spotify potwierdza odtwarzanie${currentTrack ? ` ("${currentTrack}")` : ''}, ` +
        `ostatni wpis w historii ${silentMinutes} min temu.`,
    );
  }

  /**
   * Nieudane zapytanie to problem z API, a nie z odtwarzaniem.
   *
   * Rozroznienie jest tu wazne: gdyby zerwana siec liczyla sie jako awaria
   * odtwarzania, program restartowalby przegladarke za kazdym razem, gdy VPS
   * kichnie. Wyjatkiem sa odrzucone klucze - te nie naprawia sie same i warto
   * o nich powiedziec glosno.
   */
  private describeApiError(err: unknown, what: string): HealthReport {
    if (err instanceof SpotifyApiError && err.isAuthProblem) {
      return report(
        'warn',
        'api_auth_failed',
        `Spotify odrzucilo klucze API przy probie "${what}" (HTTP ${err.status}). ` +
          'Odswiez je poleceniem  npm run spotify:auth  albo wylacz kontrole ' +
          '(SPOTIFY_API_ENABLED=false). Odtwarzanie dziala dalej, ale bez nadzoru.',
      );
    }

    const message = err instanceof Error ? err.message : String(err);
    this.log.debug(`Nieudana ${what}: ${message}`);

    return report('unknown', 'api_unreachable', `Nie udalo sie zapytac Spotify (${message})`);
  }
}
