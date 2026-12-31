/**
 * Odczyt i zapis music.json z poziomu panelu.
 *
 * Panel edytuje ten sam plik, ktory czyta worker, worker sledzi jego czas
 * modyfikacji i przeladowuje liste bez restartu. Zapis jest atomowy (plik
 * tymczasowy + zmiana nazwy), zeby worker nigdy nie trafil na polowe pliku.
 */
import 'server-only';
import { readFile, rename, writeFile, copyFile } from 'node:fs/promises';
import { z } from 'zod';
import { panelEnv } from './env';

export const PlaylistInputSchema = z.object({
  name: z.string().trim().min(1, 'Nazwa nie moze byc pusta').max(120),
  url: z.string().trim().min(1, 'Adres nie moze byc pusty'),
  chance: z.number().min(0, 'Szansa nie moze byc ujemna').max(100, 'Szansa nie moze przekraczac 100'),
  enabled: z.boolean(),
  minMinutes: z.number().int().positive().nullable().optional(),
  maxMinutes: z.number().int().positive().nullable().optional(),
});

export const MusicInputSchema = z.object({
  playlists: z.array(PlaylistInputSchema).min(1, 'Zostaw przynajmniej jedna playliste'),
});

export type PlaylistInput = z.infer<typeof PlaylistInputSchema>;

export interface PlaylistView extends PlaylistInput {
  /** Identyfikator wyciagniety z adresu; null, gdy adres jest nieczytelny. */
  id: string | null;
  /** Realny udzial po normalizacji wag. */
  effectiveChance: number;
}

/** Ta sama regula rozpoznawania adresu co w workerze. */
export function extractPlaylistId(input: string): string | null {
  const value = input.trim();

  const uri = /^spotify:playlist:([A-Za-z0-9]{16,40})$/.exec(value);
  if (uri) return uri[1] as string;

  const url = /open\.spotify\.com\/(?:[a-z-]+\/)?playlist\/([A-Za-z0-9]{16,40})/.exec(value);
  if (url) return url[1] as string;

  if (/^[A-Za-z0-9]{16,40}$/.test(value)) return value;

  return null;
}

/** Dopisuje do kazdej pozycji realny udzial procentowy. */
export function withEffectiveChances(playlists: PlaylistInput[]): PlaylistView[] {
  const total = playlists
    .filter((playlist) => playlist.enabled && playlist.chance > 0)
    .reduce((sum, playlist) => sum + playlist.chance, 0);

  return playlists.map((playlist) => ({
    ...playlist,
    id: extractPlaylistId(playlist.url),
    effectiveChance:
      playlist.enabled && playlist.chance > 0 && total > 0
        ? Number(((playlist.chance / total) * 100).toFixed(2))
        : 0,
  }));
}

export async function readMusicFile(): Promise<PlaylistView[]> {
  const raw = await readFile(panelEnv.musicFile, 'utf8');
  const parsed: unknown = JSON.parse(raw);

  const shape = z.object({ playlists: z.array(z.record(z.string(), z.unknown())) }).safeParse(parsed);
  if (!shape.success) throw new Error('music.json nie ma oczekiwanej struktury');

  const playlists = shape.data.playlists.map<PlaylistInput>((entry) => ({
    name: String(entry.name ?? ''),
    url: String(entry.url ?? ''),
    chance: Number(entry.chance ?? 0),
    enabled: entry.enabled !== false,
    minMinutes: typeof entry.minMinutes === 'number' ? entry.minMinutes : null,
    maxMinutes: typeof entry.maxMinutes === 'number' ? entry.maxMinutes : null,
  }));

  return withEffectiveChances(playlists);
}

/** Sprawdza reguly, ktorych sam schemat nie wyrazi: adresy i duplikaty. */
export function validatePlaylists(playlists: PlaylistInput[]): string[] {
  const problems: string[] = [];
  const seen = new Map<string, string>();

  playlists.forEach((playlist, index) => {
    const position = `Wiersz ${index + 1} ("${playlist.name || 'bez nazwy'}")`;

    const id = extractPlaylistId(playlist.url);
    if (!id) {
      problems.push(`${position}: nie rozpoznaje adresu playlisty`);
      return;
    }

    const duplicate = seen.get(id);
    if (duplicate) {
      problems.push(`${position}: ta sama playlista co "${duplicate}"`);
      return;
    }
    seen.set(id, playlist.name);

    if (
      playlist.minMinutes != null &&
      playlist.maxMinutes != null &&
      playlist.minMinutes > playlist.maxMinutes
    ) {
      problems.push(`${position}: minuty od (${playlist.minMinutes}) sa wieksze niz do (${playlist.maxMinutes})`);
    }
  });

  if (!playlists.some((playlist) => playlist.enabled && playlist.chance > 0)) {
    problems.push('Przynajmniej jedna playlista musi byc wlaczona z szansa wieksza od zera');
  }

  return problems;
}

/**
 * Zapisuje plik.
 * Przed nadpisaniem odklada kopie music.json.bak, pomylka w panelu nie moze
 * kosztowac calej listy playlist.
 */
export async function writeMusicFile(playlists: PlaylistInput[]): Promise<void> {
  const problems = validatePlaylists(playlists);
  if (problems.length > 0) throw new Error(problems.join('\n'));

  const payload = {
    _opis:
      'chance = procentowa szansa wylosowania playlisty. Wartosci nie musza sumowac sie do 100, ' +
      'program je znormalizuje. enabled=false wylacza playliste bez kasowania wpisu. ' +
      'minMinutes/maxMinutes (opcjonalne) nadpisuja globalna dlugosc sesji dla tej playlisty.',
    playlists: playlists.map((playlist) => {
      const id = extractPlaylistId(playlist.url);
      const entry: Record<string, unknown> = {
        name: playlist.name,
        // adres zapisujemy w postaci kanonicznej, bez parametrow sledzacych
        url: id ? `https://open.spotify.com/playlist/${id}` : playlist.url,
        chance: playlist.chance,
        enabled: playlist.enabled,
      };
      if (playlist.minMinutes != null) entry.minMinutes = playlist.minMinutes;
      if (playlist.maxMinutes != null) entry.maxMinutes = playlist.maxMinutes;
      return entry;
    }),
  };

  await copyFile(panelEnv.musicFile, `${panelEnv.musicFile}.bak`).catch(() => undefined);

  const tempPath = `${panelEnv.musicFile}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await rename(tempPath, panelEnv.musicFile);
}
