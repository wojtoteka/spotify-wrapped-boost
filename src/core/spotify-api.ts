/**
 * Klient Web API Spotify, czyli drugie zrodlo prawdy o odtwarzaniu.
 *
 * Caly program steruje muzyka przez przegladarke i o tym, czy cos gra,
 * dowiaduje sie z DOM-u web playera. To dziala, ale ma slaby punkt: DOM
 * pokazuje tylko to, co narysowal sobie odtwarzacz w karcie. Nie odpowiada
 * na pytanie, ktore jest tu najwazniejsze - czy SPOTIFY po swojej stronie
 * faktycznie widzi to odtwarzanie i czy je zalicza.
 *
 * Web API odpowiada na nie wprost:
 *   /v1/me                        , czy konto ma Premium (bez niego web player nie zagra),
 *   /v1/me/player                 , co Spotify widzi teraz i na jakim urzadzeniu,
 *   /v1/me/player/recently-played , co Spotify NAPRAWDE zapisalo w historii.
 *
 * Ostatni punkt jest sednem calego projektu: odtwarzanie, ktore nie trafia do
 * historii, nie liczy sie do niczego. Przegladarka moze grac godzinami i nadal
 * byc bezuzyteczna, a bez tego zapytania nikt by sie o tym nie dowiedzial.
 *
 * ZASADA: zaden blad API nie zatrzymuje odtwarzania. Klient rzuca wyjatkiem,
 * a decyzje, co z tym zrobic, podejmuje HealthMonitor w core/health.ts.
 */
import type { Env } from '../config/env.js';
import type { Logger } from '../util/logger.js';

/** Uprawnienia, o ktore prosi `npm run spotify:auth`. Wylacznie do odczytu. */
export const REQUIRED_SCOPES = [
  'user-read-private', // /v1/me, potrzebne do sprawdzenia Premium
  'user-read-playback-state', // /v1/me/player
  'user-read-currently-playing',
  'user-read-recently-played', // historia, czyli co faktycznie sie zaliczylo
] as const;

export const TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const API_BASE = 'https://api.spotify.com';

const REQUEST_TIMEOUT_MS = 10_000;

/** Blad odpowiedzi Spotify. `status` 0 oznacza, ze nie doszlo nawet polaczenie. */
export class SpotifyApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }

  /** Czy problem lezy po stronie kluczy, a nie po stronie sieci. */
  get isAuthProblem(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

/** To, co Spotify widzi w tej chwili. */
export interface ApiPlayback {
  isPlaying: boolean;
  deviceName: string;
  deviceType: string;
  /** Czy odtwarzanie celuje w web player, czyli w nasza przegladarke. */
  isWebPlayer: boolean;
  trackTitle: string;
  trackArtist: string;
  /** Kontekst odtwarzania, np. "spotify:playlist:37i9dQZEVXbN6itCcaL3Tt". */
  contextUri: string;
}

/** Konto widziane oczami Spotify. */
export interface ApiProfile {
  displayName: string;
  /** "premium" | "free" | "open". Web player gra wylacznie na Premium. */
  product: string;
  country: string;
}

/** Pojedynczy wpis z historii odtwarzania. */
export interface ApiPlay {
  playedAt: Date;
  title: string;
  artist: string;
}

export interface SpotifyApi {
  readonly enabled: boolean;
  profile(): Promise<ApiProfile>;
  /** `null`, gdy Spotify nie widzi zadnego aktywnego odtwarzania. */
  playback(): Promise<ApiPlayback | null>;
  /** Historia od podanego momentu, od najnowszej. */
  recentlyPlayed(afterMs: number): Promise<ApiPlay[]>;
}

/** Wersja pusta, gdy SPOTIFY_API_ENABLED=false. Nigdy nie jest odpytywana. */
export class NullSpotifyApi implements SpotifyApi {
  readonly enabled = false;
  async profile(): Promise<ApiProfile> {
    throw new SpotifyApiError('Kontrola przez Web API jest wylaczona', 0);
  }
  async playback(): Promise<ApiPlayback | null> {
    return null;
  }
  async recentlyPlayed(): Promise<ApiPlay[]> {
    return [];
  }
}

/**
 * Czy nazwa urzadzenia opisuje web player.
 *
 * Spotify rejestruje karte przegladarki jako "Web Player (Chrome)" albo
 * podobnie, z nazwa silnika w nawiasie. Rozpoznanie jest celowo szerokie:
 * pomylka w te strone konczy sie najwyzej brakiem ostrzezenia, a pomylka
 * w druga oznaczalaby ciagle alarmy o "obcym urzadzeniu" na wlasnej karcie.
 */
export function looksLikeWebPlayer(deviceName: string): boolean {
  return /web ?player|przegladarce|this browser/i.test(deviceName);
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
}

/** Klucze aplikacji jako naglowek Basic, wymagany przy wymianie tokenow. */
function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

/**
 * Wymienia refresh token na token dostepowy.
 *
 * Osobna funkcja, a nie metoda klasy, bo korzysta z niej takze CLI
 * `npm run spotify:auth` przy sprawdzaniu swiezo wydanych kluczy.
 */
export async function exchangeRefreshToken(
  clientId: string,
  clientSecret: string,
  refreshToken: string,
): Promise<{ accessToken: string; expiresInSeconds: number }> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: basicAuth(clientId, clientSecret),
    },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch((err: unknown) => {
    throw new SpotifyApiError(
      `Nie udalo sie polaczyc z accounts.spotify.com: ${(err as Error).message}`,
      0,
    );
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new SpotifyApiError(
      `Odswiezenie tokenu odrzucone (HTTP ${response.status}). ${body.slice(0, 300)}`.trim(),
      response.status,
    );
  }

  const payload = (await response.json()) as TokenResponse;
  return { accessToken: payload.access_token, expiresInSeconds: payload.expires_in };
}

export class WebApiClient implements SpotifyApi {
  readonly enabled = true;

  private accessToken = '';
  /** Kiedy token przestaje byc wazny; odswiezamy go z minutowym zapasem. */
  private tokenExpiresAt = 0;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly refreshToken: string,
    private readonly log: Logger,
  ) {}

  /** Wazny token dostepowy, odswiezany dopiero wtedy, gdy trzeba. */
  private async token(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt) return this.accessToken;

    const issued = await exchangeRefreshToken(this.clientId, this.clientSecret, this.refreshToken);
    this.accessToken = issued.accessToken;
    // minuta zapasu, zeby token nie wygasl w locie miedzy sprawdzeniem waznosci
    // a wyslaniem zapytania
    this.tokenExpiresAt = Date.now() + Math.max(60, issued.expiresInSeconds - 60) * 1_000;
    this.log.debug(`Odswiezono token dostepowy (wazny ${issued.expiresInSeconds} s)`);

    return this.accessToken;
  }

  /**
   * Zapytanie do API. `null` oznacza pusta odpowiedz (HTTP 204), czyli
   * "Spotify nic teraz nie odtwarza" - to poprawny stan, nie blad.
   *
   * Przy 401 token jest kasowany i zapytanie leci raz jeszcze: dostep moze
   * wygasnac tuz po naszym sprawdzeniu waznosci, a jednorazowa powtorka
   * jest tansza niz falszywy alarm.
   */
  private async request<T>(path: string, retryOnAuthError = true): Promise<T | null> {
    const response = await fetch(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${await this.token()}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).catch((err: unknown) => {
      throw new SpotifyApiError(`Brak polaczenia z api.spotify.com: ${(err as Error).message}`, 0);
    });

    if (response.status === 204) return null;

    if (response.status === 401 && retryOnAuthError) {
      this.accessToken = '';
      this.tokenExpiresAt = 0;
      return this.request<T>(path, false);
    }

    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after')) || 0;
      throw new SpotifyApiError(
        `Spotify prosi o przerwe w zapytaniach (429, ponow za ${retryAfter} s)`,
        429,
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new SpotifyApiError(
        `Zapytanie ${path} zwrocilo HTTP ${response.status}. ${body.slice(0, 300)}`.trim(),
        response.status,
      );
    }

    return (await response.json()) as T;
  }

  async profile(): Promise<ApiProfile> {
    const data = await this.request<{
      display_name?: string;
      product?: string;
      country?: string;
    }>('/v1/me');

    if (!data) throw new SpotifyApiError('Spotify nie zwrocilo danych konta', 0);

    return {
      displayName: data.display_name ?? '',
      product: (data.product ?? 'unknown').toLowerCase(),
      country: data.country ?? '',
    };
  }

  async playback(): Promise<ApiPlayback | null> {
    const data = await this.request<{
      is_playing?: boolean;
      device?: { name?: string; type?: string };
      context?: { uri?: string } | null;
      item?: { name?: string; artists?: Array<{ name?: string }> } | null;
    }>('/v1/me/player');

    // brak ciala odpowiedzi = Spotify nie ma zadnego aktywnego urzadzenia
    if (!data || !data.device) return null;

    const deviceName = data.device.name ?? '';
    const artists = (data.item?.artists ?? [])
      .map((artist) => artist.name ?? '')
      .filter((name) => name.length > 0);

    return {
      isPlaying: data.is_playing === true,
      deviceName,
      deviceType: data.device.type ?? '',
      isWebPlayer: looksLikeWebPlayer(deviceName),
      trackTitle: data.item?.name ?? '',
      trackArtist: artists.join(', '),
      contextUri: data.context?.uri ?? '',
    };
  }

  async recentlyPlayed(afterMs: number): Promise<ApiPlay[]> {
    const query = new URLSearchParams({ limit: '50' });
    // "after" przyjmuje znacznik czasu w milisekundach i zwraca wylacznie to,
    // co zostalo zapisane pozniej - dokladnie tyle, ile trzeba, zeby
    // odpowiedziec na pytanie "czy od tamtej pory cokolwiek doszlo"
    if (afterMs > 0) query.set('after', String(Math.floor(afterMs)));

    const data = await this.request<{
      items?: Array<{
        played_at?: string;
        track?: { name?: string; artists?: Array<{ name?: string }> };
      }>;
    }>(`/v1/me/player/recently-played?${query.toString()}`);

    return (data?.items ?? [])
      .map((item) => ({
        playedAt: new Date(item.played_at ?? 0),
        title: item.track?.name ?? '',
        artist: (item.track?.artists ?? [])
          .map((artist) => artist.name ?? '')
          .filter((name) => name.length > 0)
          .join(', '),
      }))
      .filter((play) => !Number.isNaN(play.playedAt.getTime()));
  }
}

/** Wybiera implementacje na podstawie konfiguracji z .env. */
export function createSpotifyApi(env: Env, log: Logger): SpotifyApi {
  if (!env.SPOTIFY_API_ENABLED) return new NullSpotifyApi();

  return new WebApiClient(
    env.SPOTIFY_CLIENT_ID,
    env.SPOTIFY_CLIENT_SECRET,
    env.SPOTIFY_REFRESH_TOKEN,
    log.child('api'),
  );
}
