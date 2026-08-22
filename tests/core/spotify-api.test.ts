/**
 * Testy rozpoznawania web playera.
 *
 * Od tej jednej funkcji zalezy, czy program uzna odtwarzanie za swoje, czy
 * za cudze. Pomylka w strone "to nasze" konczy sie brakiem ostrzezenia,
 * pomylka w druga strone - programem ustepujacym miejsca wlasnej karcie
 * przegladarki, czyli cisza do konca doby.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  NullSpotifyApi,
  SpotifyApiError,
  looksLikeWebPlayer,
} from '../../src/core/spotify-api.js';

describe('looksLikeWebPlayer', () => {
  it('rozpoznaje nazwy nadawane karcie przegladarki', () => {
    for (const nazwa of [
      'Web Player (Chrome)',
      'Web Player (Microsoft Edge)',
      'WebPlayer',
      'web player',
      'Spotify w przegladarce',
      'This Browser',
    ]) {
      assert.equal(looksLikeWebPlayer(nazwa), true, nazwa);
    }
  });

  it('nie bierze cudzego sprzetu za wlasna karte', () => {
    for (const nazwa of ['JBL Flip 6', 'Galaxy S23', 'Samsung TV', 'DESKTOP-8H2K1', '']) {
      assert.equal(looksLikeWebPlayer(nazwa), false, nazwa);
    }
  });
});

describe('NullSpotifyApi', () => {
  it('udaje wylaczone Web API, nie wychodzac do sieci', async () => {
    const api = new NullSpotifyApi();

    assert.equal(api.enabled, false);
    assert.equal(await api.playback(), null, 'brak odtwarzania to nie blad');
    assert.deepEqual(await api.recentlyPlayed(), [], 'pusta historia to nie blad');
  });

  it('pytanie o konto mowi wprost, ze kontrola jest wylaczona', async () => {
    await assert.rejects(new NullSpotifyApi().profile(), SpotifyApiError);
  });
});
