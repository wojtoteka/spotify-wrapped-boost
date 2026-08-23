/**
 * Testy loggera.
 *
 * Log jest jedynym sladem po dobie pracy na VPS - i jedyna rzecza, ktora
 * uzytkownik przysyla, gdy cos poszlo nie tak. Stad dwie obietnice pilnowane
 * ponizej: linia zawsze wyglada tak samo (czas, poziom, zakres, tresc), a samo
 * logowanie nigdy nie jest w stanie przewrocic programu - ani nieserializowalny
 * dodatek, ani katalog bez praw zapisu nie moga przerwac grania.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { configureLogger, createLogger } from '../../src/util/logger.js';
import { tempDir } from '../helpers/stubs.js';

interface Wyjscie {
  out: string[];
  err: string[];
}

/**
 * Przechwytuje stdout i stderr na czas jednego zapisu.
 *
 * Podmiana trwa dokladnie tyle, ile wywolanie `fn`, bo tym samym stdout pisze
 * runner testow - strumien podmieniony na dluzej zabralby mu raport
 * z przebiegu. Emisja linii jest synchroniczna, wiec waskie okno wystarczy.
 */
function przechwycWyjscie(fn: () => void): Wyjscie {
  const wyjscie: Wyjscie = { out: [], err: [] };
  const pierwotnyOut = process.stdout.write;
  const pierwotnyErr = process.stderr.write;

  process.stdout.write = ((chunk: unknown) => {
    wyjscie.out.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown) => {
    wyjscie.err.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;

  try {
    fn();
  } finally {
    process.stdout.write = pierwotnyOut;
    process.stderr.write = pierwotnyErr;
  }

  return wyjscie;
}

/** Kody barw zaleza od tego, czy testy maja konsole; asercje nie moga od nich zalezec. */
function bezKolorow(tekst: string): string {
  return tekst.replace(/\x1b\[[0-9;]*m/g, '');
}

/** Jedyna linia, ktora poszla na wskazany strumien, bez barw i konca linii. */
function jedynaLinia(zapisy: string[]): string {
  assert.equal(zapisy.length, 1, 'spodziewana dokladnie jedna linia');
  assert.ok(zapisy[0]?.endsWith('\n'), 'linia konczy sie znakiem nowej linii');
  return bezKolorow(zapisy[0] ?? '').trimEnd();
}

/** Skrot: zaloguj jedna rzecz na poziomie info i oddaj gotowa linie. */
function zalogujInfo(message: string, extra?: unknown): string {
  const log = createLogger('test');
  return jedynaLinia(przechwycWyjscie(() => log.info(message, extra)).out);
}

/**
 * Logger trzyma ustawienia w module, wiec kazdy test musi po sobie posprzatac.
 * Bez tego poziom albo plik ustawiony w jednym tescie przeciekaja do reszty.
 */
function domyslneUstawienia(t: TestContext): void {
  configureLogger({ level: 'info', file: null });
  t.after(() => configureLogger({ level: 'info', file: null }));
}

/**
 * Zamraza zegar na czas synchronicznego wywolania.
 *
 * Tylko tak da sie sprawdzic uzupelnianie zerami: jednocyfrowy miesiac czy
 * godzina wypadaja w kalendarzu rzadko, a znacznik ma miec te sama dlugosc
 * kazdego dnia roku.
 */
function zZamrozonymZegarem<T>(kiedy: Date, fn: () => T): T {
  const Pierwotna = globalThis.Date;
  class Zamrozona extends Date {
    constructor() {
      super(kiedy.getTime());
    }
  }

  globalThis.Date = Zamrozona as unknown as DateConstructor;
  try {
    return fn();
  } finally {
    globalThis.Date = Pierwotna;
  }
}

describe('progi poziomow', () => {
  it('debug nie przechodzi przez domyslny prog info', (t) => {
    domyslneUstawienia(t);
    const log = createLogger('test');

    const wyjscie = przechwycWyjscie(() => log.debug('tego nie ma prawa byc widac'));

    assert.deepEqual(wyjscie.out, []);
    assert.deepEqual(wyjscie.err, []);
  });

  it('po ustawieniu poziomu debug przechodzi wszystko', (t) => {
    domyslneUstawienia(t);
    configureLogger({ level: 'debug' });
    const log = createLogger('test');

    const wyjscie = przechwycWyjscie(() => log.debug('szczegol'));

    assert.match(jedynaLinia(wyjscie.out), /DEBUG \[test\] szczegol$/);
  });

  it('poziom error wycisza nawet ostrzezenia', (t) => {
    domyslneUstawienia(t);
    configureLogger({ level: 'error' });
    const log = createLogger('test');

    const ostrzezenie = przechwycWyjscie(() => log.warn('pomijane'));
    const blad = przechwycWyjscie(() => log.error('to musi przejsc'));

    assert.deepEqual(ostrzezenie.err, []);
    assert.match(jedynaLinia(blad.err), /ERROR \[test\] to musi przejsc$/);
  });

  it('ostrzezenia i bledy ida na stderr, reszta na stdout', (t) => {
    domyslneUstawienia(t);
    configureLogger({ level: 'debug' });
    const log = createLogger('test');

    const debug = przechwycWyjscie(() => log.debug('a'));
    const info = przechwycWyjscie(() => log.info('b'));
    const warn = przechwycWyjscie(() => log.warn('c'));
    const error = przechwycWyjscie(() => log.error('d'));

    assert.equal(debug.out.length, 1);
    assert.deepEqual(debug.err, []);
    assert.equal(info.out.length, 1);
    assert.deepEqual(info.err, []);
    assert.equal(warn.err.length, 1);
    assert.deepEqual(warn.out, []);
    assert.equal(error.err.length, 1);
    assert.deepEqual(error.out, []);
  });
});

describe('ksztalt linii', () => {
  it('linia to czas, poziom, zakres i tresc', (t) => {
    domyslneUstawienia(t);

    assert.match(
      zalogujInfo('gramy'),
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} INFO {2}\[test\] gramy$/,
    );
  });

  it('znacznik czasu jest uzupelniany zerami', (t) => {
    domyslneUstawienia(t);

    const linia = zZamrozonymZegarem(new Date(2024, 0, 5, 7, 3, 9), () =>
      zalogujInfo('jednocyfrowa data'),
    );

    assert.equal(linia, '2024-01-05 07:03:09 INFO  [test] jednocyfrowa data');
  });

  it('poziom zajmuje zawsze te sama szerokosc', (t) => {
    domyslneUstawienia(t);
    configureLogger({ level: 'debug' });
    const log = createLogger('test');

    const kolumnyZakresu = new Set(
      (['debug', 'info', 'warn', 'error'] as const).map((level) => {
        const wyjscie = przechwycWyjscie(() => log[level]('x'));
        const naStderr = level === 'warn' || level === 'error';
        return jedynaLinia(naStderr ? wyjscie.err : wyjscie.out).indexOf('[test]');
      }),
    );

    assert.equal(kolumnyZakresu.size, 1, 'zakres zaczyna sie zawsze w tej samej kolumnie');
  });

  it('child dokleja swoj zakres do zakresu rodzica', (t) => {
    domyslneUstawienia(t);
    const log = createLogger('worker').child('sesja');

    const wyjscie = przechwycWyjscie(() => log.info('zaczynam'));

    assert.match(jedynaLinia(wyjscie.out), /\[worker:sesja\] zaczynam$/);
  });
});

describe('dodatkowa tresc', () => {
  it('brak dodatku niczego nie dokleja', (t) => {
    domyslneUstawienia(t);
    assert.ok(zalogujInfo('sama tresc').endsWith('[test] sama tresc'));
  });

  it('napis jest dopisywany bez zmian', (t) => {
    domyslneUstawienia(t);
    assert.ok(zalogujInfo('playlista', 'Rano w drodze').endsWith('playlista Rano w drodze'));
  });

  it('blad pokazuje caly stos', (t) => {
    domyslneUstawienia(t);

    const linia = zalogujInfo('awaria', new Error('kaboom'));

    assert.ok(linia.includes('Error: kaboom'), 'w linii jest komunikat bledu');
    assert.ok(linia.includes(' at '), 'w linii jest stos wywolan');
  });

  it('blad bez stosu spada do samej wiadomosci', (t) => {
    domyslneUstawienia(t);
    const blad = new Error('bez stosu');
    blad.stack = undefined;

    assert.ok(zalogujInfo('awaria', blad).endsWith('awaria bez stosu'));
  });

  it('obiekt idzie do logu jako JSON', (t) => {
    domyslneUstawienia(t);

    const linia = zalogujInfo('stan', { playlista: 'Rano', minuty: 42 });

    assert.ok(linia.endsWith('stan {"playlista":"Rano","minuty":42}'));
  });

  it('obiekt cykliczny nie wywraca logowania', (t) => {
    domyslneUstawienia(t);
    const cykl: Record<string, unknown> = { nazwa: 'petla' };
    cykl.ja = cykl;

    assert.ok(zalogujInfo('stan', cykl).endsWith('stan [nieserializowalne]'));
  });
});

describe('zapis do pliku', () => {
  it('linia trafia do pliku, a brakujacy katalog powstaje po drodze', (t) => {
    domyslneUstawienia(t);
    const plik = join(tempDir(t), 'logs', 'worker.log');
    configureLogger({ file: plik });
    const log = createLogger('test');

    przechwycWyjscie(() => log.info('do pliku'));

    assert.match(
      readFileSync(plik, 'utf8'),
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} INFO {2}\[test\] do pliku\n$/,
    );
  });

  it('plik dostaje wersje bez barw i zbiera kolejne linie', (t) => {
    domyslneUstawienia(t);
    const plik = join(tempDir(t), 'worker.log');
    configureLogger({ file: plik });
    const log = createLogger('test');

    przechwycWyjscie(() => {
      log.info('pierwsza');
      log.error('druga');
    });

    const tresc = readFileSync(plik, 'utf8');
    assert.equal(tresc.trimEnd().split('\n').length, 2, 'zapis dopisuje, a nie nadpisuje');
    assert.ok(!tresc.includes('\x1b'), 'w pliku nie ma kodow barw');
  });

  it('tlumiona linia nie trafia nawet do pliku', (t) => {
    domyslneUstawienia(t);
    const plik = join(tempDir(t), 'worker.log');
    configureLogger({ level: 'info', file: plik });
    const log = createLogger('test');

    przechwycWyjscie(() => log.debug('ponizej progu'));

    assert.equal(existsSync(plik), false);
  });

  it('file: null wylacza zapis', (t) => {
    domyslneUstawienia(t);
    const plik = join(tempDir(t), 'worker.log');
    const log = createLogger('test');

    configureLogger({ file: plik });
    przechwycWyjscie(() => log.info('pierwsza'));
    configureLogger({ file: null });
    przechwycWyjscie(() => log.info('druga'));

    assert.equal(readFileSync(plik, 'utf8').trimEnd().split('\n').length, 1);
  });

  it('katalog, ktorego nie da sie zalozyc, nie zabija procesu', (t) => {
    domyslneUstawienia(t);
    const dir = tempDir(t);
    // w miejscu katalogu logow lezy plik - mkdirSync nie ma jak tego obejsc
    writeFileSync(join(dir, 'zajete'), 'to nie jest katalog', 'utf8');
    const plik = join(dir, 'zajete', 'worker.log');

    configureLogger({ file: plik }); // nie moze rzucac

    const wyjscie = przechwycWyjscie(() => createLogger('test').info('mimo wszystko'));

    assert.match(jedynaLinia(wyjscie.out), /\[test\] mimo wszystko$/, 'konsola dziala dalej');
    assert.equal(existsSync(plik), false);
  });

  it('nieudany zapis do pliku jest wyciszany', (t) => {
    domyslneUstawienia(t);
    const katalogLogow = join(tempDir(t), 'logs');
    mkdirSync(katalogLogow, { recursive: true });
    configureLogger({ file: join(katalogLogow, 'worker.log') });

    // katalog znika juz po skonfigurowaniu - tak wyglada sprzatniety wolumen
    // albo prawa odebrane w trakcie pracy
    rmSync(katalogLogow, { recursive: true, force: true });

    const wyjscie = przechwycWyjscie(() => createLogger('test').info('log zyje dalej'));

    assert.match(jedynaLinia(wyjscie.out), /\[test\] log zyje dalej$/);
  });
});
