/**
 * Testy nadzoru nad procesem, ktory uruchomil workera.
 *
 * Cala wartosc tego mechanizmu siedzi w jednej decyzji: zamknac granie czy
 * grac dalej. Pomylka w kazda strone jest kosztowna - worker, ktory przezyl
 * panel, gra bez okna i bez sposobu na zatrzymanie, a worker zamkniety na
 * podstawie nieczytelnej kartki przerywa dobe pracy bez powodu. Dlatego
 * kazdy wariant tego, co nadzor moze zastac na dysku, ma tu swoj przypadek.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { OWNER_ACK_FILE, OWNER_FILE, OWNER_PID_ENV, watchOwner } from '../../src/util/owner.js';
import { keepEventLoopAwake, tempDir } from '../helpers/stubs.js';
import { sleep } from '../../src/util/time.js';

keepEventLoopAwake();

/** Nadzor oglada wlasciciela co trzy sekundy, wiec tyle trzeba mu dac. */
const CYKL_MS = 3_600;

/**
 * Numer procesu, ktorego na pewno nie ma.
 * Ten sam co w tescie blokady - tuz pod granica pid_max Linuksa.
 */
const MARTWY_PID = 4_194_303;

/** Wartosc zmiennej sprzed testow; kazdy test wraca dokladnie do niej. */
const PIERWOTNY_WLASCICIEL = process.env[OWNER_PID_ENV];

/** Podstawia numer panelu, ktory worker zobaczy przy zakladaniu nadzoru. */
function ustawWlasciciela(t: TestContext, pid: number | string | undefined): void {
  if (pid === undefined) delete process.env[OWNER_PID_ENV];
  else process.env[OWNER_PID_ENV] = String(pid);

  t.after(() => {
    if (PIERWOTNY_WLASCICIEL === undefined) delete process.env[OWNER_PID_ENV];
    else process.env[OWNER_PID_ENV] = PIERWOTNY_WLASCICIEL;
  });
}

/** Kartka panelu: "tego workera prowadze". */
function zapiszKartke(dir: string, tresc: string): void {
  writeFileSync(join(dir, OWNER_FILE), tresc, 'utf8');
}

describe('worker bez wlasciciela', () => {
  it('bez SWB_OWNER_PID nadzor nie powstaje', (t) => {
    const dir = tempDir(t);
    ustawWlasciciela(t, undefined);

    const watch = watchOwner(dir, () => assert.fail('nie ma czego pilnowac'));
    t.after(() => watch.stop());

    assert.equal(watch.ownerPid, null);
    assert.equal(
      existsSync(join(dir, OWNER_ACK_FILE)),
      false,
      'bez nadzoru nie ma czego potwierdzac',
    );
    watch.stop(); // pusty nadzor tez musi dac sie zatrzymac
  });

  it('nieczytelny numer panelu znaczy tyle samo co jego brak', (t) => {
    const dir = tempDir(t);

    for (const wartosc of ['', 'panel', '0', '-3']) {
      ustawWlasciciela(t, wartosc);
      const watch = watchOwner(dir, () => assert.fail(`"${wartosc}" nie jest numerem procesu`));
      t.after(() => watch.stop());

      assert.equal(watch.ownerPid, null, `wartosc "${wartosc}"`);
    }
  });
});

describe('meldunek dla panelu', () => {
  it('zalozony nadzor zostawia potwierdzenie z oboma numerami', (t) => {
    const dir = tempDir(t);
    ustawWlasciciela(t, process.pid);

    const watch = watchOwner(dir, () => {});
    t.after(() => watch.stop());

    assert.equal(watch.ownerPid, process.pid);
    const ack = JSON.parse(readFileSync(join(dir, OWNER_ACK_FILE), 'utf8')) as Record<
      string,
      unknown
    >;
    assert.equal(ack.workerPid, process.pid);
    assert.equal(ack.ownerPid, process.pid);
    assert.equal(typeof ack.at, 'number');
  });

  it('nieudany zapis potwierdzenia nie psuje nadzoru', (t) => {
    // katalog danych, ktorego nie ma - panel zobaczy milczenie, ale worker
    // ma dalej pilnowac wlasciciela, zamiast wywracac sie na zapisie
    const dir = join(tempDir(t), 'nie-ma-takiego-katalogu');
    ustawWlasciciela(t, process.pid);

    const watch = watchOwner(dir, () => {});
    t.after(() => watch.stop());

    assert.equal(watch.ownerPid, process.pid);
  });
});

describe('watchOwner', () => {
  it('zywy panel zostawia workera w spokoju', async (t) => {
    // wszystkie warianty ogladane rownoczesnie, zeby test czekal jeden cykl,
    // a nie piec pod rzad
    const przypadki = [
      { nazwa: 'brak kartki', kartka: null },
      { nazwa: 'kartka na tego workera', kartka: JSON.stringify({ workerPid: process.pid }) },
      { nazwa: 'kartka bez numeru workera', kartka: '{}' },
      { nazwa: 'kartka z zerowym numerem', kartka: JSON.stringify({ workerPid: 0 }) },
      { nazwa: 'nieczytelna kartka', kartka: 'to nie jest zaden json' },
    ];

    ustawWlasciciela(t, process.pid);
    const wolania = przypadki.map((przypadek) => {
      const dir = tempDir(t);
      if (przypadek.kartka !== null) zapiszKartke(dir, przypadek.kartka);

      const powody: string[] = [];
      const watch = watchOwner(dir, (reason) => powody.push(reason));
      t.after(() => watch.stop());
      return powody;
    });

    await sleep(CYKL_MS);

    przypadki.forEach((przypadek, i) => {
      assert.deepEqual(wolania[i], [], przypadek.nazwa);
    });
  });

  it('zamkniety panel konczy prace workera, i to dokladnie raz', async (t) => {
    const dir = tempDir(t);
    ustawWlasciciela(t, MARTWY_PID);
    const powody: string[] = [];

    const watch = watchOwner(dir, (reason) => powody.push(reason));
    t.after(() => watch.stop());

    await sleep(CYKL_MS);
    assert.deepEqual(powody, [`Panel (PID ${MARTWY_PID}) zostal zamkniety`]);

    // nadzor gasi sam siebie po pierwszym wolaniu; drugie zamykanie sesji
    // wpadloby w srodek pierwszego
    await sleep(CYKL_MS);
    assert.equal(powody.length, 1, 'onGone wolane raz, mimo dwoch obiegow');
  });

  it('panel prowadzacy juz innego workera zwalnia tego', async (t) => {
    const dir = tempDir(t);
    // wlasciciel zyje (to my), ale kartka mowi o kims innym - tak wyglada
    // numer procesu oddany przez system po zamknietym panelu
    ustawWlasciciela(t, process.pid);
    zapiszKartke(dir, JSON.stringify({ workerPid: process.pid + 1 }));

    const powody: string[] = [];
    const watch = watchOwner(dir, (reason) => powody.push(reason));
    t.after(() => watch.stop());

    await sleep(CYKL_MS);

    assert.deepEqual(powody, [`Panel prowadzi teraz innego workera (PID ${process.pid + 1})`]);
  });

  it('po zatrzymaniu nadzoru znikniecie panelu juz nie rusza workera', async (t) => {
    const dir = tempDir(t);
    ustawWlasciciela(t, MARTWY_PID);
    let wolano = 0;

    const watch = watchOwner(dir, () => {
      wolano += 1;
    });
    watch.stop();

    await sleep(CYKL_MS);

    assert.equal(wolano, 0);
  });
});
