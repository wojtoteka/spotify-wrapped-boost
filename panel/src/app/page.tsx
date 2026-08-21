import Link from 'next/link';
import { requireUser } from '@/lib/guard';
import { databaseReachable } from '@/lib/db';
import { getControl } from '@/lib/control';
import { getRecentSessions, getTotals, getWorkerStatus } from '@/lib/stats';
import { readWorkerProcess } from '@/lib/worker';
import { readStateFile } from '@/lib/logs';
import { panelEnv } from '@/lib/env';
import { LiveStatus } from '@/components/LiveStatus';
import { AutoRefresh } from '@/components/AutoRefresh';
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

/** Dlugosc okna doby w minutach, obsluguje przejscie przez polnoc. */
function windowLengthMinutes(startMinute: number, endMinute: number): number {
  return endMinute > startMinute ? endMinute - startMinute : 1440 - startMinute + endMinute;
}

/** "HH:MM" na minuty od polnocy; przy nieczytelnym wpisie zwraca null. */
function clockToMinute(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;

  return hours * 60 + minutes;
}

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

  // stan procesu czytany jest z pliku blokady workera, bez udzialu bazy
  const workerProcess = readWorkerProcess();

  // Godziny pracy i cisza nocna opisuja te sama doba z dwoch stron i wykluczaja
  // sie wzajemnie, wiec panel pokazuje wylacznie to okno, ktore faktycznie dziala.
  const { activeHours, webhook, spotifyApi } = panelEnv;

  const plannedWindow = activeHours.enabled
    ? `${activeHours.start}-${activeHours.end}`
    : `${panelEnv.quietStart}-${panelEnv.quietEnd}`;

  const rolledStart = activeHours.enabled ? state?.activeStartMinute : state?.quietStartMinute;
  const rolledEnd = activeHours.enabled ? state?.activeEndMinute : state?.quietEndMinute;
  const rolledWindow =
    rolledStart != null && rolledEnd != null
      ? `${minuteToClock(rolledStart)}-${minuteToClock(rolledEnd)}`
      : null;

  // ile godzin na dobe worker w ogole moze grac przy tych ustawieniach
  const plannedStartMinute = clockToMinute(activeHours.enabled ? activeHours.start : panelEnv.quietStart);
  const plannedEndMinute = clockToMinute(activeHours.enabled ? activeHours.end : panelEnv.quietEnd);
  const windowMinutes =
    plannedStartMinute != null && plannedEndMinute != null
      ? windowLengthMinutes(plannedStartMinute, plannedEndMinute)
      : null;
  const availableMinutes =
    windowMinutes === null ? null : activeHours.enabled ? windowMinutes : 1440 - windowMinutes;

  return (
    <>
      <div className="card-head">
        <div>
          <p className="eyebrow">na zywo</p>
          <h1>Pulpit</h1>
        </div>
        <p>
          {activeHours.enabled ? 'godziny pracy' : 'cisza nocna'} wg .env: {plannedWindow}
          {rolledWindow && ` · dzis wylosowano ${rolledWindow}`}
        </p>
      </div>

      <AutoRefresh seconds={15} />
      <LiveStatus initial={{ status, control, process: workerProcess }} />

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

      <div className="card">
        <div className="card-head">
          <h2>Harmonogram i powiadomienia</h2>
          <p>ustawienia z pliku .env, zmiana wymaga restartu workera</p>
        </div>

        <div className="grid grid-4">
          <div className="tile">
            <div className="tile-label">Tryb doby</div>
            <div className="tile-value" style={{ fontSize: 16 }}>
              {activeHours.enabled ? 'Godziny pracy' : 'Calodobowo'}
            </div>
            <div className="tile-note">
              {activeHours.enabled
                ? 'gra tylko w wybranym oknie'
                : 'gra caly czas poza cisza nocna'}
            </div>
          </div>

          <div className="tile">
            <div className="tile-label">{activeHours.enabled ? 'Okno pracy' : 'Cisza nocna'}</div>
            <div className="tile-value" style={{ fontSize: 16 }}>
              {plannedWindow}
            </div>
            <div className="tile-note">
              {activeHours.enabled && activeHours.jitterMinutes > 0
                ? `losowe przesuniecie +/-${activeHours.jitterMinutes} min`
                : availableMinutes !== null
                  ? `${minutesToHours(availableMinutes)} h dostepne na dobe`
                  : 'nieczytelny zapis godzin w .env'}
            </div>
          </div>

          <div className="tile">
            <div className="tile-label">Limit dobowy</div>
            <div className="tile-value" style={{ fontSize: 16 }}>
              {minutesToHours(panelEnv.dailyLimitMinutes)} h
            </div>
            <div className="tile-note">
              {availableMinutes !== null && panelEnv.dailyLimitMinutes >= availableMinutes
                ? 'wiekszy niz okno, granice wyznacza okno'
                : minutesToHuman(panelEnv.dailyLimitMinutes)}
            </div>
          </div>

          <div className="tile">
            <div className="tile-label">Powiadomienia</div>
            <div className="tile-value" style={{ fontSize: 16 }}>
              {webhook.enabled ? 'Webhook wlaczony' : 'Wylaczone'}
            </div>
            <div className="tile-note">
              {webhook.enabled
                ? `od poziomu ${webhook.minLevel}` +
                  (webhook.discordUserId
                    ? `, ping Discord od ${webhook.pingLevel}`
                    : ', bez pingu uzytkownika')
                : 'WEBHOOK_ENABLED=false'}
            </div>
          </div>

          <div className="tile">
            <div className="tile-label">Kontrola Spotify</div>
            <div className="tile-value" style={{ fontSize: 16 }}>
              {spotifyApi.enabled ? 'Web API wlaczone' : 'Wylaczona'}
            </div>
            <div className="tile-note">
              {spotifyApi.enabled
                ? `pytanie co ${spotifyApi.checkMinutes} min, alarm po ` +
                  `${spotifyApi.scrobbleGraceMinutes} min bez wpisu w historii` +
                  (spotifyApi.autoRecover
                    ? `, restart po ${spotifyApi.failLimit} problemach z rzedu`
                    : ', bez restartu')
                : 'SPOTIFY_API_ENABLED=false, program nie sprawdza, czy Spotify zalicza granie'}
            </div>
          </div>
        </div>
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
              <div className="tile-label">
                {activeHours.enabled ? 'Godziny pracy dzis' : 'Cisza dzis'}
              </div>
              <div className="tile-value" style={{ fontSize: 16 }}>
                {rolledWindow ?? '-'}
              </div>
              <div className="tile-note">{activeHours.enabled ? 'gra tylko w tym oknie' : 'nie gra w tym oknie'}</div>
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
