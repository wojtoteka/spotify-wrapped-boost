/**
 * Logowanie do Spotify.
 *
 * Sciezka domyslna to logowanie kodem jednorazowym (OTP) wysylanym na e-mail
 * podany w .env, tak, jak Spotify obsluguje dzis konta bez hasla. Jesli
 * w .env ustawiono SPOTIFY_PASSWORD, program probuje najpierw hasla.
 *
 * Dzieki zrzutowi sesji w data/auth-state.json kod jest potrzebny tylko przy
 * pierwszym uruchomieniu albo po wygasnieciu sesji.
 */
import type { Page } from 'playwright-core';
import type { Env } from '../config/env.js';
import type { Logger } from '../util/logger.js';
import type { Notifier } from '../util/notifier.js';
import { NullNotifier } from '../util/notifier.js';
import { bypassCaptchaIfPresent } from './captcha.js';
import { requestOtp } from '../util/prompt.js';
import { MINUTE, sleep } from '../util/time.js';
import { clickFirst, firstVisible, humanDelay, isAnyVisible, typeHumanLike } from './dom.js';
import { SELECTORS } from './selectors.js';

const WEB_PLAYER_URL = 'https://open.spotify.com/';

export class AuthError extends Error {}

/** Zamyka baner cookies i ewentualne modale zaslaniajace interfejs. */
export async function dismissOverlays(page: Page): Promise<void> {
  await clickFirst(page, SELECTORS.cookieAccept, 2_500);
  await clickFirst(page, SELECTORS.dismissDialog, 1_500);
}

/**
 * Czy w biezacej karcie jestesmy zalogowani.
 *
 * Zamiast czekac caly limit na awatar, scigamy dwa sygnaly: awatar znaczy
 * "zalogowany", a widoczny przycisk logowania znaczy "na pewno nie". Dzieki temu
 * odpowiedz negatywna pada od razu, a na pozytywna mozemy czekac dluzej -
 * web player po zimnym starcie potrafi rysowac awatar kilkanascie sekund
 * i krotszy limit falszywie zglaszal brak sesji.
 */
export async function isLoggedIn(page: Page, timeoutMs = 25_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  do {
    if (await isAnyVisible(page, SELECTORS.userWidget, 400)) return true;
    if (await isAnyVisible(page, SELECTORS.loginEntry, 250)) return false;
    await sleep(400);
  } while (Date.now() < deadline);

  return false;
}

/** Wpisuje kod OTP. Obsluguje zarowno jedno pole, jak i rozbicie na 6 kratek. */
async function fillOtpCode(page: Page, code: string, log: Logger): Promise<void> {
  const input = await firstVisible(page, SELECTORS.otpInput, 20_000);
  if (!input) throw new AuthError('Nie znalazlem pola na kod jednorazowy');

  await input.click({ timeout: 5_000 });

  // Spotify renderuje kod raz jako jedno pole, raz jako serie kratek.
  // Pisanie z klawiatury dziala w obu przypadkach, bo fokus przeskakuje sam.
  await page.keyboard.type(code, { delay: 140 });
  log.debug('Kod wpisany, czekam na weryfikacje');

  await humanDelay(600, 1_400);

  // czesc wariantow formularza wysyla sie sama po ostatniej cyfrze
  await clickFirst(page, SELECTORS.loginSubmit, 3_000);
}

/** Wypelnia haslo i zatwierdza formularz. */
async function fillPassword(page: Page, password: string, log: Logger): Promise<boolean> {
  // Spotify moze domyslnie proponowac kod, trzeba przelaczyc na haslo
  if (!(await isAnyVisible(page, SELECTORS.loginPassword, 3_000))) {
    await clickFirst(page, SELECTORS.passwordOption, 4_000);
  }

  const input = await firstVisible(page, SELECTORS.loginPassword, 8_000);
  if (!input) return false;

  log.info('Loguje sie haslem z .env');
  await typeHumanLike(input, password);
  await humanDelay();
  await clickFirst(page, SELECTORS.loginSubmit, 5_000);
  return true;
}

/**
 * Doprowadza karte do stanu zalogowanego.
 * Rzuca AuthError, gdy sie nie uda, wywolujacy decyduje o ponowieniu.
 */
export async function ensureLoggedIn(
  page: Page,
  env: Env,
  log: Logger,
  signal?: AbortSignal,
  notifier: Notifier = new NullNotifier(),
): Promise<void> {
  log.info('Sprawdzam stan sesji Spotify');
  await page.goto(WEB_PLAYER_URL, { waitUntil: 'domcontentloaded' });
  await dismissOverlays(page);

  if (await isLoggedIn(page)) {
    log.info('Zapisana sesja jest wazna, logowanie pominiete');
    return;
  }

  log.warn('Brak aktywnej sesji, rozpoczynam logowanie');

  // To jest ten moment, o ktorym warto wiedziec od razu: dalej program albo
  // zaloguje sie sam haslem, albo utknie na kodzie z e-maila, ktory ktos
  // musi mu podac recznie.
  notifier.notify({
    level: 'warn',
    kind: 'session_expired',
    title: 'Sesja Spotify wygasla',
    message:
      'Program zostal wylogowany i probuje zalogowac sie ponownie. ' +
      (env.SPOTIFY_PASSWORD
        ? 'Najpierw sprobuje hasla z .env.'
        : 'Za chwile poprosi o jednorazowy kod wyslany na e-mail.'),
    fields: { Konto: env.SPOTIFY_EMAIL },
  });

  // przejscie do formularza: przyciskiem albo bezposrednio adresem
  if (!(await clickFirst(page, SELECTORS.loginEntry, 5_000))) {
    await page.goto('https://accounts.spotify.com/en/login', { waitUntil: 'domcontentloaded' });
  }
  await dismissOverlays(page);

  const emailInput = await firstVisible(page, SELECTORS.loginUsername, 20_000);
  if (!emailInput) {
    throw new AuthError(
      'Nie znalazlem pola na adres e-mail. Spotify prawdopodobnie zmienil formularz ' +
        'logowania albo wyswietlil weryfikacje (captcha).',
    );
  }

  log.info(`Wpisuje adres e-mail: ${env.SPOTIFY_EMAIL}`);
  await typeHumanLike(emailInput, env.SPOTIFY_EMAIL);

  // zaznaczenie "zapamietaj mnie" wydluza zycie sesji i ogranicza liczbe kodow
  const remember = await firstVisible(page, SELECTORS.rememberMe, 1_500);
  if (remember) {
    try {
      await remember.check({ timeout: 2_000 });
    } catch {
      // checkbox bywa ozdobnym elementem, brak mozliwosci zaznaczenia nie blokuje logowania
    }
  }

  await humanDelay();
  await clickFirst(page, SELECTORS.loginSubmit, 8_000);
  await sleep(2_500, signal);
  await dismissOverlays(page);
  await bypassCaptchaIfPresent(page, env, log);

  let authenticated = false;

  if (env.SPOTIFY_PASSWORD) {
    authenticated = await fillPassword(page, env.SPOTIFY_PASSWORD, log);
    if (!authenticated) log.warn('Logowanie haslem niedostepne, przechodze na kod z e-maila');
  }

  if (!authenticated) {
    // jesli Spotify pokazal wybor metod, wybieramy kod jednorazowy
    await clickFirst(page, SELECTORS.otpOption, 5_000);

    // bez czlowieka przy klawiaturze program stoi tu do wyczerpania limitu,
    // wiec prosba o kod musi dotrzec tam, gdzie ktos ja zobaczy
    notifier.notify({
      level: 'error',
      kind: 'otp_required',
      title: 'Potrzebny kod jednorazowy ze Spotify',
      message:
        `Spotify wyslal kod na ${env.SPOTIFY_EMAIL}. Program czeka na niego przez ` +
        `${env.OTP_TIMEOUT_MINUTES} min, potem sesja logowania przepadnie.\n` +
        `Podaj kod na serwerze:\n\`\`\`\necho 123456 > ${env.OTP_FILE}\n\`\`\``,
      fields: { 'Czas na reakcje': `${env.OTP_TIMEOUT_MINUTES} min` },
    });

    const code = await requestOtp({
      otpFile: env.OTP_FILE,
      timeoutMs: env.OTP_TIMEOUT_MINUTES * MINUTE,
      signal,
      log,
    });

    await fillOtpCode(page, code, log);
  }

  // po zatwierdzeniu Spotify przekierowuje na web playera, dajemy na to czas
  for (let attempt = 0; attempt < 4; attempt++) {
    if (signal?.aborted) throw new AuthError('Logowanie przerwane');
    await sleep(4_000, signal);
    await dismissOverlays(page);
    await bypassCaptchaIfPresent(page, env, log);
    if (await isLoggedIn(page, 8_000)) {
      log.info('Zalogowano pomyslnie');
      notifier.notify({
        level: 'warn',
        kind: 'login_success',
        title: 'Zalogowano ponownie',
        message: 'Sesja Spotify zostala odnowiona, program wraca do odtwarzania.',
        fields: { Konto: env.SPOTIFY_EMAIL },
      });
      return;
    }
    // czasem trzeba samemu wrocic na web playera
    await page.goto(WEB_PLAYER_URL, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
  }

  notifier.notify({
    level: 'error',
    kind: 'login_failed',
    title: 'Logowanie do Spotify nie powiodlo sie',
    message:
      'Program nie zdolal odzyskac sesji. Najczestsze przyczyny: bledny lub przeterminowany ' +
      'kod, wymagana weryfikacja captcha albo blokada logowania z adresu IP serwera. ' +
      'Bez recznego zalogowania (npm run login) odtwarzanie nie ruszy.',
    fields: { Konto: env.SPOTIFY_EMAIL },
  });

  throw new AuthError(
    'Logowanie nie powiodlo sie. Najczestsze przyczyny: bledny lub przeterminowany kod, ' +
      'wymagana weryfikacja captcha albo blokada logowania z adresu IP serwera.',
  );
}
