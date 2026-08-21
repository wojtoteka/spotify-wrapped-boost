/**
 * Wczytanie i walidacja music.json.
 *
 * Uzytkownik podaje szanse w procentach. Nie musza sumowac sie do 100 -
 * program normalizuje je do wag sumujacych sie do 1, a w logu pokazuje
 * realny udzial procentowy, zeby nie bylo niespodzianek.
 */
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { z } from 'zod';
import { ConfigError } from './env.js';
import type { Playlist, RawPlaylist } from '../types.js';

const PlaylistSchema = z
  .object({
    name: z.string().trim().min(1, 'nazwa nie moze byc pusta'),
    url: z.string().trim().min(1, 'url nie moze byc pusty'),
    chance: z.number().min(0, 'chance nie moze byc ujemne').max(100, 'chance nie moze przekraczac 100'),
    enabled: z.boolean().default(true),
    minMinutes: z.number().int().positive().optional(),
    maxMinutes: z.number().int().positive().optional(),
  })
  .superRefine((playlist, ctx) => {
    if (
      playlist.minMinutes !== undefined &&
      playlist.maxMinutes !== undefined &&
      playlist.minMinutes > playlist.maxMinutes
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `minMinutes (${playlist.minMinutes}) > maxMinutes (${playlist.maxMinutes})`,
      });
    }
  });

const MusicFileSchema = z.object({
  // pole opisowe w pliku jest ignorowane przez program
  _opis: z.string().optional(),
  playlists: z.array(PlaylistSchema).min(1, 'lista playlist nie moze byc pusta'),
});

/**
 * Wyciaga identyfikator playlisty z URL-a lub URI.
 * Akceptuje:
 *   https://open.spotify.com/playlist/ID?si=...
 *   https://open.spotify.com/intl-pl/playlist/ID
 *   spotify:playlist:ID
 *   samo ID
 */
export function extractPlaylistId(input: string): string | null {
  const value = input.trim();

  const uriMatch = /^spotify:playlist:([A-Za-z0-9]{16,40})$/.exec(value);
  if (uriMatch) return uriMatch[1] as string;

  const urlMatch = /open\.spotify\.com\/(?:[a-z-]+\/)?playlist\/([A-Za-z0-9]{16,40})/.exec(value);
  if (urlMatch) return urlMatch[1] as string;

  if (/^[A-Za-z0-9]{16,40}$/.test(value)) return value;

  return null;
}

/** Kanoniczny adres bez parametrow sledzacych (?si=...). */
export function canonicalPlaylistUrl(id: string): string {
  return `https://open.spotify.com/playlist/${id}`;
}

/**
 * Wczytuje plik, waliduje wpisy i normalizuje wagi wlaczonych playlist.
 * Rzuca ConfigError z czytelnym komunikatem przy kazdym problemie.
 */
export function loadPlaylists(musicFile: string): Playlist[] {
  const absolutePath = resolvePath(musicFile);

  let raw: string;
  try {
    raw = readFileSync(absolutePath, 'utf8');
  } catch {
    throw new ConfigError(`Nie znaleziono pliku z playlistami: ${absolutePath}`);
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new ConfigError(`${absolutePath} nie jest poprawnym JSON-em: ${(err as Error).message}`);
  }

  const parsed = MusicFileSchema.safeParse(json);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - playlists${issue.path.slice(1).map((p) => `[${String(p)}]`).join('')}: ${issue.message}`)
      .join('\n');
    throw new ConfigError(`Bledy w ${absolutePath}:\n${details}`);
  }

  const seenIds = new Map<string, string>();
  const resolved: Array<RawPlaylist & { id: string }> = [];

  for (const entry of parsed.data.playlists) {
    const id = extractPlaylistId(entry.url);
    if (!id) {
      throw new ConfigError(
        `Playlista "${entry.name}" ma nierozpoznawalny URL: ${entry.url}\n` +
          `  Oczekiwany format: https://open.spotify.com/playlist/<ID>`,
      );
    }

    const duplicateOf = seenIds.get(id);
    if (duplicateOf) {
      throw new ConfigError(
        `Playlista "${entry.name}" wskazuje na ten sam identyfikator co "${duplicateOf}" (${id}). ` +
          `Usun duplikat albo zsumuj ich szanse w jednym wpisie.`,
      );
    }
    seenIds.set(id, entry.name);

    resolved.push({ ...entry, id, url: canonicalPlaylistUrl(id) });
  }

  const active = resolved.filter((p) => p.enabled && p.chance > 0);
  if (active.length === 0) {
    throw new ConfigError(
      'Zadna playlista nie jest aktywna. Ustaw enabled=true i chance>0 dla co najmniej jednej pozycji.',
    );
  }

  const totalChance = active.reduce((sum, p) => sum + p.chance, 0);

  return resolved.map<Playlist>((entry) => {
    const isActive = entry.enabled && entry.chance > 0;
    const weight = isActive ? entry.chance / totalChance : 0;
    return {
      ...entry,
      weight,
      effectiveChance: Number((weight * 100).toFixed(2)),
    };
  });
}

/** Tylko playlisty biorace udzial w losowaniu. */
export function activePlaylists(playlists: readonly Playlist[]): Playlist[] {
  return playlists.filter((p) => p.weight > 0);
}
