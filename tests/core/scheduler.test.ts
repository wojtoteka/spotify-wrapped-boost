/**
 * Testy harmonogramu doby.
 *
 * Dwa najbardziej kosztowne bledy, jakie moga tu powstac, to okno pracy
 * o zerowej dlugosci (program nie zagra nigdy) i granice losowane od nowa
 * przy kazdym restarcie (program budzi sie w srodku ciszy nocnej). Oba maja
 * tu swoj test.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeEndsAt,
  activeStartsAt,
  clampSessionToBudget,
  describeWindow,
  isActiveNow,
  isQuietNow,
  minutesLeftInWindow,
  minutesToMs,
  planBreak,
  quietEndsAt,
  resolveActiveWindow,
  resolveQuietWindow,
} from '../../src/core/scheduler.js';
import { StateStore } from '../../src/core/state.js';
import { MINUTE } from '../../src/util/time.js';
import { atLocalTime, fakeEnv, stubLogger, tempDir } from '../helpers/stubs.js';
import type { TestContext } from 'node:test';

/**
 * Staly dzien odniesienia dla testow o "teraz".
 * Data z palca, a nie `new Date()`, zeby test nie zalezal od tego, czy akurat
 * wypada zmiana czasu albo koniec miesiaca.
 */
const DZIEN = new Date(2026, 0, 5);

/** Godzina wybranego dnia odniesienia. */
function o(hours: number, minutes = 0): Date {
  return atLocalTime(hours, minutes, DZIEN);
}

/** Swiezy stan na dysku tymczasowym, tak jak widzi go worker po starcie. */
function freshState(t: TestContext): StateStore {
  return StateStore.load(tempDir(t), stubLogger());
}

describe('resolveQuietWindow', () => {
  it('bez jittera oddaje granice wprost z konfiguracji', (t) => {
    const env = fakeEnv({ quietStartMinute: 90, quietEndMinute: 500 });
    const okno = resolveQuietWindow(env, freshState(t));
    assert.deepEqual(okno, { startMinute: 90, endMinute: 500 });
  });

  it('zapisuje wylosowane granice, wiec restart ich nie przesuwa', (t) => {
    const state = freshState(t);
    const pierwsze = resolveQuietWindow(
      fakeEnv({ quietStartMinute: 90, quietEndMinute: 500, QUIET_HOURS_JITTER_MINUTES: 40 }),
      state,
    );

    // druga proba z zupelnie innej konfiguracji: stan ma pierwszenstwo
    const drugie = resolveQuietWindow(
      fakeEnv({ quietStartMinute: 700, quietEndMinute: 900 }),
      state,
    );

    assert.deepEqual(drugie, pierwsze);
    assert.equal(state.current.quietStartMinute, pierwsze.startMinute);
    assert.equal(state.current.quietEndMinute, pierwsze.endMinute);
  });

  it('jitter nie wypycha granic poza dobe', (t) => {
    for (let i = 0; i < 200; i++) {
      const okno = resolveQuietWindow(
        fakeEnv({ quietStartMinute: 10, quietEndMinute: 1_430, QUIET_HOURS_JITTER_MINUTES: 60 }),
        freshState(t),
      );

      for (const minute of [okno.startMinute, okno.endMinute]) {
        assert.ok(minute >= 0 && minute < 1_440, `minuta poza doba: ${minute}`);
        assert.equal(Number.isInteger(minute), true);
      }
    }
  });
});

describe('resolveActiveWindow', () => {
  it('bez jittera oddaje granice wprost z konfiguracji', (t) => {
    const okno = resolveActiveWindow(
      fakeEnv({ activeStartMinute: 0, activeEndMinute: 480 }),
      freshState(t),
    );
    assert.deepEqual(okno, { startMinute: 0, endMinute: 480 });
  });

  it('nigdy nie zwraca okna zerowej dlugosci', (t) => {
    const okno = resolveActiveWindow(
      fakeEnv({ activeStartMinute: 600, activeEndMinute: 600 }),
      freshState(t),
    );
    assert.notEqual(okno.startMinute, okno.endMinute);
  });

  it('trzyma raz wylosowane granice w stanie', (t) => {
    const state = freshState(t);
    const pierwsze = resolveActiveWindow(
      fakeEnv({ activeStartMinute: 120, activeEndMinute: 600, ACTIVE_HOURS_JITTER_MINUTES: 30 }),
      state,
    );
    const drugie = resolveActiveWindow(
      fakeEnv({ activeStartMinute: 0, activeEndMinute: 60 }),
      state,
    );
    assert.deepEqual(drugie, pierwsze);
  });
});

describe('okna, pytania o "teraz"', () => {
  const dzienne = { startMinute: 8 * 60, endMinute: 22 * 60 };
  const nocne = { startMinute: 23 * 60, endMinute: 7 * 60 };

  it('isActiveNow i isQuietNow czytaja to samo okno', () => {
    assert.equal(isActiveNow(dzienne, o(12)), true);
    assert.equal(isActiveNow(dzienne, o(23)), false);
    assert.equal(isQuietNow(nocne, o(2)), true);
    assert.equal(isQuietNow(nocne, o(12)), false);
  });

  it('granice okna sa domkniete od dolu, otwarte od gory', () => {
    assert.equal(isActiveNow(dzienne, o(8, 0)), true);
    assert.equal(isActiveNow(dzienne, o(7, 59)), false);
    assert.equal(isActiveNow(dzienne, o(22, 0)), false);
    assert.equal(isActiveNow(dzienne, o(21, 59)), true);
  });

  it('activeStartsAt i activeEndsAt wskazuja najblizsze wystapienie', () => {
    const teraz = o(12);
    assert.equal(new Date(activeStartsAt(dzienne, teraz)).getHours(), 8);
    assert.equal(new Date(activeStartsAt(dzienne, teraz)).getDate(), teraz.getDate() + 1);
    assert.equal(new Date(activeEndsAt(dzienne, teraz)).getHours(), 22);
    assert.equal(new Date(activeEndsAt(dzienne, teraz)).getDate(), teraz.getDate());
  });

  it('quietEndsAt pokazuje poranek po nocy', () => {
    const koniec = new Date(quietEndsAt(nocne, o(2)));
    assert.equal(koniec.getHours(), 7);
  });
});

describe('minutesLeftInWindow', () => {
  const dzienne = { startMinute: 8 * 60, endMinute: 22 * 60 };

  it('liczy pelne minuty do zamkniecia okna', () => {
    assert.equal(minutesLeftInWindow(dzienne, o(21, 30)), 30);
    assert.equal(minutesLeftInWindow(dzienne, o(8, 0)), 14 * 60);
  });

  it('poza oknem zwraca zero, a nie czas do jego konca', () => {
    assert.equal(minutesLeftInWindow(dzienne, o(23, 0)), 0);
    assert.equal(minutesLeftInWindow(dzienne, o(7, 0)), 0);
  });

  it('dziala dla okna przechodzacego przez polnoc', () => {
    const nocne = { startMinute: 22 * 60, endMinute: 2 * 60 };
    assert.equal(minutesLeftInWindow(nocne, o(23, 0)), 3 * 60);
    assert.equal(minutesLeftInWindow(nocne, o(1, 30)), 30);
  });
});

describe('planBreak', () => {
  const env = fakeEnv({
    BREAK_MIN_MINUTES: 7,
    BREAK_MAX_MINUTES: 40,
    LONG_BREAK_EVERY_SESSIONS: 4,
    LONG_BREAK_MIN_MINUTES: 70,
    LONG_BREAK_MAX_MINUTES: 180,
  });

  it('co czwarta sesja konczy sie dluga przerwa', () => {
    for (const sesje of [4, 8, 12]) {
      const plan = planBreak(env, sesje);
      assert.equal(plan.isLong, true, `po ${sesje} sesjach powinna byc dluga przerwa`);
      assert.ok(plan.minutes >= 70 && plan.minutes <= 180, `${plan.minutes} min`);
    }
  });

  it('pozostale przerwy sa krotkie', () => {
    for (const sesje of [1, 2, 3, 5, 7]) {
      const plan = planBreak(env, sesje);
      assert.equal(plan.isLong, false, `po ${sesje} sesjach przerwa ma byc krotka`);
      assert.ok(plan.minutes >= 7 && plan.minutes <= 40, `${plan.minutes} min`);
    }
  });

  it('zerowy licznik sesji nie jest wielokrotnoscia', () => {
    assert.equal(planBreak(env, 0).isLong, false);
  });

  it('LONG_BREAK_EVERY_SESSIONS=0 wylacza dlugie przerwy', () => {
    const bezDlugich = fakeEnv({ LONG_BREAK_EVERY_SESSIONS: 0 });
    for (const sesje of [0, 1, 4, 10]) {
      assert.equal(planBreak(bezDlugich, sesje).isLong, false);
    }
  });

  it('nigdy nie planuje przerwy krotszej niz minuta', () => {
    const zerowe = fakeEnv({ BREAK_MIN_MINUTES: 0, BREAK_MAX_MINUTES: 0 });
    assert.equal(planBreak(zerowe, 1).minutes, 1);
  });
});

describe('clampSessionToBudget', () => {
  it('nie rusza sesji miesczacej sie w budzecie', () => {
    assert.equal(clampSessionToBudget(60, 600), 60);
  });

  it('przycina sesje do resztki budzetu', () => {
    assert.equal(clampSessionToBudget(60, 30), 30);
    assert.equal(clampSessionToBudget(60, 30.9), 30);
  });

  it('ponizej pieciu minut nie ma sensu zaczynac', () => {
    assert.equal(clampSessionToBudget(60, 4.9), 0);
    assert.equal(clampSessionToBudget(60, 0), 0);
    assert.equal(clampSessionToBudget(60, 5), 5);
  });
});

describe('drobiazgi', () => {
  it('minutesToMs przelicza na milisekundy', () => {
    assert.equal(minutesToMs(3), 3 * MINUTE);
    assert.equal(minutesToMs(0), 0);
  });

  it('describeWindow pokazuje okno w formacie zegarowym', () => {
    assert.equal(describeWindow({ startMinute: 90, endMinute: 500 }), '01:30-08:20');
    assert.equal(describeWindow({ startMinute: 0, endMinute: 1_439 }), '00:00-23:59');
  });
});
