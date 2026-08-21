/**
 * Uruchomienie przegladarki dla web playera Spotify.
 *
 * WAZNE, dlaczego prawdziwy Chrome, a nie Chromium z Playwrighta:
 * Spotify odtwarza muzyke przez EME/Widevine (DRM). Otwarty Chromium nie zawiera
 * modulu Widevine, wiec odtwarzanie nigdy nie ruszy. Uzywamy zainstalowanego
 * w systemie google-chrome-stable (channel: chrome) i dlatego zaleznoscia jest
 * playwright-core, ktore nie pobiera wlasnych przegladarek.
 *
 * Na VPS: HEADLESS=false uruchamiane pod xvfb-run. Tryb headless lamie Widevine.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import type { Env } from '../config/env.js';
import type { Logger } from '../util/logger.js';
import { OFFSCREEN_WINDOW_ARG, shouldHideWindow, startWindowHider } from './window.js';

type StoredCookie = Parameters<BrowserContext['addCookies']>[0][number];

interface StoredOrigin {
  origin: string;
  localStorage: Array<{ name: string; value: string }>;
}

interface StoredAuthState {
  cookies?: StoredCookie[];
  origins?: StoredOrigin[];
}

export interface BrowserSession {
  context: BrowserContext;
  page: Page;
  close(): Promise<void>;
  /** Zapisuje cookies/localStorage do pliku, niezaleznie od profilu Chrome na dysku. */
  saveAuthState(): Promise<void>;
}

/** Rok w sekundach, tyle zycia dostaja ciasteczka sesji logowania. */
const COOKIE_TTL_SECONDS = 365 * 24 * 60 * 60;

/** Klucz-znacznik w localStorage, pilnuje jednorazowego odtworzenia stanu. */
const RESTORE_MARKER = '__swb_restored_at';

/**
 * Zrzut sesji trzymany osobno od profilu Chrome.
 *
 * Bez tego pliku logowanie nie przezyloby ani jednego restartu: Spotify wydaje
 * `sp_dc` i `sp_key` jako ciasteczka SESYJNE (expires = -1), a takich Chrome
 * z zasady nie zapisuje na dysk. W profilu na dysku zostaja wylacznie drobiazgi
 * (sp_t, zgody OneTrust), wiec to ten plik jest faktycznym nosnikiem sesji.
 */
function authStatePath(env: Env): string {
  return resolvePath(env.DATA_DIR, 'auth-state.json');
}

/** Wspolny mianownik ciasteczka z `storageState()` i z `addCookies()`. */
type CookieLike = { name: string; domain?: string; expires?: number };

/** Czy ciasteczko nalezy do Spotify. Reszta (Google, YouTube) jest nam zbedna. */
function isSpotifyCookie(cookie: CookieLike): boolean {
  return /(^|\.)spotify\.com$/i.test(cookie.domain ?? '');
}

/**
 * Zamienia ciasteczka sesyjne Spotify na trwale.
 *
 * `expires: -1` znaczy "skasuj przy zamknieciu przegladarki". Dopisanie realnej
 * daty waznosci sprawia, ze sesje zapamietuje takze sam profil Chrome, a nie
 * tylko nasz plik, wiec logowanie przezywa nawet twarde ubicie procesu.
 */
function makeCookiesPersistent<T extends CookieLike>(cookies: T[]): T[] {
  const expiresAt = Math.floor(Date.now() / 1000) + COOKIE_TTL_SECONDS;

  return cookies.map((cookie) =>
    isSpotifyCookie(cookie) && (cookie.expires === undefined || cookie.expires <= 0)
      ? { ...cookie, expires: expiresAt }
      : cookie,
  );
}

/**
 * Wstrzykuje wczesniej zapisane cookies i localStorage do swiezo uruchomionego
 * kontekstu. launchPersistentContext nie wspiera opcji storageState wprost,
 * wiec robimy to recznie: addCookies dla ciasteczek, addInitScript dla
 * localStorage (ustawiane dopiero, gdy strona faktycznie wejdzie na dany origin).
 */
async function restoreAuthState(context: BrowserContext, env: Env, log: Logger): Promise<void> {
  const statePath = authStatePath(env);
  if (!existsSync(statePath)) {
    log.info('Brak zapisanej sesji, przy tym starcie bedzie potrzebny kod z e-maila');
    return;
  }

  let state: StoredAuthState;
  try {
    state = JSON.parse(readFileSync(statePath, 'utf8')) as StoredAuthState;
  } catch (err) {
    // uszkodzony plik nie moze przerwac startu, ale musi byc widoczny w logu
    log.warn(`Nie udalo sie odczytac ${statePath}, sesja zostanie zalozona od nowa`, err);
    return;
  }

  const cookies = makeCookiesPersistent((state.cookies ?? []).filter(isSpotifyCookie));

  if (!cookies.length) {
    log.warn('Zapisany stan nie zawiera ciasteczek Spotify, bedzie potrzebne logowanie');
  } else {
    try {
      await context.addCookies(cookies);
      log.info(`Wczytano zapisana sesje (${cookies.length} ciasteczek Spotify)`);
    } catch (err) {
      // addCookies odrzuca CALA paczke, gdy choc jedno ciasteczko jest wadliwe -
      // wtedy dokladamy je pojedynczo, zeby jedno zepsute nie kosztowalo sesji
      log.warn('Zbiorcze wczytanie ciasteczek odrzucone, dokladam pojedynczo', err);

      const rejected: string[] = [];
      for (const cookie of cookies) {
        try {
          await context.addCookies([cookie]);
        } catch {
          rejected.push(cookie.name);
        }
      }

      log.warn(
        `Wczytano ${cookies.length - rejected.length}/${cookies.length} ciasteczek` +
          (rejected.length ? `, odrzucone: ${rejected.join(', ')}` : ''),
      );
    }
  }

  if (!state.origins?.length) return;

  // Stempel czasu pliku sluzy za wersje zrzutu: localStorage odtwarzamy raz na
  // zrzut, a nie przy kazdej nawigacji. Ciagle nadpisywanie kasowalo swieze dane
  // web playera, zapisane juz po zalogowaniu.
  const stamp = String(statSync(statePath).mtimeMs);

  await context.addInitScript(
    (payload: { origins: StoredOrigin[]; stamp: string; marker: string }) => {
      const g = globalThis as unknown as { location: { origin: string }; localStorage: Storage };
      const match = payload.origins.find((o) => o.origin === g.location.origin);
      if (!match) return;

      try {
        if (g.localStorage.getItem(payload.marker) === payload.stamp) return;
        for (const { name, value } of match.localStorage) {
          g.localStorage.setItem(name, value);
        }
        g.localStorage.setItem(payload.marker, payload.stamp);
      } catch {
        // prywatny profil / zablokowany localStorage, pomijamy
      }
    },
    { origins: state.origins, stamp, marker: RESTORE_MARKER },
  );
}

/**
 * Sprawdza, czy przegladarka ma dzialajacy modul Widevine.
 *
 * Bez niego web player wyglada normalnie i przycisk play daje sie klikac, tyle ze
 * muzyka nigdy nie rusza. Osobny test zamienia to w jednoznaczny komunikat
 * zamiast zgadywanki "nie udalo sie uruchomic odtwarzania".
 * Wymaga strony w bezpiecznym kontekscie (https), EME nie dziala na about:blank.
 */
export async function checkWidevine(page: Page): Promise<{ ok: boolean; detail: string }> {
  try {
    return await page.evaluate(async () => {
      // projekt nie ma wlaczonej biblioteki typow DOM, stad reczne rzutowanie
      const { navigator } = globalThis as unknown as {
        navigator: {
          requestMediaKeySystemAccess(
            keySystem: string,
            configurations: unknown[],
          ): Promise<{ keySystem: string; createMediaKeys(): Promise<unknown> }>;
        };
      };

      try {
        const access = await navigator.requestMediaKeySystemAccess('com.widevine.alpha', [
          {
            initDataTypes: ['cenc'],
            audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
          },
        ]);
        await access.createMediaKeys();
        return { ok: true, detail: access.keySystem };
      } catch (err) {
        return {
          ok: false,
          detail: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
        };
      }
    });
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

/** Flagi Chrome dostosowane do pracy bezobslugowej na serwerze. */
function buildArgs(env: Env, hideWindow: boolean): string[] {
  const args = [
    // odtwarzanie ma ruszac samo, bez gestu uzytkownika
    '--autoplay-policy=no-user-gesture-required',
    // ukrycie najbardziej oczywistego sladu automatyzacji
    '--disable-blink-features=AutomationControlled',
    // /dev/shm w kontenerach bywa za male i wywala karte
    '--disable-dev-shm-usage',
    '--window-size=1440,900',
  ];

  if (hideWindow) {
    // okno startuje od razu poza ekranem, dzieki czemu nie mignie uzytkownikowi
    // w oczy zanim skrypt z window.ts zdazy je przestawic
    args.push(OFFSCREEN_WINDOW_ARG);
  }

  // UWAGA: zadnego wlasnego --disable-features tutaj. Chrome bierze pod uwage
  // wylacznie OSTATNIE wystapienie tego przelacznika, a Playwright dokleja nasze
  // argumenty na koncu - wlasna lista skasowalaby cala jego (m.in. wylaczenie
  // DestroyProfileOnBrowserClose, MediaRouter i GlobalMediaControls).
  // Karta w tle i tak nie przymarza, zalatwiaja to domyslne flagi Playwrighta:
  // --disable-backgrounding-occluded-windows, --disable-renderer-backgrounding
  // oraz --disable-background-timer-throttling.

  if (env.MUTE_AUDIO) {
    // dzwiek jest zbedny na VPS; wyciszenie w przegladarce nie wplywa na to,
    // ze Spotify zalicza odtworzenie
    args.push('--mute-audio');
  }

  if (env.NO_SANDBOX) {
    // wymagane, gdy proces dziala jako root (typowe na swiezym VPS)
    args.push('--no-sandbox');

    // --disable-setuid-sandbox dotyczy wylacznie Linuksa. Na Windowsie Chrome
    // uznaje ja za nieznana i wiesza nad strona zolty pasek "Uzyto
    // nieobslugiwanej flagi", ktory przy okazji przesuwa cala zawartosc w dol.
    if (process.platform !== 'win32') {
      args.push('--disable-setuid-sandbox');
    }
  }

  return args;
}

/** Odstepstwa od domyslnego zachowania startu przegladarki. */
export interface LaunchOptions {
  /**
   * Czy okno ma zjechac poza ekran (Windows). Domyslnie tak, ale np. reczne
   * logowanie z `npm run login` musi byc widoczne - inaczej nie da sie klikac
   * w captche ani zobaczyc, na czym zatrzymal sie formularz.
   */
  hideWindow?: boolean;
}

/**
 * Startuje trwaly profil przegladarki.
 * Profil na dysku sprawia, ze ciasteczka sesji przezywaja restart procesu -
 * bez tego kod OTP bylby potrzebny po kazdym uruchomieniu.
 */
export async function launchBrowser(
  env: Env,
  log: Logger,
  options: LaunchOptions = {},
): Promise<BrowserSession> {
  const profileDir = resolvePath(env.PROFILE_DIR);
  mkdirSync(profileDir, { recursive: true });

  const hideWindow = shouldHideWindow(env, options.hideWindow ?? true);

  log.info(`Uruchamiam przegladarke (kanal: ${env.BROWSER_CHANNEL}, headless: ${env.HEADLESS})`);
  log.debug(`Profil przegladarki: ${profileDir}`);

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: env.HEADLESS,
    channel: env.CHROME_EXECUTABLE_PATH ? undefined : env.BROWSER_CHANNEL,
    executablePath: env.CHROME_EXECUTABLE_PATH || undefined,
    args: buildArgs(env, hideWindow),
    ignoreDefaultArgs: [
      // pasek "przegladarka sterowana przez automat"
      '--enable-automation',
      // KLUCZOWE dla odtwarzania: Playwright domyslnie wylacza aktualizator
      // komponentow, a to wlasnie on rejestruje modul Widevine (DRM). Z ta flaga
      // navigator.requestMediaKeySystemAccess('com.widevine.alpha') konczy sie
      // bledem NotSupportedError i Spotify nie zagra ani jednej sekundy.
      '--disable-component-update',
    ],
    viewport: { width: 1440, height: 900 },
    // wymuszenie angielskiego UI, dzieki temu selektory tekstowe sa przewidywalne
    locale: 'en-US',
    timezoneId: env.TZ,
    slowMo: env.SLOW_MO_MS || undefined,
    permissions: [],
  });

  context.setDefaultTimeout(30_000);
  context.setDefaultNavigationTimeout(env.NAV_TIMEOUT_MS);

  // drobna maskarada: domyslnie navigator.webdriver zwraca true
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });

  // niezalezna od profilu Chrome kopia cookies/localStorage - to ona przenosi
  // sesje logowania miedzy uruchomieniami
  await restoreAuthState(context, env, log);

  // profil trwaly startuje z jedna otwarta karta, korzystamy z niej
  const page = context.pages()[0] ?? (await context.newPage());

  // dopiero teraz, gdy okno faktycznie istnieje, ma sens szukanie go w systemie
  const hider = hideWindow ? startWindowHider(env, log, profileDir) : null;

  let closed = false;

  return {
    context,
    page,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      hider?.stop();
      try {
        await context.close();
      } catch (err) {
        log.debug('Blad przy zamykaniu przegladarki (ignorowany)', err);
      }
    },
    async saveAuthState(): Promise<void> {
      if (closed) return;
      try {
        const state = await context.storageState();
        state.cookies = makeCookiesPersistent(state.cookies);

        // Zapis idzie takze przy awaryjnym zamykaniu przegladarki, a wtedy
        // kontekst bywa juz wyczyszczony. Nadpisanie dobrego zrzutu pustka
        // kosztowaloby kolejny kod z e-maila, wiec bez ciasteczka logowania
        // zostawiamy poprzednia wersje pliku.
        const statePath = authStatePath(env);
        if (!state.cookies.some((cookie) => cookie.name === 'sp_dc')) {
          if (existsSync(statePath)) {
            log.debug('Kontekst nie ma juz ciasteczka sp_dc, zostawiam poprzedni zrzut sesji');
            return;
          }
          log.warn('Zapisuje stan sesji bez ciasteczka logowania, kolejny start poprosi o kod');
        }

        mkdirSync(resolvePath(env.DATA_DIR), { recursive: true });

        // zapis przez plik tymczasowy, zeby ubicie procesu w trakcie
        // nie zostawilo obcietego (czyli bezuzytecznego) zrzutu sesji
        const tempPath = `${statePath}.tmp`;
        writeFileSync(tempPath, JSON.stringify(state, null, 2), 'utf8');
        renameSync(tempPath, statePath);

        log.debug(`Zapisano stan sesji (${state.cookies.length} ciasteczek)`);
      } catch (err) {
        log.warn('Nie udalo sie zapisac stanu sesji, kolejny start moze wymagac kodu', err);
      }
    },
  };
}
