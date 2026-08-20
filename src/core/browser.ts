/**
 * Uruchomienie przegladarki dla web playera Spotify.
 *
 * WAZNE — dlaczego prawdziwy Chrome, a nie Chromium z Playwrighta:
 * Spotify odtwarza muzyke przez EME/Widevine (DRM). Otwarty Chromium nie zawiera
 * modulu Widevine, wiec odtwarzanie nigdy nie ruszy. Uzywamy zainstalowanego
 * w systemie google-chrome-stable (channel: chrome) i dlatego zaleznoscia jest
 * playwright-core, ktore nie pobiera wlasnych przegladarek.
 *
 * Na VPS: HEADLESS=false uruchamiane pod xvfb-run. Tryb headless lamie Widevine.
 */
import { mkdirSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import type { Env } from '../config/env.js';
import type { Logger } from '../util/logger.js';

export interface BrowserSession {
  context: BrowserContext;
  page: Page;
  close(): Promise<void>;
}

/** Flagi Chrome dostosowane do pracy bezobslugowej na serwerze. */
function buildArgs(env: Env): string[] {
  const args = [
    // odtwarzanie ma ruszac samo, bez gestu uzytkownika
    '--autoplay-policy=no-user-gesture-required',
    // ukrycie najbardziej oczywistego sladu automatyzacji
    '--disable-blink-features=AutomationControlled',
    // /dev/shm w kontenerach bywa za male i wywala karte
    '--disable-dev-shm-usage',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    // karta w tle nie moze byc throttlowana, bo odtwarzanie by przymarzalo
    '--disable-background-timer-throttling',
    '--disable-features=CalculateNativeWinOcclusion',
    '--window-size=1440,900',
  ];

  if (env.MUTE_AUDIO) {
    // dzwiek jest zbedny na VPS; wyciszenie w przegladarce nie wplywa na to,
    // ze Spotify zalicza odtworzenie
    args.push('--mute-audio');
  }

  if (env.NO_SANDBOX) {
    // wymagane, gdy proces dziala jako root (typowe na swiezym VPS)
    args.push('--no-sandbox', '--disable-setuid-sandbox');
  }

  return args;
}

/**
 * Startuje trwaly profil przegladarki.
 * Profil na dysku sprawia, ze ciasteczka sesji przezywaja restart procesu —
 * bez tego kod OTP bylby potrzebny po kazdym uruchomieniu.
 */
export async function launchBrowser(env: Env, log: Logger): Promise<BrowserSession> {
  const profileDir = resolvePath(env.PROFILE_DIR);
  mkdirSync(profileDir, { recursive: true });

  log.info(`Uruchamiam przegladarke (kanal: ${env.BROWSER_CHANNEL}, headless: ${env.HEADLESS})`);
  log.debug(`Profil przegladarki: ${profileDir}`);

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: env.HEADLESS,
    channel: env.CHROME_EXECUTABLE_PATH ? undefined : env.BROWSER_CHANNEL,
    executablePath: env.CHROME_EXECUTABLE_PATH || undefined,
    args: buildArgs(env),
    // usuwamy pasek informujacy o sterowaniu przez automat
    ignoreDefaultArgs: ['--enable-automation'],
    viewport: { width: 1440, height: 900 },
    // wymuszenie angielskiego UI — dzieki temu selektory tekstowe sa przewidywalne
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

  // profil trwaly startuje z jedna otwarta karta — korzystamy z niej
  const page = context.pages()[0] ?? (await context.newPage());

  let closed = false;

  return {
    context,
    page,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await context.close();
      } catch (err) {
        log.debug('Blad przy zamykaniu przegladarki (ignorowany)', err);
      }
    },
  };
}
