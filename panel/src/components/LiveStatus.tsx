'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Control } from '@/lib/control';
import type { WorkerStatus } from '@/lib/stats';
import type { WorkerProcess } from '@/lib/worker';
import {
  HEALTH_LABELS,
  HEALTH_TONE,
  STATE_LABELS,
  STATE_TONE,
  ago,
  countdown,
  formatDateTime,
  formatTime,
  minutesToHuman,
} from '@/lib/format';

interface Payload {
  status: WorkerStatus | null;
  control: Control;
  process: WorkerProcess;
}

/** Polecenia dotyczace samego procesu workera, nie odtwarzania. */
type ProcessAction = 'start' | 'stop' | 'restart';

/** Napis na przycisku w trakcie wykonywania polecenia. */
const PROCESS_PENDING: Record<ProcessAction, string> = {
  start: 'Uruchamiam...',
  stop: 'Zatrzymuje...',
  restart: 'Restartuje...',
};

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
  // start procesu bywa dlugi (worker sprawdza konfiguracje, zaklada blokade),
  // wiec ma wlasny wskaznik zajetosci, niezalezny od przyciskow pauzy
  const [processBusy, setProcessBusy] = useState<ProcessAction | null>(null);
  const [processError, setProcessError] = useState<string | null>(null);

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

  /** Uruchomienie, zatrzymanie albo restart samego procesu workera. */
  async function sendProcess(action: ProcessAction) {
    setProcessBusy(action);
    setProcessError(null);
    try {
      const response = await fetch('/api/worker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });

      const body = (await response.json()) as { error?: string };
      if (!response.ok) setProcessError(body.error ?? 'Nie udalo sie wykonac polecenia');
      await refresh();
    } catch (err) {
      setProcessError((err as Error).message);
    } finally {
      setProcessBusy(null);
    }
  }

  const { status, control, process: worker } = data;
  const tone = status ? (STATE_TONE[status.state] ?? 'idle') : 'bad';
  const label = status ? (STATE_LABELS[status.state] ?? status.state) : 'Brak kontaktu';

  // 'off' znaczy, ze nikt o nic Spotify nie pytal - wtedy nie ma czego pokazywac
  const health =
    status && status.healthState !== 'off'
      ? {
          tone: HEALTH_TONE[status.healthState] ?? 'idle',
          label: HEALTH_LABELS[status.healthState] ?? status.healthState,
          detail: status.healthDetail,
          checkedAt: status.healthCheckedAt,
          // Glosny alarm tylko wtedy, gdy werdykt jest AKTUALNY. Zatrzymany
          // worker zostawia w bazie ostatnie, co widzial, a straszenie
          // wczorajsza awaria procesu, ktorego juz nie ma, byloby klamstwem.
          alarm: status.healthState === 'bad' && status.alive,
        }
      : null;

  const progress =
    status && status.dailyLimitMinutes > 0
      ? Math.min(100, (status.listenedTodayMinutes / status.dailyLimitMinutes) * 100)
      : 0;

  return (
    <>
      {/*
        Milczacy worker znaczy co innego, gdy proces stoi (to normalne, wlasnie
        go zatrzymano), a co innego, gdy proces dziala i mimo to nie pisze -
        wtedy naprawde cos jest nie tak.

        Ten komunikat ma teraz realne pokrycie: worker melduje sie co 20 sekund
        NIEZALEZNIE od fazy, takze w srodku ciszy nocnej i dwugodzinnej przerwy.
        Wczesniej status szedl do bazy tylko przy zmianie fazy, wiec kazda
        dluzsza przerwa zapalala ten alarm przy programie w pelni sprawnym.
      */}
      {status && !status.alive && worker.running && (
        <div className="note note-bad">
          Proces dziala (PID {worker.pid}), ale nie odezwal sie od{' '}
          {formatDateTime(status.updatedAt)}. Worker melduje sie co 20 sekund takze w trakcie
          przerw i ciszy nocnej, wiec tak dluga cisza znaczy, ze cos go zablokowalo albo
          stracil kontakt z baza. Zajrzyj do <span className="mono">logow</span> albo zrestartuj
          go przyciskiem nizej.
        </div>
      )}

      {/*
        Najgorszy z mozliwych stanow, a jednoczesnie taki, ktorego po niczym
        innym nie widac: przegladarka gra, panel liczy minuty, a Spotify nie
        zapisuje z tego ani sekundy. Stad osobny komunikat na samej gorze,
        z tym, co da sie z tym zrobic - sam opis problemu jest w karcie stanu.
      */}
      {health?.alarm && (
        <div className="note note-bad">
          Spotify nie zalicza tego, co gra przegladarka - te minuty nie policza sie do
          podsumowania roku. Program sam sprobuje postawic przegladarke od nowa. Jesli komunikat
          wraca, sprawdz, czy konto ma aktywne Premium i czy nie gra rownolegle na innym
          urzadzeniu.
        </div>
      )}

      <div className={`card card--status card--tone-${tone}`}>
        {/*
          Wiek ostatniego meldunku zamiast samej godziny: "znak zycia 8 s temu"
          odpowiada na pytanie, ktore zadaje sie patrzac na nieruchomy ekran -
          czy to jeszcze pracuje, czy juz stoi.
        */}
        <div className="card-head">
          <h2>Stan aplikacji</h2>
          <p>
            {!status
              ? 'brak danych'
              : status.alive
                ? `pracuje, znak zycia ${ago(status.updatedAt)}`
                : `ostatni znak zycia ${formatDateTime(status.updatedAt)}`}
          </p>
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

        {/*
          Druga opinia, prosto od Spotify. Reszta karty opiera sie na tym, co
          worker widzi w przegladarce; ten wiersz mowi, czy Spotify faktycznie
          zalicza to odtwarzanie - a bez zaliczenia cala praca idzie w prozne.
        */}
        {health && (
          <div className="health">
            <div className="health-line">
              <span className={`dot dot-${health.tone}`} aria-hidden />
              Kontrola Spotify: {health.label}
            </div>
            {health.detail && <div className="health-detail">{health.detail}</div>}
            {health.checkedAt && (
              <div className="health-detail">sprawdzono {formatTime(health.checkedAt)}</div>
            )}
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
          <h2>Proces</h2>
          <p>to samo, co npm start i Ctrl+C w terminalu</p>
        </div>

        {processError && <div className="note note-bad">{processError}</div>}

        {!worker.built && (
          <div className="note note-warn">
            Worker nie jest zbudowany, brakuje pliku <span className="mono">dist/index.js</span>.
            {'\n'}Zbuduj go w katalogu glownym projektu:{' '}
            <span className="mono">npm run build</span>
          </div>
        )}

        <div className="status-line">
          <span className={`dot dot-${worker.running ? 'good' : 'idle'}`} aria-hidden />
          {worker.running ? `Uruchomiony, PID ${worker.pid}` : 'Zatrzymany'}
        </div>

        {/*
          Los workera zalezy od tego, kto go uruchomil, wiec panel mowi to
          wprost. Bez tej linijki zamkniecie panelu byloby zgadywanka: raz
          konczy granie, raz nie.
        */}
        {worker.running && (
          <div className="status-detail">
            {worker.startedByPanel
              ? 'Uruchomiony z panelu, wiec zamkniecie panelu zatrzyma takze workera.'
              : 'Uruchomiony poza panelem (npm start albo PM2), zamkniecie panelu go nie ruszy.'}
          </div>
        )}

        <div className="button-row" style={{ marginTop: '16px' }}>
          <button
            type="button"
            className="primary"
            disabled={processBusy !== null || worker.running || !worker.built}
            onClick={() => sendProcess('start')}
          >
            {processBusy === 'start' ? PROCESS_PENDING.start : 'Uruchom'}
          </button>

          <button
            type="button"
            disabled={processBusy !== null || !worker.running}
            onClick={() => sendProcess('stop')}
          >
            {processBusy === 'stop' ? PROCESS_PENDING.stop : 'Zatrzymaj'}
          </button>

          {/*
            Restart dziala takze na zatrzymanym workerze - wtedy po prostu go
            uruchamia. Blokowanie przycisku tylko po to, zeby zmusic do wyboru
            miedzy "Uruchom" a "Restart", byloby uprzykrzaniem zycia.
          */}
          <button
            type="button"
            disabled={processBusy !== null || !worker.built}
            onClick={() => sendProcess('restart')}
          >
            {processBusy === 'restart' ? PROCESS_PENDING.restart : 'Restart'}
          </button>

          <span className="faint">
            {processBusy === 'restart'
              ? 'Restart domyka sesje i stawia proces od nowa, moze potrwac do minuty.'
              : worker.running
                ? 'Zatrzymanie domyka biezaca sesje, moze potrwac kilkanascie sekund.'
                : 'Panel uruchamia workera obok siebie i zatrzyma go, gdy sam sie zamknie.'}
          </span>
        </div>

        {worker.running && processBusy === null && (
          <div className="status-detail">
            Restartem wczytasz zmiany z pliku <span className="mono">.env</span> - godziny pracy,
            limity i powiadomienia worker czyta wylacznie przy starcie.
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
