/**
 * Testy operacji na czasie.
 *
 * Najwazniejsze sa tu okna przechodzace przez polnoc - godziny ciszy czesto
 * takie sa (np. 23:00-07:00), a pomylka o jeden w warunku brzegowym oznacza
 * program grajacy przez cala noc albo milczacy przez caly dzien.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY,
  HOUR,
  MINUTE,
  SECOND,
  TimeoutError,
  formatDuration,
  formatMinuteOfDay,
  isWithinWindow,
  localDayKey,
  minuteOfDay,
  nextMidnight,
  nextOccurrenceOf,
  parseHHMM,
  sleep,
  sleepUntil,
  withTimeout,
} from '../../src/util/time.js';
import { keepEventLoopAwake } from '../helpers/stubs.js';

keepEventLoopAwake();

describe('stale czasowe', () => {
  it('skladaja sie w siebie', () => {
    assert.equal(SECOND, 1_000);
    assert.equal(MINUTE, 60 * SECOND);
    assert.equal(HOUR, 60 * MINUTE);
    assert.equal(DAY, 24 * HOUR);
  });
});

describe('parseHHMM', () => {
  it('czyta poprawne godziny', () => {
    assert.equal(parseHHMM('00:00'), 0);
    assert.equal(parseHHMM('01:30'), 90);
    assert.equal(parseHHMM('23:59'), 1439);
  });

  it('wybacza biale znaki i jednocyfrowa godzine', () => {
    assert.equal(parseHHMM('  7:05 '), 425);
  });

  it('odrzuca smieci i wartosci poza doba', () => {
    for (const bad of ['', 'abc', '1230', '12:5', '24:00', '12:60', '-1:00']) {
      assert.throws(() => parseHHMM(bad), /Nieprawidlowy format godziny|poza zakresem/, bad);
    }
  });
});

describe('formatMinuteOfDay', () => {
  it('formatuje z zerami wiodacymi', () => {
    assert.equal(formatMinuteOfDay(0), '00:00');
    assert.equal(formatMinuteOfDay(90), '01:30');
    assert.equal(formatMinuteOfDay(1439), '23:59');
  });

  it('zawija wartosci spoza doby', () => {
    assert.equal(formatMinuteOfDay(1440), '00:00');
    assert.equal(formatMinuteOfDay(1500), '01:00');
    assert.equal(formatMinuteOfDay(-60), '23:00');
  });
});

describe('formatDuration', () => {
  it('dobiera jednostki do dlugosci', () => {
    assert.equal(formatDuration(0), '0s');
    assert.equal(formatDuration(45 * SECOND), '45s');
    assert.equal(formatDuration(3 * MINUTE + 20 * SECOND), '3m 20s');
    assert.equal(formatDuration(2 * HOUR + 14 * MINUTE), '2h 14m');
  });

  it('nie pokazuje czasu ujemnego', () => {
    assert.equal(formatDuration(-5_000), '0s');
  });
});

describe('isWithinWindow', () => {
  it('traktuje poczatek jako nalezacy do okna, a koniec juz nie', () => {
    assert.equal(isWithinWindow(600, 600, 700), true);
    assert.equal(isWithinWindow(699, 600, 700), true);
    assert.equal(isWithinWindow(700, 600, 700), false);
    assert.equal(isWithinWindow(599, 600, 700), false);
  });

  it('obsluguje okno przechodzace przez polnoc', () => {
    const start = 23 * 60; // 23:00
    const end = 7 * 60; // 07:00
    assert.equal(isWithinWindow(23 * 60 + 30, start, end), true, '23:30 jest w ciszy');
    assert.equal(isWithinWindow(0, start, end), true, 'polnoc jest w ciszy');
    assert.equal(isWithinWindow(6 * 60 + 59, start, end), true, '06:59 jest w ciszy');
    assert.equal(isWithinWindow(7 * 60, start, end), false, '07:00 juz nie');
    assert.equal(isWithinWindow(12 * 60, start, end), false, 'poludnie nie');
  });

  it('okno zerowej dlugosci nie obejmuje niczego', () => {
    assert.equal(isWithinWindow(600, 600, 600), false);
    assert.equal(isWithinWindow(0, 600, 600), false);
  });
});

describe('minuteOfDay i localDayKey', () => {
  it('liczy minuty od polnocy czasu lokalnego', () => {
    assert.equal(minuteOfDay(new Date(2026, 0, 5, 13, 37)), 13 * 60 + 37);
    assert.equal(minuteOfDay(new Date(2026, 0, 5, 0, 0)), 0);
  });

  it('sklada klucz doby z zerami wiodacymi', () => {
    assert.equal(localDayKey(new Date(2026, 0, 5)), '2026-01-05');
    assert.equal(localDayKey(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
  });
});

describe('nextOccurrenceOf', () => {
  it('wskazuje dzisiejsza godzine, gdy jeszcze nie minela', () => {
    const from = new Date(2026, 0, 5, 12, 0, 0, 0);
    const at = new Date(nextOccurrenceOf(13 * 60, from));
    assert.equal(at.getDate(), 5);
    assert.equal(at.getHours(), 13);
    assert.equal(at.getMinutes(), 0);
  });

  it('przeskakuje na jutro, gdy godzina juz minela', () => {
    const from = new Date(2026, 0, 5, 12, 0, 0, 0);
    const at = new Date(nextOccurrenceOf(11 * 60, from));
    assert.equal(at.getDate(), 6);
    assert.equal(at.getHours(), 11);
  });

  it('godzina rowna teraz oznacza dopiero jutro', () => {
    const from = new Date(2026, 0, 5, 12, 0, 0, 0);
    assert.equal(new Date(nextOccurrenceOf(12 * 60, from)).getDate(), 6);
  });
});

describe('nextMidnight', () => {
  it('wskazuje najblizsza polnoc', () => {
    const from = new Date(2026, 0, 5, 23, 30);
    const at = new Date(nextMidnight(from));
    assert.equal(at.getDate(), 6);
    assert.equal(at.getHours(), 0);
    assert.equal(at.getMinutes(), 0);
    assert.ok(at.getTime() > from.getTime());
  });
});

describe('sleep', () => {
  it('wraca natychmiast dla zera i wartosci ujemnych', async () => {
    const started = Date.now();
    await sleep(0);
    await sleep(-100);
    assert.ok(Date.now() - started < 50);
  });

  it('daje sie przerwac sygnalem i nie rzuca', async () => {
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 20).unref?.();
    await sleep(10_000, controller.signal);
    assert.ok(Date.now() - started < 1_000, 'czekanie zostalo przerwane');
  });

  it('nie zaczyna czekac, gdy sygnal jest juz przerwany', async () => {
    const controller = new AbortController();
    controller.abort();
    const started = Date.now();
    await sleep(10_000, controller.signal);
    assert.ok(Date.now() - started < 50);
  });
});

describe('sleepUntil', () => {
  it('wraca od razu dla terminu w przeszlosci', async () => {
    const started = Date.now();
    await sleepUntil(Date.now() - 1_000);
    assert.ok(Date.now() - started < 50);
  });

  it('konczy sie po przerwaniu, mimo odleglego terminu', async () => {
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 20).unref?.();
    await sleepUntil(Date.now() + HOUR, controller.signal, 30);
    assert.ok(Date.now() - started < 1_000);
  });

  it('tnie czekanie na kawalki, wiec budzi sie po drodze', async () => {
    const started = Date.now();
    await sleepUntil(Date.now() + 60, undefined, 10);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 50, `czekalo ${elapsed} ms`);
  });
});

describe('withTimeout', () => {
  it('przepuszcza wynik obietnicy, ktora zdazyla', async () => {
    assert.equal(await withTimeout(Promise.resolve(42), 1_000, 'test'), 42);
  });

  it('przepuszcza blad obietnicy bez zmian', async () => {
    const boom = new Error('boom');
    await assert.rejects(
      withTimeout(Promise.reject(boom), 1_000, 'test'),
      (err: unknown) => err === boom,
    );
  });

  it('rzuca TimeoutError z etykieta, gdy obietnica sie nie wyrabia', async () => {
    const never = new Promise<void>(() => {});
    await assert.rejects(withTimeout(never, 20, 'zamykanie przegladarki'), (err: unknown) => {
      assert.ok(err instanceof TimeoutError);
      assert.match(err.message, /zamykanie przegladarki/);
      return true;
    });
  });

  it('nie wywraca procesu, gdy przegrana obietnica odrzuci sie pozniej', async () => {
    let rejectLate: (err: Error) => void = () => {};
    const late = new Promise<void>((_, reject) => {
      rejectLate = reject;
    });

    await assert.rejects(withTimeout(late, 10, 'spozniona'), TimeoutError);
    rejectLate(new Error('juz po wszystkim'));
    // gdyby przegrana obietnica nie miala wlasnego catch, ta pauza wystarczylaby
    // Node-owi na zgloszenie unhandledRejection i wywrocenie testu
    await sleep(30);
  });
});
