import Link from 'next/link';
import { requireUser } from '@/lib/guard';
import { databaseReachable } from '@/lib/db';
import {
  getDailyBreakdown,
  getTopDevices,
  getTopPlaylists,
  getTopTracks,
  getTotals,
  type DayRange,
} from '@/lib/stats';
import { minutesToDays, minutesToHours, minutesToHuman, plural } from '@/lib/format';

export const dynamic = 'force-dynamic';

const RANGES: Array<{ key: string; label: string; days: DayRange }> = [
  { key: '7', label: '7 dni', days: 7 },
  { key: '30', label: '30 dni', days: 30 },
  { key: '90', label: '90 dni', days: 90 },
  { key: 'all', label: 'Cala historia', days: null },
];

const DEVICE_KINDS: Record<string, string> = {
  speaker: 'glosnik',
  headphones: 'sluchawki nauszne',
  earbuds: 'sluchawki douszne',
  desktop: 'komputer',
  phone: 'telefon',
  tv: 'telewizor',
};

export default async function StatsPage({
  searchParams,
}: {
  searchParams: Promise<{ zakres?: string }>;
}) {
  await requireUser();

  const dbError = await databaseReachable();
  if (dbError) {
    return <div className="note note-bad">Brak polaczenia z baza danych.{'\n'}{dbError}</div>;
  }

  const { zakres } = await searchParams;
  const selected = RANGES.find((range) => range.key === zakres) ?? RANGES[1]!;

  const [totals, tracks, playlists, devices, daily] = await Promise.all([
    getTotals(),
    getTopTracks(selected.days, 25),
    getTopPlaylists(selected.days),
    getTopDevices(selected.days),
    getDailyBreakdown(selected.days ?? 90),
  ]);

  const maxDaily = Math.max(1, ...daily.map((point) => point.minutes));

  return (
    <>
      <div className="card-head">
        <h1>Statystyki</h1>
        <nav className="button-row">
          {RANGES.map((range) => (
            <Link
              key={range.key}
              href={`/statystyki?zakres=${range.key}`}
              className="button"
              aria-current={range.key === selected.key ? 'page' : undefined}
              style={
                range.key === selected.key
                  ? { borderColor: 'var(--accent)', color: 'var(--accent)' }
                  : undefined
              }
            >
              {range.label}
            </Link>
          ))}
        </nav>
      </div>

      <div className="grid grid-4" style={{ marginBottom: 'var(--space-4)' }}>
        <div className="tile">
          <div className="tile-label">Lacznie przesluchane</div>
          <div className="tile-value">{minutesToHours(totals.minutesAllTime)} h</div>
          <div className="tile-note">
            {minutesToDays(totals.minutesAllTime)} dnia · {minutesToHuman(totals.minutesAllTime)}
          </div>
        </div>
        <div className="tile">
          <div className="tile-label">Sesje</div>
          <div className="tile-value">{totals.sessionsAllTime}</div>
          <div className="tile-note">
            srednio{' '}
            {totals.sessionsAllTime > 0
              ? minutesToHuman(totals.minutesAllTime / totals.sessionsAllTime)
              : '—'}{' '}
            na sesje
          </div>
        </div>
        <div className="tile">
          <div className="tile-label">Odtworzenia utworow</div>
          <div className="tile-value">{totals.tracksAllTime}</div>
          <div className="tile-note">
            {totals.distinctTracks} {plural(totals.distinctTracks, 'unikalny', 'unikalne', 'unikalnych')}
          </div>
        </div>
        <div className="tile">
          <div className="tile-label">Wykonawcy</div>
          <div className="tile-value">{totals.distinctArtists}</div>
          <div className="tile-note">w calej historii</div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Minuty dzien po dniu</h2>
          <p>ostatnie {daily.length} {plural(daily.length, 'dzien', 'dni', 'dni')} z zapisem</p>
        </div>

        {daily.length === 0 ? (
          <div className="empty">Brak danych w tym zakresie.</div>
        ) : (
          <>
            <div className="bars">
              {daily.map((point) => (
                <div
                  key={point.day}
                  className="bar"
                  style={{ height: `${Math.max(2, (point.minutes / maxDaily) * 100)}%` }}
                  title={`${point.day}: ${minutesToHuman(point.minutes)} w ${point.sessions} sesjach`}
                />
              ))}
            </div>
            <div className="bars-labels">
              <span>{daily[0]?.day}</span>
              <span>maks. {minutesToHuman(maxDaily)} / dzien</span>
              <span>{daily[daily.length - 1]?.day}</span>
            </div>
          </>
        )}
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2>Najczesciej odtwarzane utwory</h2>
            <p>{selected.label.toLowerCase()}</p>
          </div>

          {tracks.length === 0 ? (
            <div className="empty">Brak danych w tym zakresie.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th className="rank">#</th>
                    <th>Utwor</th>
                    <th className="num">Odtw.</th>
                    <th className="num">Czas</th>
                  </tr>
                </thead>
                <tbody>
                  {tracks.map((track, index) => (
                    <tr key={`${track.title}-${track.artist}`}>
                      <td className="rank">{index + 1}</td>
                      <td>
                        {track.title}
                        <div className="faint" style={{ fontSize: 12 }}>
                          {track.artist}
                        </div>
                      </td>
                      <td className="num">{track.plays}</td>
                      <td className="num">{minutesToHuman(track.minutes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div>
          <div className="card">
            <div className="card-head">
              <h2>Najczesciej grane playlisty</h2>
              <p>{selected.label.toLowerCase()}</p>
            </div>

            {playlists.length === 0 ? (
              <div className="empty">Brak danych w tym zakresie.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th className="rank">#</th>
                      <th>Playlista</th>
                      <th className="num">Sesje</th>
                      <th className="num">Czas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {playlists.map((playlist, index) => (
                      <tr key={playlist.playlistId}>
                        <td className="rank">{index + 1}</td>
                        <td>
                          <a
                            href={`https://open.spotify.com/playlist/${playlist.playlistId}`}
                            target="_blank"
                            rel="noreferrer noopener"
                          >
                            {playlist.name}
                          </a>
                        </td>
                        <td className="num">{playlist.sessions}</td>
                        <td className="num">{minutesToHuman(playlist.minutes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Urzadzenia</h2>
              <p>persony losowane przez workera</p>
            </div>

            {devices.length === 0 ? (
              <div className="empty">Brak danych w tym zakresie.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Urzadzenie</th>
                      <th className="num">Sesje</th>
                      <th className="num">Czas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {devices.map((device) => (
                      <tr key={device.name}>
                        <td>
                          {device.name}
                          <div className="faint" style={{ fontSize: 12 }}>
                            {DEVICE_KINDS[device.kind] ?? device.kind}
                          </div>
                        </td>
                        <td className="num">{device.sessions}</td>
                        <td className="num">{minutesToHuman(device.minutes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
