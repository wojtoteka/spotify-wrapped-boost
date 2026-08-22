/**
 * Testy trwalego stanu.
 *
 * Stan jest jedynym hamulcem, ktory przezywa restart procesu. Gdyby dal sie
 * wyzerowac uszkodzonym plikiem albo przegapil zmiane doby, limit dobowy
 * przestalby cokolwiek znaczyc - a to on odroznia ten program od bota
 * grajacego 24 godziny bez przerwy.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { StateStore } from '../../src/core/state.js';
import { localDayKey } from '../../src/util/time.js';
import { stubLogger, tempDir } from '../helpers/stubs.js';

/** Stan wczytany z podanego katalogu, zawsze z milczacym loggerem. */
function load(dir: string): StateStore {
  return StateStore.load(dir, stubLogger());
}

/** Katalog danych z gotowym plikiem stanu o zadanej tresci. */
function dirWithState(t: TestContext, contents: string): string {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'state.json'), contents, 'utf8');
  return dir;
}

describe('StateStore, pierwsze uruchomienie', () => {
  it('startuje od zera, gdy nie ma czego wczytac', (t) => {
    const state = load(tempDir(t)).current;

    assert.equal(state.day, localDayKey());
    assert.equal(state.listenedMinutesToday, 0);
    assert.equal(state.sessionsToday, 0);
    assert.equal(state.sessionsTotal, 0);
    assert.deepEqual(state.recentPlaylistIds, []);
    assert.equal(state.quietStartMinute, null);
    assert.equal(state.activeEndMinute, null);
  });

  it('tworzy katalog danych, jesli go nie bylo', (t) => {
    const dir = join(tempDir(t), 'glebiej', 'data');
    load(dir);
    assert.equal(existsSync(dir), true);
  });
});

describe('StateStore, liczniki', () => {
  it('rejestruje sesje i odklada playliste do historii', (t) => {
    const store = load(tempDir(t));
    store.registerSession('playlist-a');
    store.registerSession('playlist-b');

    assert.equal(store.current.sessionsToday, 2);
    assert.equal(store.current.sessionsTotal, 2);
    assert.deepEqual(store.current.recentPlaylistIds, ['playlist-b', 'playlist-a']);
  });

  it('historia playlist nie rosnie w nieskonczonosc', (t) => {
    const store = load(tempDir(t));
    for (let i = 0; i < 30; i++) store.registerSession(`playlist-${i}`);

    assert.equal(store.current.recentPlaylistIds.length, 20);
    assert.equal(store.current.recentPlaylistIds[0], 'playlist-29');
  });

  it('dolicza tylko dodatnie minuty', (t) => {
    const store = load(tempDir(t));
    store.addListenedMinutes(30);
    store.addListenedMinutes(0);
    store.addListenedMinutes(-10);
    assert.equal(store.current.listenedMinutesToday, 30);
  });

  it('remainingMinutes nie schodzi ponizej zera', (t) => {
    const store = load(tempDir(t));
    store.addListenedMinutes(100);
    assert.equal(store.remainingMinutes(600), 500);

    store.addListenedMinutes(1_000);
    assert.equal(store.remainingMinutes(600), 0);
  });
});

describe('StateStore.rollbackSession', () => {
  it('cofa sesje, ktora nic nie zagrala', (t) => {
    const store = load(tempDir(t));
    store.registerSession('playlist-a');
    store.registerSession('playlist-b');
    store.rollbackSession('playlist-b');

    assert.equal(store.current.sessionsToday, 1);
    assert.equal(store.current.sessionsTotal, 1);
    assert.deepEqual(store.current.recentPlaylistIds, ['playlist-a']);
  });

  it('nie rusza historii, gdy na jej czele stoi juz inna playlista', (t) => {
    const store = load(tempDir(t));
    store.registerSession('playlist-a');
    store.registerSession('playlist-b');
    store.rollbackSession('playlist-a');

    assert.deepEqual(store.current.recentPlaylistIds, ['playlist-b', 'playlist-a']);
  });

  it('liczniki nie schodza ponizej zera', (t) => {
    const store = load(tempDir(t));
    store.rollbackSession('playlist-a');
    assert.equal(store.current.sessionsToday, 0);
    assert.equal(store.current.sessionsTotal, 0);
  });
});

describe('StateStore.rollDay', () => {
  it('w obrebie tej samej doby nic nie robi', (t) => {
    const store = load(tempDir(t));
    store.addListenedMinutes(42);

    assert.equal(store.rollDay(), false);
    assert.equal(store.current.listenedMinutesToday, 42);
  });

  it('nowa doba zeruje liczniki dobowe i granice okien', (t) => {
    const dir = dirWithState(
      t,
      JSON.stringify({
        day: '2000-01-01',
        listenedMinutesToday: 300,
        sessionsToday: 5,
        sessionsTotal: 900,
        recentPlaylistIds: ['playlist-a'],
        quietStartMinute: 90,
        quietEndMinute: 500,
        activeStartMinute: 0,
        activeEndMinute: 480,
        updatedAt: '2000-01-01T00:00:00.000Z',
      }),
    );

    const store = load(dir);
    assert.equal(store.rollDay(), true);

    assert.equal(store.current.day, localDayKey());
    assert.equal(store.current.listenedMinutesToday, 0);
    assert.equal(store.current.sessionsToday, 0);
    assert.equal(store.current.quietStartMinute, null);
    assert.equal(store.current.activeEndMinute, null);

    // licznik calkowity i historia playlist przezywaja zmiane doby
    assert.equal(store.current.sessionsTotal, 900);
    assert.deepEqual(store.current.recentPlaylistIds, ['playlist-a']);
  });
});

describe('StateStore, zapis na dysk', () => {
  it('odtwarza stan po restarcie procesu', (t) => {
    const dir = tempDir(t);

    const pierwszy = load(dir);
    pierwszy.registerSession('playlist-a');
    pierwszy.addListenedMinutes(75);
    pierwszy.setQuietWindow(120, 480);
    pierwszy.setActiveWindow(60, 900);

    const drugi = load(dir).current;
    assert.equal(drugi.listenedMinutesToday, 75);
    assert.equal(drugi.sessionsToday, 1);
    assert.deepEqual(drugi.recentPlaylistIds, ['playlist-a']);
    assert.equal(drugi.quietStartMinute, 120);
    assert.equal(drugi.quietEndMinute, 480);
    assert.equal(drugi.activeStartMinute, 60);
    assert.equal(drugi.activeEndMinute, 900);
  });

  it('nie zostawia po sobie pliku tymczasowego', (t) => {
    const dir = tempDir(t);
    load(dir).addListenedMinutes(1);

    assert.deepEqual(readdirSync(dir), ['state.json']);
  });

  it('zapisuje czytelny JSON ze znacznikiem czasu', (t) => {
    const dir = tempDir(t);
    load(dir).addListenedMinutes(5);

    const zapisany: unknown = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
    const stan = zapisany as { listenedMinutesToday: number; updatedAt: string };
    assert.equal(stan.listenedMinutesToday, 5);
    assert.ok(!Number.isNaN(Date.parse(stan.updatedAt)), 'updatedAt musi byc data ISO');
  });
});

describe('StateStore, odpornosc na uszkodzony plik', () => {
  it('obciety JSON nie blokuje startu', (t) => {
    const store = load(dirWithState(t, '{"day": "2026-01-0'));
    assert.equal(store.current.day, localDayKey());
    assert.equal(store.current.listenedMinutesToday, 0);
  });

  it('pusty plik nie blokuje startu', (t) => {
    assert.equal(load(dirWithState(t, '')).current.sessionsTotal, 0);
  });

  it('JSON o zlym ksztalcie schodzi do wartosci domyslnych', (t) => {
    assert.equal(load(dirWithState(t, 'null')).current.sessionsTotal, 0);
    assert.equal(load(dirWithState(t, '"tekst"')).current.sessionsTotal, 0);
    assert.equal(load(dirWithState(t, '[]')).current.sessionsTotal, 0);
  });

  it('pola o zlym typie sa prostowane, reszta zostaje', (t) => {
    const store = load(
      dirWithState(
        t,
        JSON.stringify({
          day: 42,
          listenedMinutesToday: 'duzo',
          sessionsToday: -5,
          sessionsTotal: Number.POSITIVE_INFINITY,
          recentPlaylistIds: ['ok', 7, null, { id: 'x' }],
          quietStartMinute: 'noc',
          quietEndMinute: 500,
          updatedAt: 12345,
        }),
      ),
    ).current;

    assert.equal(store.day, localDayKey(), 'zla data schodzi do dzisiaj');
    assert.equal(store.listenedMinutesToday, 0);
    assert.equal(store.sessionsToday, 0, 'wartosc ujemna jest odrzucana');
    assert.equal(store.sessionsTotal, 0, 'nieskonczonosc jest odrzucana');
    assert.deepEqual(store.recentPlaylistIds, ['ok'], 'nie-teksty wypadaja z historii');
    assert.equal(store.quietStartMinute, null);
    assert.equal(store.quietEndMinute, 500, 'poprawne pole zostaje nietkniete');
    assert.ok(!Number.isNaN(Date.parse(store.updatedAt)));
  });

  it('nadmiarowo dluga historia jest przycinana przy wczytaniu', (t) => {
    const dlugaHistoria = Array.from({ length: 50 }, (_, i) => `playlist-${i}`);
    const store = load(dirWithState(t, JSON.stringify({ recentPlaylistIds: dlugaHistoria })));

    assert.equal(store.current.recentPlaylistIds.length, 20);
    assert.equal(store.current.recentPlaylistIds[0], 'playlist-0');
  });
});
