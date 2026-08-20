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
import { sleep } from './time.js';
import type { Logger } from './logger.js';

export class OtpTimeoutError extends Error {}

export interface OtpRequest {
  otpFile: string;
  timeoutMs: number;
  signal?: AbortSignal;
  log: Logger;
}

/** Zostawia w kodzie wylacznie cyfry i przycina do 10 znakow. */
function normalizeCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 10);
}

/** Nasluchuje na pojawienie sie kodu w pliku; po odczycie plik jest kasowany. */
async function watchOtpFile(
  otpFile: string,
  deadline: number,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  mkdirSync(dirname(otpFile), { recursive: true });

  while (Date.now() < deadline && !signal?.aborted) {
    if (existsSync(otpFile)) {
      try {
        const code = normalizeCode(readFileSync(otpFile, 'utf8'));
        // plik kasujemy zawsze — zeby stary kod nie zostal uzyty ponownie
        rmSync(otpFile, { force: true });
        if (code.length >= 4) return code;
      } catch {
        // plik mogl byc w trakcie zapisu — sprobujemy przy kolejnym obiegu
      }
    }
    await sleep(2_000, signal);
  }
  return null;
}

/** Pyta o kod w terminalu, o ile proces ma podlaczony TTY. */
function askOnTerminal(signal: AbortSignal | undefined): Promise<string | null> {
  if (!process.stdin.isTTY) return Promise.resolve(null);

  return new Promise<string | null>((resolve) => {
    let rl: Interface;
    try {
      rl = createInterface({ input: process.stdin, output: process.stdout });
    } catch {
      resolve(null);
      return;
    }

    const finish = (value: string | null): void => {
      signal?.removeEventListener('abort', onAbort);
      try {
        rl.close();
      } catch {
        // zamkniecie zamknietego interfejsu jest nieszkodliwe
      }
      resolve(value);
    };

    const onAbort = (): void => finish(null);
    signal?.addEventListener('abort', onAbort, { once: true });

    rl.question('  >> Kod z e-maila: ', (answer) => {
      const code = normalizeCode(answer);
      finish(code.length >= 4 ? code : null);
    });
  });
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
  log.warn(`Podaj go w ciagu ${minutes} min — jednym z dwoch sposobow:`);
  log.warn(`  1) wpisz kod tutaj w terminalu (dziala tylko z podlaczona konsola)`);
  log.warn(`  2) zapisz go do pliku:  echo 123456 > ${otpFile}`);

  const code = await Promise.race([
    askOnTerminal(signal),
    watchOtpFile(otpFile, deadline, signal),
  ]);

  if (!code) {
    throw new OtpTimeoutError(
      `Nie otrzymano kodu OTP w ciagu ${minutes} min. ` +
        `Uruchom ponownie i wpisz kod albo zapisz go do ${otpFile}`,
    );
  }

  log.info(`Odebrano kod (${code.length} cyfr).`);
  return code;
}
