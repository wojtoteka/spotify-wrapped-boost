/**
 * Formatowanie liczb i czasu na potrzeby interfejsu.
 * Wszystko po polsku, bez bibliotek, reguly odmiany sa tu proste.
 */

/** Polska odmiana rzeczownika po liczbie: 1 minuta, 2 minuty, 5 minut. */
export function plural(count: number, one: string, few: string, many: string): string {
  const n = Math.abs(Math.round(count));
  if (n === 1) return one;

  const lastTwo = n % 100;
  const last = n % 10;
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return few;
  return many;
}

/** "3 dni 4 h 12 min", pelny rozklad minut na dni, godziny i minuty. */
export function minutesToHuman(totalMinutes: number): string {
  const minutes = Math.max(0, Math.round(totalMinutes));
  if (minutes === 0) return '0 min';

  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${plural(days, 'dzien', 'dni', 'dni')}`);
  if (hours > 0) parts.push(`${hours} h`);
  if (rest > 0 || parts.length === 0) parts.push(`${rest} min`);

  return parts.join(' ');
}

/** Same godziny z jednym miejscem po przecinku, do kafelkow. */
export function minutesToHours(totalMinutes: number): string {
  return (Math.max(0, totalMinutes) / 60).toFixed(1);
}

/** Same dni z dwoma miejscami, dla duzych sum. */
export function minutesToDays(totalMinutes: number): string {
  return (Math.max(0, totalMinutes) / 1440).toFixed(2);
}

/** Sekundy na "mm:ss" albo "h:mm:ss". */
export function secondsToClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Data i godzina w polskim zapisie. */
export function formatDateTime(value: Date | string | null): string {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';

  return date.toLocaleString('pl-PL', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Sama godzina. */
export function formatTime(value: Date | string | null): string {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';

  return date.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
}

/** "za 42 min" / "za 2 h 5 min", odliczanie do momentu w przyszlosci. */
export function countdown(target: Date | string | null): string {
  if (!target) return '-';
  const date = target instanceof Date ? target : new Date(target);
  const diffMs = date.getTime() - Date.now();

  if (Number.isNaN(diffMs)) return '-';
  if (diffMs <= 0) return 'lada moment';

  return `za ${minutesToHuman(diffMs / 60000)}`;
}

/** "12 s temu" / "4 min temu", wiek ostatniego znaku zycia workera. */
export function ago(value: Date | string | null): string {
  if (!value) return '-';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '-';

  const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (seconds < 90) return `${seconds} s temu`;
  return `${minutesToHuman(seconds / 60)} temu`;
}

/** Nazwy faz workera po polsku. */
export const STATE_LABELS: Record<string, string> = {
  starting: 'Uruchamianie',
  preparing: 'Przygotowanie',
  playing: 'Odtwarza',
  break: 'Przerwa',
  quiet_hours: 'Cisza nocna',
  outside_hours: 'Poza godzinami pracy',
  daily_limit: 'Limit dobowy',
  paused_manual: 'Wstrzymany recznie',
  yielding_device: 'Ustepuje miejsca',
  error: 'Blad',
  stopped: 'Zatrzymany',
};

/**
 * Werdykt kontroli przez Web API Spotify po polsku.
 * Kazdy podpis odpowiada na jedno pytanie: czy Spotify potwierdza to,
 * co worker robi w przegladarce.
 */
export const HEALTH_LABELS: Record<string, string> = {
  ok: 'Spotify potwierdza odtwarzanie',
  warn: 'Zastrzezenia',
  bad: 'Spotify nie potwierdza odtwarzania',
  unknown: 'Brak kontaktu z Web API',
  off: 'Kontrola wylaczona',
};

export const HEALTH_TONE: Record<string, 'good' | 'idle' | 'warn' | 'bad'> = {
  ok: 'good',
  warn: 'warn',
  bad: 'bad',
  unknown: 'idle',
  off: 'idle',
};

/** Kolor kropki przy statusie, klasa CSS, nie inline style. */
export const STATE_TONE: Record<string, 'good' | 'idle' | 'warn' | 'bad'> = {
  starting: 'idle',
  preparing: 'idle',
  playing: 'good',
  break: 'idle',
  quiet_hours: 'idle',
  outside_hours: 'idle',
  daily_limit: 'idle',
  paused_manual: 'warn',
  yielding_device: 'warn',
  error: 'bad',
  stopped: 'bad',
};
