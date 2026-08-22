/**
 * Testy sygnalizowania postepu.
 *
 * Zasada, ktorej pilnuja te testy: krotkie operacje musza zostac cicho.
 * Meldunek "gotowe" ma prawo pojawic sie tylko wtedy, gdy wczesniej padla
 * chociaz jedna linia o trwaniu - inaczej log zarasta wpisami o czynnosciach
 * zalatwionych w dwie sekundy i przestaje cokolwiek znaczyc.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ProgressTicker, withProgress } from '../../src/util/progress.js';
import { sleep } from '../../src/util/time.js';
import { keepEventLoopAwake, stubLogger } from '../helpers/stubs.js';

keepEventLoopAwake();

describe('ProgressTicker', () => {
  it('milczy przed uplywem odstepu', () => {
    const ticker = new ProgressTicker(1_000);
    const teraz = Date.now();

    assert.equal(ticker.due(teraz), false);
    assert.equal(ticker.due(teraz + 999), false);
  });

  it('zglasza gotowosc po odstepie i zaczyna liczyc od nowa', () => {
    const ticker = new ProgressTicker(1_000);
    const teraz = Date.now();

    assert.equal(ticker.due(teraz + 1_000), true);
    assert.equal(ticker.due(teraz + 1_500), false, 'zaraz po meldunku znowu cisza');
    assert.equal(ticker.due(teraz + 2_000), true);
  });

  it('reset przesuwa termin nastepnego meldunku', () => {
    const ticker = new ProgressTicker(1_000);
    const teraz = Date.now();

    ticker.reset(teraz + 900);
    assert.equal(ticker.due(teraz + 1_100), false, 'reset odsunal termin');
    assert.equal(ticker.due(teraz + 1_900), true);
  });
});

describe('withProgress', () => {
  it('oddaje wynik zadania', async () => {
    const log = stubLogger();
    assert.equal(await withProgress(log, 'test', async () => 'wynik'), 'wynik');
  });

  it('krotkie zadanie nie zostawia sladu w logu', async () => {
    const log = stubLogger();
    await withProgress(log, 'szybka robota', async () => 'ok', { tickMs: 10_000 });

    assert.deepEqual(log.lines, []);
  });

  it('announceStart zapowiada operacje osobna linia', async () => {
    const log = stubLogger();
    await withProgress(log, 'start przegladarki', async () => 'ok', {
      tickMs: 10_000,
      announceStart: true,
    });

    assert.equal(log.lines.length, 1);
    assert.ok(log.has('start przegladarki...'));
  });

  it('dlugie zadanie melduje, ze trwa, i mowi kiedy skonczylo', async () => {
    const log = stubLogger();
    await withProgress(log, 'dlugie czekanie', async () => sleep(120), {
      tickMs: 30,
      warnAfterMs: 10_000,
    });

    assert.ok(log.has('dlugie czekanie: nadal trwa'), 'brak meldunku o trwaniu');
    assert.ok(log.has('dlugie czekanie: gotowe po'), 'brak meldunku o zakonczeniu');
    assert.equal(log.lines.some((line) => line.startsWith('warn')), false, 'nie ma czym straszyc');
  });

  it('po przekroczeniu progu podnosi ton na ostrzezenie', async () => {
    const log = stubLogger();
    await withProgress(log, 'zbyt dlugie czekanie', async () => sleep(120), {
      tickMs: 30,
      warnAfterMs: 20,
    });

    assert.ok(
      log.lines.some((line) => line.startsWith('warn') && line.includes('dluzej niz zwykle')),
      'brak ostrzezenia o nietypowo dlugim czekaniu',
    );
  });

  it('blad zadania leci dalej, ale zostaje odnotowany', async () => {
    const log = stubLogger();
    const boom = new Error('padlo');

    await assert.rejects(
      withProgress(
        log,
        'ryzykowna robota',
        async () => {
          await sleep(80);
          throw boom;
        },
        { tickMs: 20 },
      ),
      (err: unknown) => err === boom,
    );

    assert.ok(log.has('ryzykowna robota: przerwane bledem po'));
  });

  it('blad krotkiego zadania nie zasmieca logu', async () => {
    const log = stubLogger();

    await assert.rejects(
      withProgress(log, 'krotka wpadka', async () => {
        throw new Error('padlo');
      }),
      /padlo/,
    );

    assert.deepEqual(log.lines, []);
  });
});
