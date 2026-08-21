/**
 * npm run spotify:auth, jednorazowe wydanie kluczy do Web API.
 *
 * Kontrola przez Web API (core/health.ts) potrzebuje tokenu odswiezajacego,
 * a ten wydaje sie wylacznie w zamian za zgode klikniata w przegladarce.
 * Ten skrypt przeprowadza przez to raz, po czym token wpisuje sie do .env
 * i nie wraca sie do tematu - refresh token nie wygasa sam z siebie.
 *
 * Przebieg:
 *   1. skrypt stawia maly serwer pod adresem z SPOTIFY_REDIRECT_URI,
 *   2. wypisuje link do strony zgody Spotify (otwierasz go recznie, moze byc
 *      na innym komputerze, byle tunel do 127.0.0.1 sie zgadzal),
 *   3. Spotify odsyla przegladarke z kodem, skrypt wymienia go na tokeny,
 *   4. wypisuje linijki gotowe do wklejenia w .env.
 *
 * Zadnego z tych kluczy skrypt nie zapisuje sam - .env nalezy do uzytkownika
 * i wpisywanie sie do niego z automatu byloby nadgorliwoscia.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { ConfigError, loadEnv } from '../config/env.js';
import {
  AUTHORIZE_URL,
  REQUIRED_SCOPES,
  SpotifyApiError,
  TOKEN_URL,
  exchangeRefreshToken,
} from '../core/spotify-api.js';
import { configureLogger } from '../util/logger.js';

/** Ile czekamy na klikniecie zgody, zanim uznamy, ze nikt nie podchodzi. */
const CONSENT_TIMEOUT_MS = 10 * 60 * 1_000;

/** Strona, ktora widzi uzytkownik po powrocie ze Spotify. */
function resultPage(title: string, message: string): string {
  return `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>${title}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 34rem; margin: 4rem auto; padding: 0 1rem;
         line-height: 1.6; color: #1a1a1a; background: #fafafa; }
  h1 { font-size: 1.25rem; }
  code { background: #eee; padding: 0.1rem 0.35rem; border-radius: 3px; }
</style></head>
<body><h1>${title}</h1><p>${message}</p></body></html>`;
}

interface Consent {
  code: string;
}

/**
 * Czeka na powrot przegladarki ze strony zgody.
 *
 * Serwer sluzy do jednego zapytania i zaraz po nim gasnie. `state` jest
 * losowy i sprawdzany po powrocie - bez tego dowolna strona mogla by podeslac
 * wlasny kod pod nasz adres zwrotny.
 */
function awaitConsent(redirect: URL, state: string): Promise<Consent> {
  return new Promise<Consent>((resolve, reject) => {
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);

      // przegladarki dopytuja o ikone, to nie jest powrot ze Spotify
      if (url.pathname !== redirect.pathname) {
        response.writeHead(404).end();
        return;
      }

      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      const returnedState = url.searchParams.get('state');

      const finish = (title: string, message: string, err: Error | null): void => {
        response.writeHead(err ? 400 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(resultPage(title, message));
        server.close();
        if (err) reject(err);
        else resolve({ code: code as string });
      };

      if (error) {
        finish('Zgoda nie zostala udzielona', `Spotify odpowiedzialo: <code>${error}</code>`,
          new Error(`Spotify odrzucilo zgode: ${error}`));
        return;
      }
      if (returnedState !== state) {
        finish('Nie zgadza sie znacznik sesji', 'Zacznij od nowa poleceniem npm run spotify:auth.',
          new Error('Odpowiedz Spotify ma inny parametr "state" niz wyslane zadanie'));
        return;
      }
      if (!code) {
        finish('Brak kodu w odpowiedzi', 'Sprobuj jeszcze raz.',
          new Error('Spotify wrocilo bez parametru "code"'));
        return;
      }

      finish('Gotowe', 'Mozesz zamknac te karte i wrocic do terminala.', null);
    });

    server.on('error', (err) => reject(err));

    const timer = setTimeout(() => {
      server.close();
      reject(new Error(`Nikt nie potwierdzil zgody w ciagu ${CONSENT_TIMEOUT_MS / 60_000} min.`));
    }, CONSENT_TIMEOUT_MS);
    timer.unref();

    server.on('close', () => clearTimeout(timer));
    server.listen(Number(redirect.port || 80), redirect.hostname);
  });
}

/** Wymienia jednorazowy kod na komplet tokenow. */
async function exchangeCode(
  clientId: string,
  clientSecret: string,
  code: string,
  redirectUri: string,
): Promise<{ refreshToken: string }> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new SpotifyApiError(
      `Wymiana kodu na token nie powiodla sie (HTTP ${response.status}). ${body.slice(0, 300)}`.trim(),
      response.status,
    );
  }

  const payload = (await response.json()) as { refresh_token?: string };
  if (!payload.refresh_token) {
    throw new SpotifyApiError('Spotify nie zwrocilo tokenu odswiezajacego', 0);
  }

  return { refreshToken: payload.refresh_token };
}

async function main(): Promise<void> {
  configureLogger({ level: 'error', file: null });
  const env = loadEnv();

  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) {
    console.error(
      '\n[x] Brak SPOTIFY_CLIENT_ID albo SPOTIFY_CLIENT_SECRET w .env.\n\n' +
        '    1. Wejdz na https://developer.spotify.com/dashboard i zaloz aplikacje\n' +
        '       (dowolna nazwa, opis "kontrola wlasnego odtwarzania").\n' +
        `    2. W ustawieniach aplikacji dodaj Redirect URI:  ${env.SPOTIFY_REDIRECT_URI}\n` +
        '    3. Skopiuj Client ID i Client secret do .env.\n' +
        '    4. Uruchom ponownie:  npm run spotify:auth\n',
    );
    process.exit(2);
  }

  const redirect = new URL(env.SPOTIFY_REDIRECT_URI);
  const state = randomBytes(16).toString('hex');

  const authorizeUrl = new URL(AUTHORIZE_URL);
  authorizeUrl.search = new URLSearchParams({
    response_type: 'code',
    client_id: env.SPOTIFY_CLIENT_ID,
    scope: REQUIRED_SCOPES.join(' '),
    redirect_uri: env.SPOTIFY_REDIRECT_URI,
    state,
    // konto bywa juz raz zatwierdzone, a wtedy Spotify przepuszcza bez pytania;
    // przy wydawaniu kluczy chcemy zobaczyc, na co dokladnie zgadzamy sie teraz
    show_dialog: 'true',
  }).toString();

  console.log('\nKontrola przez Web API Spotify, wydanie kluczy');
  console.log('----------------------------------------------\n');
  console.log(`Uprawnienia (tylko odczyt): ${REQUIRED_SCOPES.join(', ')}\n`);
  console.log('1. Otworz ten adres w przegladarce zalogowanej na konto Spotify:\n');
  console.log(`   ${authorizeUrl.toString()}\n`);
  console.log('2. Kliknij "Agree". Spotify wroci na adres zwrotny, a skrypt dokonczy reszte.\n');

  if (redirect.hostname === '127.0.0.1') {
    console.log(
      '   Na serwerze bez przegladarki: przekieruj port tunelem SSH i otworz link u siebie:\n' +
        `   ssh -L ${redirect.port}:127.0.0.1:${redirect.port} uzytkownik@adres-serwera\n`,
    );
  }

  console.log(`Czekam na powrot ze Spotify (${redirect.origin}${redirect.pathname})...\n`);

  const consent = await awaitConsent(redirect, state);
  const { refreshToken } = await exchangeCode(
    env.SPOTIFY_CLIENT_ID,
    env.SPOTIFY_CLIENT_SECRET,
    consent.code,
    env.SPOTIFY_REDIRECT_URI,
  );

  // token sprawdzamy od razu: latwiej naprawic blad teraz niz odkryc go
  // o trzeciej w nocy jako "kontrola nie dziala"
  await exchangeRefreshToken(env.SPOTIFY_CLIENT_ID, env.SPOTIFY_CLIENT_SECRET, refreshToken);

  console.log('Token wydany i sprawdzony. Wpisz do .env:\n');
  console.log('  SPOTIFY_API_ENABLED=true');
  console.log(`  SPOTIFY_REFRESH_TOKEN=${refreshToken}\n`);
  console.log('Potem sprawdz calosc:  npm run check\n');
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) {
    console.error(`\n[x] Blad konfiguracji:\n${err.message}\n`);
    process.exit(2);
  }
  console.error(`\n[x] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
