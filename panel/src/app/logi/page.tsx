import { requireUser } from '@/lib/guard';
import { databaseReachable } from '@/lib/db';
import { getEvents } from '@/lib/stats';
import { logFileSizeMb, readLogTail } from '@/lib/logs';
import { panelEnv } from '@/lib/env';
import { formatDateTime } from '@/lib/format';

export const dynamic = 'force-dynamic';

const LEVELS = ['wszystko', 'info', 'warn', 'error', 'debug'] as const;

export default async function LogsPage({
  searchParams,
}: {
  searchParams: Promise<{ poziom?: string }>;
}) {
  await requireUser();

  const { poziom } = await searchParams;
  const level = LEVELS.includes(poziom as (typeof LEVELS)[number]) ? poziom! : 'wszystko';

  const dbError = await databaseReachable();
  const [lines, size, events] = await Promise.all([
    readLogTail(400),
    logFileSizeMb(),
    dbError ? Promise.resolve([]) : getEvents(60),
  ]);

  const filtered = level === 'wszystko' ? lines : lines.filter((line) => line.level === level);

  return (
    <>
      <div className="card-head">
        <div>
          <p className="eyebrow">dziennik pracy</p>
          <h1>Logi</h1>
        </div>
        <p className="mono">
          {panelEnv.logFile}
          {size !== null ? ` · ${size} MB` : ' · brak pliku'}
        </p>
      </div>

      {!dbError && events.length > 0 && (
        <div className="card card--table">
          <div className="card-head">
            <h2>Zdarzenia z bazy</h2>
            <p>starty, przerwy, konflikty urzadzen i bledy</p>
          </div>

          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kiedy</th>
                  <th>Rodzaj</th>
                  <th>Tresc</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td className="mono">{formatDateTime(event.createdAt)}</td>
                    <td>
                      <span className={`badge log-level-${event.level}`}>{event.kind}</span>
                    </td>
                    <td>{event.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card card--table">
        <div className="card-head">
          <h2>Plik logu</h2>
          <nav className="button-row">
            {LEVELS.map((option) => (
              <a
                key={option}
                href={`/logi?poziom=${option}`}
                className="button"
                aria-current={option === level ? 'page' : undefined}
              >
                {option}
              </a>
            ))}
          </nav>
        </div>

        {filtered.length === 0 ? (
          <div className="empty">
            Brak linii do pokazania. Plik moze jeszcze nie istniec albo filtr jest za waski.
          </div>
        ) : (
          <div className="log-list">
            {filtered.map((line, index) => (
              <div className="log-line" key={index}>
                <span className="log-time">{line.time || '-'}</span>
                <span className={`log-level log-level-${line.level}`}>{line.level}</span>
                <span className="log-scope">{line.scope}</span>
                <span>{line.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="note">
        Pokazywanych jest do 400 ostatnich linii z konca pliku, plik logu nigdy nie jest wczytywany
        w calosci. Przy dlugiej pracy warto podpiac logrotate albo ustawic LOG_LEVEL=warn.
      </div>
    </>
  );
}
