/**
 * Testy prosby o zatrzymanie.
 *
 * Kartka z prosba jest imienna i to jest tu najwazniejsze: worker ma
 * reagowac na prosbe skierowana do siebie albo do kazdego, a prosbe pod
 * cudzym numerem zostawic nietknieta. Bez tego panel zatrzymywalby
 * przypadkowego workera, a zalegly plik ubijalby kolejnego tuz po starcie.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STOP_FILE, clearStopRequest, requestStop, stopFilePath, watchStopRequest } from '../../src/util/stop.js';
import { keepEventLoopAwake, tempDir } from '../helpers/stubs.js';
import { sleep } from '../../src/util/time.js';

keepEventLoopAwake();

/** Nadzor sprawdza kartke co dwie sekundy, wiec tyle trzeba mu dac. */
const CYKL_MS = 2_600;

describe('sciezka i tresc prosby', () => {
  it('stopFilePath sklada sciezke w katalogu danych', (t) => {
    const dir = tempDir(t);
    assert.equal(stopFilePath(dir), join(dir, STOP_FILE));
  });

  it('requestStop zapisuje adresata i autora', (t) => {
    const dir = tempDir(t);
    requestStop(dir, 4321, 'panel');

    const zapis = JSON.parse(readFileSync(stopFilePath(dir), 'utf8')) as Record<string, unknown>;
    assert.equal(zapis.pid, 4321);
    assert.equal(zapis.by, 'panel');
    assert.equal(typeof zapis.at, 'number');
  });

  it('clearStopRequest sprzata i nie przeszkadza mu brak pliku', (t) => {
    const dir = tempDir(t);
    requestStop(dir, 1, 'test');
    clearStopRequest(dir);
    assert.equal(existsSync(stopFilePath(dir)), false);

    clearStopRequest(dir); // powtorka nie moze rzucac
  });
});

describe('watchStopRequest', () => {
  it('kasuje kartke zalegla sprzed startu', (t) => {
    const dir = tempDir(t);
    requestStop(dir, process.pid, 'poprzednie zatrzymanie');

    const watch = watchStopRequest(dir, () => {});
    t.after(() => watch.stop());

    assert.equal(existsSync(stopFilePath(dir)), false, 'stara kartka znika przy zalozeniu nadzoru');
  });

  it('reaguje na prosbe adresowana do siebie i sprzata po sobie', async (t) => {
    const dir = tempDir(t);
    const powody: string[] = [];

    const watch = watchStopRequest(dir, (reason) => powody.push(reason));
    t.after(() => watch.stop());

    requestStop(dir, process.pid, 'panel');
    await sleep(CYKL_MS);

    assert.deepEqual(powody, ['Prosba o zatrzymanie (panel)']);
    assert.equal(existsSync(stopFilePath(dir)), false, 'kartka zostaje sprzatnieta');
  });

  it('nie rusza prosby adresowanej do kogos innego', async (t) => {
    const dir = tempDir(t);
    let wolano = 0;

    const watch = watchStopRequest(dir, () => {
      wolano += 1;
    });
    t.after(() => watch.stop());

    requestStop(dir, process.pid + 1, 'panel');
    await sleep(CYKL_MS);

    assert.equal(wolano, 0, 'cudza prosba nie zatrzymuje tego workera');
    assert.equal(existsSync(stopFilePath(dir)), true, 'cudza kartka zostaje nietknieta');
  });

  it('prosba bez numeru dotyczy kazdego workera', async (t) => {
    const dir = tempDir(t);
    let wolano = 0;

    const watch = watchStopRequest(dir, () => {
      wolano += 1;
    });
    t.after(() => watch.stop());

    // tak wyglada kartka od `npm run stop`, gdy blokada nie mowi, kto gra
    writeFileSync(stopFilePath(dir), JSON.stringify({ at: Date.now() }), 'utf8');
    await sleep(CYKL_MS);

    assert.equal(wolano, 1);
  });

  it('po zatrzymaniu nadzoru nowa prosba juz nie dziala', async (t) => {
    const dir = tempDir(t);
    let wolano = 0;

    const watch = watchStopRequest(dir, () => {
      wolano += 1;
    });
    watch.stop();

    requestStop(dir, process.pid, 'panel');
    await sleep(CYKL_MS);

    assert.equal(wolano, 0);
  });
});
