'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Control } from '@/lib/control';
import type { WorkerStatus } from '@/lib/stats';
import {
  STATE_LABELS,
  STATE_TONE,
  countdown,
  formatDateTime,
  minutesToHuman,
} from '@/lib/format';

interface Payload {
  status: WorkerStatus | null;
  control: Control;
}

/** Gotowe dlugosci pauzy, reszta idzie przez pole "wlasny czas". */
const PRESETS = [
  { minutes: 5, label: '5 min' },
  { minutes: 10, label: '10 min' },
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 h' },
];

export function LiveStatus({ initial }: { initial: Payload }) {
  const [data, setData] = useState<Payload>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customMinutes, setCustomMinutes] = useState('');
  const [reason, setReason] = useState('');

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/status', { cache: 'no-store' });
      if (!response.ok) return;
      setData((await response.json()) as Payload);
    } catch {
      // chwilowy brak odpowiedzi nie jest powodem do straszenia uzytkownika -
      // kolejne odpytanie za pare sekund zwykle sie udaje
    }
  }, []);

  // odswiezanie co 5 s wystarcza: worker i tak zmienia stan co kilkadziesiat sekund
  useEffect(() => {
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  async function send(action: 'pause' | 'resume', minutes: number | null = null) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, minutes, reason }),
      });

      const body = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(body.error ?? 'Nie udalo sie wykonac polecenia');
      } else {
        setReason('');
        setCustomMinutes('');
        await refresh();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const { status, control } = data;
  const tone = status ? (STATE_TONE[status.state] ?? 'idle') : 'bad';
  const label = status ? (STATE_LABELS[status.state] ?? status.state) : 'Brak kontaktu';

  const progress =
    status && status.dailyLimitMinutes > 0
      ? Math.min(100, (status.listenedTodayMinutes / status.dailyLimitMinutes) * 100)
      : 0;

  return (
    <>
      {status && !status.alive && (
        <div className="note note-bad">
          Worker nie odzywa sie od {formatDateTime(status.updatedAt)}. Sprawdz, czy proces dziala
          (<span className="mono">pm2 status</span> albo{' '}
          <span className="mono">systemctl status spotify-wrapped-boost</span>).
        </div>
      )}

      <div className={`card card--status card--tone-${tone}`}>
        <div className="card-head">
          <h2>Stan aplikacji</h2>
          <p>{status ? `odswiezono ${formatDateTime(status.updatedAt)}` : 'brak danych'}</p>
        </div>

        <div className="status-line">
          <span className={`dot dot-${tone}`} aria-hidden />
          {label}
        </div>

        <div className="status-detail">
          {status?.detail || 'Worker nie zapisal jeszcze zadnego stanu.'}
        </div>

        {status?.phaseEndsAt && (
          <div className="status-detail">
            Koniec biezacej fazy: {formatDateTime(status.phaseEndsAt)} ({countdown(status.phaseEndsAt)})
          </div>
        )}

        {control.active && (
          <div className="note note-warn" style={{ marginTop: '12px', marginBottom: 0 }}>
            Wstrzymane recznie
            {control.pausedUntil
              ? ` do ${formatDateTime(control.pausedUntil)} (${countdown(control.pausedUntil)})`
              : ' bezterminowo, do recznego wznowienia'}
            {control.reason ? `\nPowod: ${control.reason}` : ''}
            {control.updatedBy ? `\nUstawil: ${control.updatedBy}` : ''}
          </div>
        )}

        {status && (status.trackTitle || status.playlistName) && (
          <div className="nowplaying">
            <div className="nowplaying-title">{status.trackTitle || 'brak informacji o utworze'}</div>
            <div className="nowplaying-meta">
              {status.trackArtist || 'nieznany wykonawca'}
              {status.playlistName ? ` · ${status.playlistName}` : ''}
              {status.deviceName ? ` · ${status.deviceName}` : ''}
            </div>
          </div>
        )}

        {status && (
          <div style={{ marginTop: '16px' }}>
            <div className="status-detail" style={{ marginTop: 0 }}>
              Dzisiaj: {minutesToHuman(status.listenedTodayMinutes)} z{' '}
              {minutesToHuman(status.dailyLimitMinutes)} ({status.sessionsToday}{' '}
              {status.sessionsToday === 1 ? 'sesja' : 'sesji'})
            </div>
            <div className="meter">
              <div className="meter-fill" style={{ width: `${progress}%` }} />
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Sterowanie</h2>
          <p>polecenie dociera do workera w ciagu kilkunastu sekund</p>
        </div>

        {error && <div className="note note-bad">{error}</div>}

        <div className="field-row" style={{ marginBottom: '12px' }}>
          <div className="field" style={{ flex: '1 1 100%' }}>
            <label htmlFor="pause-reason">Powod (nieobowiazkowy, zapisywany w historii)</label>
            <input
              id="pause-reason"
              type="text"
              value={reason}
              maxLength={190}
              placeholder="np. slucham sam na telefonie"
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
        </div>

        <div className="button-row">
          {PRESETS.map((preset) => (
            <button
              key={preset.minutes}
              type="button"
              disabled={busy}
              onClick={() => send('pause', preset.minutes)}
            >
              Pauza {preset.label}
            </button>
          ))}

          <button
            type="button"
            disabled={busy}
            onClick={() => send('pause', null)}
          >
            Pauza do odwolania
          </button>
        </div>

        <div className="field-row" style={{ marginTop: '12px' }}>
          <div className="field" style={{ maxWidth: 160 }}>
            <label htmlFor="custom-minutes">Wlasny czas (minuty)</label>
            <input
              id="custom-minutes"
              type="number"
              min={1}
              max={10080}
              value={customMinutes}
              placeholder="np. 90"
              onChange={(event) => setCustomMinutes(event.target.value)}
            />
          </div>
          <button
            type="button"
            disabled={busy || !customMinutes}
            onClick={() => send('pause', Number(customMinutes))}
          >
            Wstrzymaj na podany czas
          </button>
        </div>

        <div className="button-row" style={{ marginTop: '16px' }}>
          <button
            type="button"
            className="primary"
            disabled={busy || !control.active}
            onClick={() => send('resume')}
          >
            Wznow teraz
          </button>
          <span className="faint">
            {control.active
              ? 'Wznowienie przerywa pauze niezaleznie od pozostalego czasu.'
              : 'Aplikacja pracuje, nie ma czego wznawiac.'}
          </span>
        </div>
      </div>
    </>
  );
}
