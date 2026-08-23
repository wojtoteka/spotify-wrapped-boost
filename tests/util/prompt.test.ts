/**
 * Testy pobierania kodu jednorazowego (OTP).
 *
 * Tu program stoi i czeka - nie gra, nie loguje sie, nic nie robi - wiec
 * kazda pomylka kosztuje kwadrans doby pracy. Testy pilnuja trzech rzeczy:
 * kod z pliku ma zostac odebrany i natychmiast skasowany (zeby nie wrocil
 * przy nastepnym logowaniu), samo czekanie ma sie konczyc razem z terminem,
 * a przerwanie sygnalem ma dzialac od razu, a nie po uplywie 15 minut.
 *
 * Sciezka terminalowa jest wylaczona (`process.stdin.isTTY = false`): w CI
 * i tak nie ma konsoli, a na maszynie z konsola readline probowalby czytac
 * stdin runnera testow. Zostaje wiec dokladnie ten scenariusz, ktory dziala
 * na VPS - kod wrzucany do pliku.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { OtpTimeoutError, normalizeCode, requestOtp, watchOtpFile } from '../../src/util/prompt.js';
import { keepEventLoopAwake, stubLogger, tempDir } from '../helpers/stubs.js';

keepEventLoopAwake();

/** Nasluch zaglada do pliku co dwie sekundy, wiec tyle trzeba mu dac. */
const CYKL_MS = 2_400;

/** Termin tak odlegly, ze na pewno nie on konczy test. */
const ODLEGLY_TERMIN_MS = 60_000;

/**
 * Wylacza sciezke terminalowa na czas testu.
 * Bez tego readline zabralby stdin runnerowi i test wisialby na pytaniu.
 */
function bezTerminala(t: TestContext): void {
  const poprzednio = process.stdin.isTTY;
  process.stdin.isTTY = false;
  t.after(() => {
    process.stdin.isTTY = poprzednio;
  });
}

/** Sciezka pliku z kodem w swiezym katalogu tymczasowym. */
function plikKodu(t: TestContext): string {
  return join(tempDir(t), 'otp.txt');
}

describe('normalizeCode', () => {
  it('zostawia same cyfry', () => {
    assert.equal(normalizeCode('123456'), '123456');
    assert.equal(normalizeCode('  123 456\n'), '123456');
    assert.equal(normalizeCode('kod: 12-34'), '1234');
  });

  it('tekst bez cyfr zostaje niczym', () => {
    assert.equal(normalizeCode('brak kodu'), '');
    assert.equal(normalizeCode(''), '');
  });

  it('przycina wynik do dziesieciu cyfr', () => {
    // wklejony z e-maila smiec nie moze urosnac w nieskonczonosc
    assert.equal(normalizeCode('12345678901234567890'), '1234567890');
    assert.equal(normalizeCode('1234567890').length, 10);
  });
});

describe('watchOtpFile', () => {
  it('oddaje kod lezacy juz w pliku i kasuje plik', async (t) => {
    const otpFile = plikKodu(t);
    writeFileSync(otpFile, '123456\n', 'utf8');

    const kod = await watchOtpFile(otpFile, Date.now() + ODLEGLY_TERMIN_MS, undefined);

    assert.equal(kod, '123456');
    assert.equal(existsSync(otpFile), false, 'stary kod nie moze zostac uzyty ponownie');
  });

  it('doczekuje sie kodu dopisanego pozniej', async (t) => {
    const otpFile = plikKodu(t);

    const czekanie = watchOtpFile(otpFile, Date.now() + ODLEGLY_TERMIN_MS, undefined);
    // pierwsze zerkniecie wypada przed tym zapisem, kod lapie sie na drugie
    writeFileSync(otpFile, '654321', 'utf8');

    assert.equal(await czekanie, '654321');
  });

  it('za krotki wpis kasuje, ale czekania nie konczy', async (t) => {
    const otpFile = plikKodu(t);
    writeFileSync(otpFile, '12', 'utf8');

    const czekanie = watchOtpFile(otpFile, Date.now() + ODLEGLY_TERMIN_MS, undefined);
    assert.equal(existsSync(otpFile), false, 'literowka znika juz przy pierwszym zerknieciu');

    writeFileSync(otpFile, '135791', 'utf8');
    assert.equal(await czekanie, '135791');
  });

  it('zaklada brakujacy katalog na plik z kodem', async (t) => {
    // na swiezym VPS katalogu data/ moze jeszcze nie byc
    const otpFile = join(tempDir(t), 'data', 'otp.txt');

    const kod = await watchOtpFile(otpFile, Date.now() + 10, undefined);

    assert.equal(kod, null);
    assert.equal(existsSync(join(otpFile, '..')), true, 'katalog powstal mimo braku kodu');
  });

  it('po uplywie terminu oddaje null', async (t) => {
    const otpFile = plikKodu(t);

    assert.equal(await watchOtpFile(otpFile, Date.now() + 10, undefined), null);
  });

  it('sygnal przerywa czekanie przed terminem', async (t) => {
    const otpFile = plikKodu(t);
    const controller = new AbortController();
    const start = Date.now();

    const czekanie = watchOtpFile(otpFile, start + ODLEGLY_TERMIN_MS, controller.signal);
    controller.abort();

    assert.equal(await czekanie, null);
    assert.ok(
      Date.now() - start < CYKL_MS,
      'przerwanie dziala od razu, nie czeka na kolejne zerkniecie',
    );
  });

  it('sygnal przerwany wczesniej nie zaglada nawet raz', async (t) => {
    const otpFile = plikKodu(t);
    writeFileSync(otpFile, '123456', 'utf8');

    const kod = await watchOtpFile(otpFile, Date.now() + ODLEGLY_TERMIN_MS, AbortSignal.abort());

    assert.equal(kod, null);
    assert.equal(existsSync(otpFile), true, 'nieprzeczytany kod zostaje nietkniety');
  });
});

describe('requestOtp', () => {
  it('oddaje kod podany przez plik', async (t) => {
    bezTerminala(t);
    const otpFile = plikKodu(t);
    const log = stubLogger();
    writeFileSync(otpFile, ' 123 456 \n', 'utf8');

    const kod = await requestOtp({ otpFile, timeoutMs: ODLEGLY_TERMIN_MS, log });

    assert.equal(kod, '123456');
    assert.equal(existsSync(otpFile), false);
    assert.ok(log.has('Odebrano kod (6 cyfr).'));
  });

  it('tlumaczy oba sposoby podania kodu i przyznaje sie do braku konsoli', async (t) => {
    bezTerminala(t);
    const otpFile = plikKodu(t);
    const log = stubLogger();
    writeFileSync(otpFile, '123456', 'utf8');

    await requestOtp({ otpFile, timeoutMs: 15 * 60_000, log });

    assert.ok(log.has('Podaj go w ciagu 15 min'));
    assert.ok(log.has(`echo 123456 > ${otpFile}`), 'w logu jest gotowe polecenie do wklejenia');
    assert.ok(log.has('Terminal nie jest interaktywny'));
  });

  it('po uplywie czasu zglasza OtpTimeoutError ze sciezka pliku', async (t) => {
    bezTerminala(t);
    const otpFile = plikKodu(t);

    await assert.rejects(
      requestOtp({ otpFile, timeoutMs: 10, log: stubLogger() }),
      (err: unknown) => {
        assert.ok(err instanceof OtpTimeoutError);
        assert.match(err.message, /Nie otrzymano kodu OTP/);
        assert.ok(err.message.includes(otpFile), 'komunikat mowi, gdzie wrzucic kod');
        return true;
      },
    );
  });

  it('przerwanie sygnalem konczy czekanie wlasnym komunikatem', async (t) => {
    bezTerminala(t);
    const otpFile = plikKodu(t);
    const controller = new AbortController();
    const start = Date.now();

    const czekanie = requestOtp({
      otpFile,
      timeoutMs: ODLEGLY_TERMIN_MS,
      signal: controller.signal,
      log: stubLogger(),
    });
    controller.abort();

    await assert.rejects(czekanie, (err: unknown) => {
      assert.ok(err instanceof OtpTimeoutError);
      assert.equal(err.message, 'Oczekiwanie na kod OTP przerwane');
      return true;
    });
    assert.ok(Date.now() - start < CYKL_MS, 'przerwanie nie czeka na uplyw terminu');
  });
});
