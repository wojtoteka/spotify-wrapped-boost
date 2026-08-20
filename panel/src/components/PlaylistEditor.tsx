'use client';

import { useMemo, useState } from 'react';
import type { PlaylistView } from '@/lib/music';

/** Pusty wiersz dodawany przyciskiem. */
function blankRow(): PlaylistView {
  return {
    name: '',
    url: '',
    chance: 10,
    enabled: true,
    minMinutes: null,
    maxMinutes: null,
    id: null,
    effectiveChance: 0,
  };
}

function extractId(url: string): string | null {
  const value = url.trim();
  const uri = /^spotify:playlist:([A-Za-z0-9]{16,40})$/.exec(value);
  if (uri) return uri[1] as string;
  const web = /open\.spotify\.com\/(?:[a-z-]+\/)?playlist\/([A-Za-z0-9]{16,40})/.exec(value);
  if (web) return web[1] as string;
  return /^[A-Za-z0-9]{16,40}$/.test(value) ? value : null;
}

export function PlaylistEditor({ initial }: { initial: PlaylistView[] }) {
  const [rows, setRows] = useState<PlaylistView[]>(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'good' | 'bad'; text: string } | null>(null);

  /** Udzialy przeliczane w locie, zeby bylo widac skutek zmiany przed zapisem. */
  const shares = useMemo(() => {
    const total = rows
      .filter((row) => row.enabled && row.chance > 0)
      .reduce((sum, row) => sum + row.chance, 0);

    return rows.map((row) =>
      row.enabled && row.chance > 0 && total > 0 ? ((row.chance / total) * 100).toFixed(2) : '0.00',
    );
  }, [rows]);

  const declaredTotal = rows
    .filter((row) => row.enabled && row.chance > 0)
    .reduce((sum, row) => sum + row.chance, 0);

  function update(index: number, patch: Partial<PlaylistView>) {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
    setMessage(null);
  }

  function remove(index: number) {
    setRows((current) => current.filter((_, i) => i !== index));
    setMessage(null);
  }

  async function save() {
    setBusy(true);
    setMessage(null);

    try {
      const response = await fetch('/api/playlists', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playlists: rows.map((row) => ({
            name: row.name.trim(),
            url: row.url.trim(),
            chance: Number(row.chance),
            enabled: row.enabled,
            minMinutes: row.minMinutes ?? null,
            maxMinutes: row.maxMinutes ?? null,
          })),
        }),
      });

      const body = (await response.json()) as { error?: string; playlists?: PlaylistView[] };

      if (!response.ok) {
        setMessage({ tone: 'bad', text: body.error ?? 'Zapis nie powiodl sie' });
      } else {
        if (body.playlists) setRows(body.playlists);
        setMessage({
          tone: 'good',
          text: 'Zapisano. Worker wczyta nowa liste w ciagu 10 sekund — biezaca sesja dogra do konca.',
        });
      }
    } catch (err) {
      setMessage({ tone: 'bad', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {message && <div className={`note note-${message.tone}`}>{message.text}</div>}

      {Math.abs(declaredTotal - 100) > 0.01 && (
        <div className="note note-warn">
          Podane szanse sumuja sie do {declaredTotal}%, a nie do 100%. To nie jest blad — program
          przelicza je proporcjonalnie. Kolumna &bdquo;realnie&rdquo; pokazuje faktyczny udzial.
        </div>
      )}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th style={{ width: 40 }}>Wl.</th>
              <th>Nazwa</th>
              <th>Adres playlisty</th>
              <th className="num" style={{ width: 90 }}>
                Szansa %
              </th>
              <th className="num" style={{ width: 80 }}>
                Realnie
              </th>
              <th className="num" style={{ width: 90 }}>
                Min. min
              </th>
              <th className="num" style={{ width: 90 }}>
                Maks. min
              </th>
              <th style={{ width: 40 }} />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const id = extractId(row.url);
              return (
                <tr key={index}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Wlacz ${row.name || 'playliste'}`}
                      checked={row.enabled}
                      onChange={(event) => update(index, { enabled: event.target.checked })}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label="Nazwa"
                      value={row.name}
                      maxLength={120}
                      onChange={(event) => update(index, { name: event.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label="Adres"
                      className="mono"
                      value={row.url}
                      onChange={(event) => update(index, { url: event.target.value })}
                    />
                    {row.url.trim() !== '' && !id && (
                      <div className="faint" style={{ fontSize: 12 }}>
                        nie rozpoznaje adresu playlisty
                      </div>
                    )}
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      aria-label="Szansa"
                      min={0}
                      max={100}
                      step={1}
                      value={row.chance}
                      onChange={(event) => update(index, { chance: Number(event.target.value) })}
                    />
                  </td>
                  <td className="num muted">{shares[index]}%</td>
                  <td className="num">
                    <input
                      type="number"
                      aria-label="Minimalna dlugosc sesji"
                      min={1}
                      placeholder="—"
                      value={row.minMinutes ?? ''}
                      onChange={(event) =>
                        update(index, {
                          minMinutes: event.target.value === '' ? null : Number(event.target.value),
                        })
                      }
                    />
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      aria-label="Maksymalna dlugosc sesji"
                      min={1}
                      placeholder="—"
                      value={row.maxMinutes ?? ''}
                      onChange={(event) =>
                        update(index, {
                          maxMinutes: event.target.value === '' ? null : Number(event.target.value),
                        })
                      }
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="danger"
                      aria-label="Usun wiersz"
                      onClick={() => remove(index)}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="button-row" style={{ marginTop: 'var(--space-4)' }}>
        <button type="button" onClick={() => setRows((current) => [...current, blankRow()])}>
          Dodaj playliste
        </button>
        <button type="button" className="primary" disabled={busy} onClick={save}>
          {busy ? 'Zapisuje…' : 'Zapisz music.json'}
        </button>
        <span className="faint">
          Puste pola minut oznaczaja dlugosc sesji z .env.
        </span>
      </div>
    </>
  );
}
