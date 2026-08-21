import { requireUser } from '@/lib/guard';
import { readMusicFile } from '@/lib/music';
import { panelEnv } from '@/lib/env';
import { PlaylistEditor } from '@/components/PlaylistEditor';

export const dynamic = 'force-dynamic';

export default async function PlaylistsPage() {
  await requireUser();

  let playlists;
  let error: string | null = null;

  try {
    playlists = await readMusicFile();
  } catch (err) {
    error = (err as Error).message;
  }

  return (
    <>
      <div className="card-head">
        <div>
          <p className="eyebrow">co i jak czesto gra</p>
          <h1>Playlisty</h1>
        </div>
        <p className="mono">{panelEnv.musicFile}</p>
      </div>

      {error ? (
        <div className="note note-bad">
          Nie udalo sie wczytac music.json.{'\n'}
          {error}
        </div>
      ) : (
        <div className="card">
          <div className="card-head">
            <h2>Edycja listy</h2>
            <p>
              szansa steruje tym, jak czesto playlista jest losowana; ta sama nie zagra dwa razy
              pod rzad
            </p>
          </div>

          <PlaylistEditor initial={playlists ?? []} />
        </div>
      )}

      <div className="note">
        Zapis nadpisuje music.json i odklada kopie zapasowa jako music.json.bak. Worker sprawdza
        czas modyfikacji pliku co 10 sekund i przeladowuje liste bez restartu, sesja grajaca
        w danym momencie dobiega konca na starych ustawieniach.
      </div>
    </>
  );
}
