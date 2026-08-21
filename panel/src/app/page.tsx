import Link from 'next/link';
import { requireUser } from '@/lib/guard';
import { databaseReachable } from '@/lib/db';
import { getControl } from '@/lib/control';
import { getRecentSessions, getTotals, getWorkerStatus } from '@/lib/stats';
import { readStateFile } from '@/lib/logs';
import { panelEnv } from '@/lib/env';
import { LiveStatus } from '@/components/LiveStatus';
import { formatDateTime, minutesToHours, minutesToHuman } from '@/lib/format';

export const dynamic = 'force-dynamic';

/** Minuty od polnocy na zapis HH:MM, okno ciszy trzymane jest w minutach. */
function minuteToClock(minute: number | null): string {
  if (minute === null) return '-';
  const normalized = ((minute % 1440) + 1440) % 1440;
  const h = String(Math.floor(normalized / 60)).padStart(2, '0');
  const m = String(normalized % 60).padStart(2, '0');
  return `${h}:${m}`;
}

const END_REASONS: Record<string, string> = {
  completed: 'zakonczona',
  paused_manual: 'pauza z panelu',
  device_conflict: 'inne urzadzenie',
  aborted: 'przerwana',
  error: 'blad',
};

export default async function DashboardPage() {
  await requireUser();

  const dbError = await databaseReachable();
  if (dbError) {
    return (
      <div className="note note-bad">
        Brak polaczenia z baza danych ({panelEnv.db.user}@{panelEnv.db.host}:{panelEnv.db.port}/
        {panelEnv.db.database}).{'\n'}
        {dbError}
        {'\n\n'}Sprawdz dane w .env i czy schemat zostal zalozony:{' '}
        <span className="mono">npm run db:init</span>
      </div>
    );
  }

  const [status, control, totals, sessions, state] = await Promise.all([
    getWorkerStatus(),
    getControl(),
    getTotals(),
    getRecentSessions(12),
    readStateFile(),
  ]);

  return (
    <>
      <div className="card-head">
        <div>
          <p className="eyebrow">na zywo</p>
          <h1>Pulpit</h1>
        </div>
        <p>
          cisza nocna wg .env: {panelEnv.quietStart}-{panelEnv.quietEnd}
          {state?.quietStartMinute != null &&
            ` · dzis wylosowano ${minuteToClock(state.quietStartMinute)}-${minuteToClock(state.quietEndMinute)}`}
        </p>
      </div>

      <LiveStatus initial={{ status, control }} />

      <div className="rail">
        <div className="tile">
          <div className="tile-label">Dzisiaj</div>
          <div className="tile-value">{minutesToHours(totals.minutesToday)} h</div>
          <div className="tile-note">{minutesToHuman(totals.minutesToday)}</div>
        </div>
        <div className="tile">
          <div className="tile-label">Ostatnie 7 dni</div>
          <div className="tile-value">{minutesToHours(totals.minutesWeek)} h</div>
          <div className="tile-note">{minutesToHuman(totals.minutesWeek)}</div>
        </div>
        <div className="tile">
          <div className="tile-label">Ostatnie 30 dni</div>
          <div className="tile-value">{minutesToHours(totals.minutesMonth)} h</div>
          <div className="tile-note">{minutesToHuman(totals.minutesMonth)}</div>
        </div>
        <div className="tile">
          <div className="tile-label">Lacznie</div>
          <div className="tile-value">{minutesToHours(totals.minutesAllTime)} h</div>
          <div className="tile-note">{minutesToHuman(totals.minutesAllTime)}</div>
        </div>
      </div>

      <div className="card card--table">
        <div className="card-head">
          <h2>Ostatnie sesje</h2>
          <p>
            <Link href="/statystyki">pelne statystyki →</Link>
          </p>
        </div>

        {sessions.length === 0 ? (
          <div className="empty">
            Brak zapisanych sesji. Pojawia sie tu, gdy worker zacznie odtwarzac.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Poczatek</th>
                  <th>Playlista</th>
                  <th>Urzadzenie</th>
                  <th className="num">Czas</th>
                  <th className="num">Pom.</th>
                  <th className="num">Przew.</th>
                  <th className="num">Przerwy</th>
                  <th>Koniec</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((session) => (
                  <tr key={session.id}>
                    <td className="mono">{formatDateTime(session.startedAt)}</td>
                    <td>{session.playlistName}</td>
                    <td className="muted">{session.deviceName || '-'}</td>
                    <td className="num">{minutesToHuman(session.minutes)}</td>
                    <td className="num">{session.skips}</td>
                    <td className="num">{session.seeks}</td>
                    <td className="num">{session.microPauses}</td>
                    <td>
                      <span className="badge">
                        {END_REASONS[session.endReason] ?? session.endReason}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {state && (
        <div className="card">
          <div className="card-head">
            <h2>Stan workera (data/state.json)</h2>
            <p>to, czym program kieruje sie miedzy restartami</p>
          </div>
          <div className="grid grid-4">
            <div className="tile">
              <div className="tile-label">Doba</div>
              <div className="tile-value" style={{ fontSize: 16 }}>
                {state.day}
              </div>
            </div>
            <div className="tile">
              <div className="tile-label">Sesje dzis</div>
              <div className="tile-value">{state.sessionsToday}</div>
              <div className="tile-note">lacznie {state.sessionsTotal}</div>
            </div>
            <div className="tile">
              <div className="tile-label">Cisza dzis</div>
              <div className="tile-value" style={{ fontSize: 16 }}>
                {minuteToClock(state.quietStartMinute)}-{minuteToClock(state.quietEndMinute)}
              </div>
            </div>
            <div className="tile">
              <div className="tile-label">Ostatnio grane</div>
              <div className="tile-note mono" style={{ marginTop: 4 }}>
                {state.recentPlaylistIds.slice(0, 3).join('\n') || '-'}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
