/**
 * Losowanie playlisty z uwzglednieniem wag i blokady powtorzen.
 *
 * Zabezpieczenie przed powtorkami dziala na "oknie": przy NO_REPEAT_WINDOW=1
 * ta sama playlista nie zagra dwa razy pod rzad, przy 2 — nie wroci wczesniej
 * niz po dwoch innych. Okno jest automatycznie przycinane, gdyby bylo szersze
 * niz liczba dostepnych playlist (inaczej nie byloby czego losowac).
 */
import type { Playlist } from '../types.js';
import { pickWeighted } from '../util/random.js';

export class PickerError extends Error {}

export class PlaylistPicker {
  private readonly pool: Playlist[];

  constructor(
    playlists: readonly Playlist[],
    private readonly noRepeatWindow: number,
  ) {
    this.pool = playlists.filter((playlist) => playlist.weight > 0);
    if (this.pool.length === 0) {
      throw new PickerError('Brak aktywnych playlist do losowania');
    }
  }

  /** Ile ostatnich pozycji realnie blokujemy przy tej liczbie playlist. */
  get effectiveWindow(): number {
    // zawsze zostawiamy przynajmniej jedna playliste do wyboru
    return Math.max(0, Math.min(this.noRepeatWindow, this.pool.length - 1));
  }

  /**
   * Wybiera playliste, pomijajac te z listy ostatnio granych.
   * `recentIds` przychodzi z trwalego stanu, od najnowszej pozycji.
   */
  pick(recentIds: readonly string[]): Playlist {
    const blocked = new Set(recentIds.slice(0, this.effectiveWindow));
    const candidates = this.pool.filter((playlist) => !blocked.has(playlist.id));

    // gdyby konfiguracja zmienila sie w trakcie pracy i wszystko wypadlo z puli,
    // cofamy sie do minimalnej zasady: byle nie ta sama co ostatnio
    const finalCandidates =
      candidates.length > 0
        ? candidates
        : this.pool.filter((playlist) => playlist.id !== recentIds[0]);

    const usable = finalCandidates.length > 0 ? finalCandidates : this.pool;
    return pickWeighted(usable, (playlist) => playlist.weight);
  }

  /** Podglad rozkladu prawdopodobienstwa — do logu startowego i komendy check. */
  describe(): string {
    return this.pool
      .map((playlist) => `${playlist.name} — ${playlist.effectiveChance.toFixed(2)}%`)
      .join('\n  ');
  }
}
