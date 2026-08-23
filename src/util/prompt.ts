/**
 * Pobieranie jednorazowego kodu (OTP) przyslanego przez Spotify na e-mail.
 *
 * Na VPS pod PM2/systemd stdin zwykle nie jest interaktywny, wiec kod da sie
 * dostarczyc dwoma kanalami rownoczesnie:
 *   1) wpisany w terminalu (gdy proces ma TTY),
 *   2) zapisany do pliku:  echo 123456 > data/otp.txt
 * Wygrywa ten kanal, ktory odpowie pierwszy.
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import type { Logger } from './logger.js';

export class OtpTimeoutError extends Error {}

export interface OtpRequest {
  otpFile: string;
  timeoutMs: number;
  signal?: AbortSignal;
  log: Logger;
}

/** Zostawia w kodzie wylacznie cyfry i przycina do 10 znakow. */
export function normalizeCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 10);
}

/**
 * Pauza miedzy zerknieciami na plik z kodem.
 *
 * Celowo nie korzysta z `sleep()` z util/time: tamten odpina timer (`unref`),
 * wiec bez podlaczonego terminala nic nie trzymaloby petli zdarzen i proces
 * konczylby sie w trakcie czekania na kod - czyli dokladnie w scenariuszu
 * "VPS pod PM2, kod wrzucany do pliku".
 */
function waitBeforeNextLook(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms);

    function finish(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }

    signal?.addEventListener('abort', finish, { once: true });
  });
}

/** Nasluchuje na pojawienie sie kodu w pliku; po odczycie plik jest kasowany. */
export async function watchOtpFile(
  otpFile: string,
  deadline: number,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  mkdirSync(dirname(otpFile), { recursive: true });

  while (Date.now() < deadline && !signal?.aborted) {
    if (existsSync(otpFile)) {
      try {
        const code = normalizeCode(readFileSync(otpFile, 'utf8'));
        // plik kasujemy zawsze, zeby stary kod nie zostal uzyty ponownie
        rmSync(otpFile, { force: true });
        if (code.length >= 4) return code;
      } catch {
        // plik mogl byc w trakcie zapisu, sprobujemy przy kolejnym obiegu
      }
    }
    await waitBeforeNextLook(2_000, signal);
  }
  return null;
}

/** Pytanie o kod w terminalu, dopiete do cyklu zycia jednego logowania. */
interface TerminalReader {
  /** Spelnia sie WYLACZNIE poprawnym kodem, nigdy pusta odpowiedzia. */
  code: Promise<string>;
  close(): void;
}

/**
 * Otwiera pytanie o kod w terminalu. Zwraca null, gdy proces nie ma TTY.
 *
 * Obietnica celowo nie ma sciezki "poddaje sie": pusty Enter, literowka albo
 * zamkniete stdin nie moga zakonczyc logowania, bo w wyscigu z czekaniem na plik
 * z kodem wygralyby natychmiast i program zglaszalby przekroczenie 15 minut
 * w pierwszej sekundzie. Przy zlym wpisie po prostu pytamy jeszcze raz,
 * a o koncu czekania decyduje wylacznie uplyw czasu.
 */
function openTerminalReader(log: Logger): TerminalReader | null {
  if (!process.stdin.isTTY) return null;

  let rl: Interface;
  try {
    rl = createInterface({ input: process.stdin, output: process.stdout });
  } catch {
    return null;
  }

  let finished = false;

  const code = new Promise<string>((resolve) => {
    const ask = (): void => {
      if (finished) return;

      rl.question('  >> Kod z e-maila: ', (answer) => {
        if (finished) return;

        const normalized = normalizeCode(answer);
        if (normalized.length >= 4) {
          finished = true;
          resolve(normalized);
          return;
        }

        log.warn('To nie wyglada na kod (potrzebne co najmniej 4 cyfry), sprobuj jeszcze raz.');
        ask();
      });
    };

    // zamkniete stdin (Ctrl+D, brak konsoli) oddaje pole plikowi z kodem
    rl.on('close', () => {
      finished = true;
    });

    ask();
  });

  return {
    code,
    close(): void {
      finished = true;
      try {
        rl.close();
      } catch {
        // zamkniecie zamknietego interfejsu jest nieszkodliwe
      }
    },
  };
}

/**
 * Czeka na kod OTP z dowolnego z dwoch kanalow.
 * Rzuca OtpTimeoutError po przekroczeniu `timeoutMs`.
 */
export async function requestOtp(request: OtpRequest): Promise<string> {
  const { otpFile, timeoutMs, signal, log } = request;
  const deadline = Date.now() + timeoutMs;
  const minutes = Math.round(timeoutMs / 60_000);

  log.warn('Spotify wyslal jednorazowy kod na Twoj adres e-mail.');
  log.warn(`Podaj go w ciagu ${minutes} min, jednym z dwoch sposobow:`);
  log.warn(`  1) wpisz kod tutaj w terminalu (dziala tylko z podlaczona konsola)`);
  log.warn(`  2) zapisz go do pliku:  echo 123456 > ${otpFile}`);

  const terminal = openTerminalReader(log);
  if (!terminal) {
    log.warn('Terminal nie jest interaktywny, czekam wylacznie na plik z kodem.');
  }

  let code: string | null;
  try {
    // wygrywa ten kanal, ktory poda poprawny kod; czekanie na plik samo
    // pilnuje terminu i po jego uplywie zwraca null
    code = await Promise.race([
      ...(terminal ? [terminal.code] : []),
      watchOtpFile(otpFile, deadline, signal),
    ]);
  } finally {
    terminal?.close();
  }

  if (!code) {
    if (signal?.aborted) throw new OtpTimeoutError('Oczekiwanie na kod OTP przerwane');

    throw new OtpTimeoutError(
      `Nie otrzymano kodu OTP w ciagu ${minutes} min. ` +
        `Uruchom ponownie i wpisz kod albo zapisz go do ${otpFile}`,
    );
  }

  log.info(`Odebrano kod (${code.length} cyfr).`);
  return code;
}
