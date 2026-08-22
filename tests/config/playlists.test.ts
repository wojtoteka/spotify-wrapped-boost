/**
 * Testy wczytywania music.json.
 *
 * To jedyny plik, ktory uzytkownik edytuje recznie (albo przez panel), wiec
 * kazdy blad musi konczyc sie zrozumialym komunikatem, a nie wyjatkiem
 * z glebi zoda. Druga polowa testow pilnuje normalizacji wag: uzytkownik
 * podaje procenty "na oko", a program musi zrobic z nich rozklad.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { ConfigError } from '../../src/config/env.js';
import {
  activePlaylists,
  canonicalPlaylistUrl,
  extractPlaylistId,
  loadPlaylists,
} from '../../src/config/playlists.js';
import { tempDir } from '../helpers/stubs.js';

const ID_A = '37i9dQZEVXbN6itCcaL3Tt';
const ID_B = '4cOdK2wGLETKBW3PvgPWqT';

/** Zapisuje music.json o podanej tresci i zwraca sciezke do niego. */
function musicFile(t: TestContext, contents: unknown): string {
  const path = join(tempDir(t), 'music.json');
  writeFileSync(path, typeof contents === 'string' ? contents : JSON.stringify(contents), 'utf8');
  return path;
}

describe('extractPlaylistId', () => {
  it('czyta identyfikator z adresu open.spotify.com', () => {
    assert.equal(extractPlaylistId(`https://open.spotify.com/playlist/${ID_A}`), ID_A);
  });

  it('ignoruje parametry sledzace', () => {
    assert.equal(extractPlaylistId(`https://open.spotify.com/playlist/${ID_A}?si=abc123`), ID_A);
  });

  it('radzi sobie z wersja jezykowa w sciezce', () => {
    assert.equal(extractPlaylistId(`https://open.spotify.com/intl-pl/playlist/${ID_A}`), ID_A);
  });

  it('przyjmuje URI aplikacji', () => {
    assert.equal(extractPlaylistId(`spotify:playlist:${ID_A}`), ID_A);
  });

  it('przyjmuje samo id, takze w bialych znakach', () => {
    assert.equal(extractPlaylistId(ID_A), ID_A);
    assert.equal(extractPlaylistId(`  ${ID_A}  `), ID_A);
  });

  it('odmawia rozpoznania smieci', () => {
    for (const bad of [
      '',
      'zupelnie nie adres',
      'https://open.spotify.com/album/37i9dQZEVXbN6itCcaL3Tt',
      'https://open.spotify.com/playlist/za-krotkie',
      'spotify:track:37i9dQZEVXbN6itCcaL3Tt',
    ]) {
      assert.equal(extractPlaylistId(bad), null, bad);
    }
  });
});

describe('canonicalPlaylistUrl', () => {
  it('sklada adres bez parametrow', () => {
    assert.equal(canonicalPlaylistUrl(ID_A), `https://open.spotify.com/playlist/${ID_A}`);
  });
});

describe('loadPlaylists, poprawny plik', () => {
  it('normalizuje wagi do jedynki i liczy realny udzial', (t) => {
    const path = musicFile(t, {
      playlists: [
        { name: 'Rano', url: `https://open.spotify.com/playlist/${ID_A}?si=xyz`, chance: 30 },
        { name: 'Wieczor', url: `spotify:playlist:${ID_B}`, chance: 10 },
      ],
    });

    const playlists = loadPlaylists(path);

    assert.equal(playlists.length, 2);
    assert.equal(playlists[0]?.id, ID_A);
    assert.equal(playlists[0]?.url, canonicalPlaylistUrl(ID_A), 'adres zostaje oczyszczony');
    assert.equal(playlists[0]?.weight, 0.75);
    assert.equal(playlists[0]?.effectiveChance, 75);
    assert.equal(playlists[1]?.effectiveChance, 25);

    const suma = playlists.reduce((total, playlist) => total + playlist.weight, 0);
    assert.ok(Math.abs(suma - 1) < 1e-9, `wagi sumuja sie do ${suma}`);
  });

  it('procenty nie musza sumowac sie do stu', (t) => {
    const path = musicFile(t, {
      playlists: [
        { name: 'A', url: ID_A, chance: 1 },
        { name: 'B', url: ID_B, chance: 1 },
      ],
    });

    for (const playlist of loadPlaylists(path)) {
      assert.equal(playlist.effectiveChance, 50);
    }
  });

  it('wylaczona playlista zostaje na liscie, ale z zerowa waga', (t) => {
    const path = musicFile(t, {
      playlists: [
        { name: 'Gra', url: ID_A, chance: 50 },
        { name: 'Nie gra', url: ID_B, chance: 50, enabled: false },
      ],
    });

    const playlists = loadPlaylists(path);
    assert.equal(playlists.length, 2);
    assert.equal(playlists[1]?.weight, 0);
    assert.equal(playlists[0]?.effectiveChance, 100, 'wylaczona nie rozwadnia rozkladu');

    const aktywne = activePlaylists(playlists);
    assert.equal(aktywne.length, 1);
    assert.equal(aktywne[0]?.name, 'Gra');
  });

  it('chance rowne zero dziala jak wylaczenie', (t) => {
    const path = musicFile(t, {
      playlists: [
        { name: 'Gra', url: ID_A, chance: 100 },
        { name: 'Zerowa', url: ID_B, chance: 0 },
      ],
    });

    assert.equal(activePlaylists(loadPlaylists(path)).length, 1);
  });

  it('przepuszcza wlasne dlugosci sesji', (t) => {
    const path = musicFile(t, {
      _opis: 'pole opisowe jest ignorowane',
      playlists: [{ name: 'A', url: ID_A, chance: 100, minMinutes: 20, maxMinutes: 45 }],
    });

    const playlist = loadPlaylists(path)[0];
    assert.equal(playlist?.minMinutes, 20);
    assert.equal(playlist?.maxMinutes, 45);
  });
});

describe('loadPlaylists, bledy w pliku', () => {
  /** Kazdy blad ma byc ConfigError z komunikatem pasujacym do wzorca. */
  function assertConfigError(fn: () => unknown, pattern: RegExp): void {
    assert.throws(fn, (err: unknown) => {
      assert.ok(err instanceof ConfigError, `oczekiwano ConfigError, byl ${String(err)}`);
      assert.match(err.message, pattern);
      return true;
    });
  }

  it('brak pliku', (t) => {
    const path = join(tempDir(t), 'nie-ma-mnie.json');
    assertConfigError(() => loadPlaylists(path), /Nie znaleziono pliku z playlistami/);
  });

  it('niepoprawny JSON', (t) => {
    assertConfigError(() => loadPlaylists(musicFile(t, '{ playlists: ')), /nie jest poprawnym JSON/);
  });

  it('brak klucza playlists', (t) => {
    assertConfigError(() => loadPlaylists(musicFile(t, { cos: 'innego' })), /Bledy w/);
  });

  it('pusta lista playlist', (t) => {
    assertConfigError(() => loadPlaylists(musicFile(t, { playlists: [] })), /nie moze byc pusta/);
  });

  it('pusta nazwa', (t) => {
    assertConfigError(
      () => loadPlaylists(musicFile(t, { playlists: [{ name: '  ', url: ID_A, chance: 10 }] })),
      /nazwa nie moze byc pusta/,
    );
  });

  it('chance poza zakresem', (t) => {
    assertConfigError(
      () => loadPlaylists(musicFile(t, { playlists: [{ name: 'A', url: ID_A, chance: 120 }] })),
      /nie moze przekraczac 100/,
    );
    assertConfigError(
      () => loadPlaylists(musicFile(t, { playlists: [{ name: 'A', url: ID_A, chance: -1 }] })),
      /nie moze byc ujemne/,
    );
  });

  it('odwrocone minMinutes i maxMinutes', (t) => {
    assertConfigError(
      () =>
        loadPlaylists(
          musicFile(t, {
            playlists: [{ name: 'A', url: ID_A, chance: 10, minMinutes: 90, maxMinutes: 20 }],
          }),
        ),
      /minMinutes \(90\) > maxMinutes \(20\)/,
    );
  });

  it('nierozpoznawalny adres wskazuje winna playliste', (t) => {
    assertConfigError(
      () =>
        loadPlaylists(
          musicFile(t, { playlists: [{ name: 'Krzywa', url: 'https://youtu.be/xyz', chance: 10 }] }),
        ),
      /Playlista "Krzywa" ma nierozpoznawalny URL/,
    );
  });

  it('dwa wpisy o tym samym identyfikatorze', (t) => {
    assertConfigError(
      () =>
        loadPlaylists(
          musicFile(t, {
            playlists: [
              { name: 'Raz', url: `https://open.spotify.com/playlist/${ID_A}`, chance: 10 },
              { name: 'Dwa', url: `spotify:playlist:${ID_A}`, chance: 10 },
            ],
          }),
        ),
      /"Dwa" wskazuje na ten sam identyfikator co "Raz"/,
    );
  });

  it('zadna playlista nie jest aktywna', (t) => {
    assertConfigError(
      () =>
        loadPlaylists(
          musicFile(t, {
            playlists: [
              { name: 'A', url: ID_A, chance: 0 },
              { name: 'B', url: ID_B, chance: 50, enabled: false },
            ],
          }),
        ),
      /Zadna playlista nie jest aktywna/,
    );
  });
});
