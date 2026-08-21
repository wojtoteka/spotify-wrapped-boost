/**
 * Powiadomienia webhook, czyli "co sie stalo, gdy nikt nie patrzyl".
 *
 * Program dziala 24/7 na VPS, wiec jedyne miejsce, w ktorym widac jego klopoty,
 * to plik logu, do ktorego nikt normalnie nie zaglada. Ten modul wypycha
 * najwazniejsze zdarzenia (bledy, wygasla sesja Spotify, prosba o kod z e-maila)
 * na webhook Discorda, opcjonalnie oznaczajac konkretnego uzytkownika.
 *
 * Trzy zasady, ktore ksztaltuja ten kod:
 *   1. zaden problem z webhookiem nie moze zatrzymac odtwarzania, wiec wysylka
 *      idzie w tle, a wszystkie bledy koncza sie wpisem w logu,
 *   2. wiadomosci ida po kolei (jeden lancuch obietnic), bo Discord ma limity
 *      i rownolegle strzaly konczylyby sie odpowiedzia 429,
 *   3. to samo zdarzenie powtarzane w petli musi milczec, inaczej awaria
 *      przegladarki zasypalaby kanal setka identycznych wiadomosci.
 */
import type { Env } from '../config/env.js';
import type { Logger } from './logger.js';
import { MINUTE } from './time.js';

export type NotifyLevel = 'info' | 'warn' | 'error';

const LEVEL_RANK: Record<NotifyLevel, number> = { info: 10, warn: 20, error: 30 };

/** Kolor paska embeda w Discordzie. */
const LEVEL_COLOR: Record<NotifyLevel, number> = {
  info: 0x1db954, // zielen Spotify
  warn: 0xfaa61a,
  error: 0xed4245,
};

const LEVEL_ICON: Record<NotifyLevel, string> = { info: '🎵', warn: '⚠️', error: '🔴' };

/** Pojedyncze powiadomienie. */
export interface Notification {
  level: NotifyLevel;
  /** Identyfikator rodzaju zdarzenia, po nim dziala wyciszanie powtorek. */
  kind: string;
  title: string;
  message: string;
  /** Dodatkowe pary klucz-wartosc pokazywane w embedzie. */
  fields?: Record<string, string | number>;
}

export interface Notifier {
  /**
   * Zglasza zdarzenie. Wraca natychmiast, wysylka idzie w tle.
   * Nigdy nie rzuca wyjatkiem.
   */
  notify(notification: Notification): void;
  /** Czeka na dokonczenie zaleglych wysylek (przy zamykaniu procesu). */
  flush(timeoutMs?: number): Promise<void>;
  readonly enabled: boolean;
}

/** Wersja pusta, gdy WEBHOOK_ENABLED=false. */
export class NullNotifier implements Notifier {
  readonly enabled = false;
  notify(): void {}
  async flush(): Promise<void> {}
}

export interface NotifierOptions {
  url: string;
  /** Id uzytkownika Discorda do oznaczenia; puste = bez pingu. */
  discordUserId: string;
  /** Ponizej tego poziomu nic nie leci na webhook. */
  minLevel: NotifyLevel;
  /** Od tego poziomu w gore doklejany jest ping uzytkownika. */
  pingLevel: NotifyLevel;
  /** Ile minut ciszy po wyslaniu zdarzenia danego rodzaju. */
  cooldownMinutes: number;
  /** Nazwa nadawcy pokazywana w Discordzie. */
  username: string;
  /** 'auto' rozpoznaje Discorda po adresie, 'json' wysyla surowy obiekt. */
  format: 'auto' | 'discord' | 'json';
}

/** Ile razy sprobowac wyslac jedna wiadomosc, zanim odpuscimy. */
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 10_000;

interface Suppression {
  lastSentAt: number;
  skipped: number;
}

export class WebhookNotifier implements Notifier {
  readonly enabled = true;

  /** Lancuch obietnic wymuszajacy wysylke jedna po drugiej. */
  private queue: Promise<void> = Promise.resolve();
  private pending = 0;
  private readonly suppressed = new Map<string, Suppression>();

  constructor(
    private readonly options: NotifierOptions,
    private readonly log: Logger,
  ) {}

  notify(notification: Notification): void {
    if (LEVEL_RANK[notification.level] < LEVEL_RANK[this.options.minLevel]) return;

    const skipped = this.consumeCooldown(notification);
    if (skipped === null) return; // w trakcie ciszy, wiadomosc przepada

    this.pending += 1;
    this.queue = this.queue
      .then(() => this.deliver(notification, skipped))
      .catch((err: unknown) => {
        // wysylka powiadomienia nie ma prawa przewrocic programu
        this.log.warn('Nieoczekiwany blad wysylki webhooka', err);
      })
      .finally(() => {
        this.pending -= 1;
      });
  }

  async flush(timeoutMs = 5_000): Promise<void> {
    if (this.pending === 0) return;
    await Promise.race([
      this.queue,
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  }

  /**
   * Wyciszanie powtorek.
   * Zwraca liczbe zdarzen pominietych od poprzedniej wysylki tego rodzaju
   * albo `null`, gdy biezace zdarzenie tez ma zostac pominiete.
   */
  private consumeCooldown(notification: Notification): number | null {
    const cooldownMs = this.options.cooldownMinutes * MINUTE;
    if (cooldownMs <= 0) return 0;

    const now = Date.now();
    const entry = this.suppressed.get(notification.kind);

    if (entry && now - entry.lastSentAt < cooldownMs) {
      entry.skipped += 1;
      return null;
    }

    const skipped = entry?.skipped ?? 0;
    this.suppressed.set(notification.kind, { lastSentAt: now, skipped: 0 });
    return skipped;
  }

  private isDiscord(): boolean {
    if (this.options.format === 'discord') return true;
    if (this.options.format === 'json') return false;
    return /discord(app)?\.com\/api\/webhooks\//i.test(this.options.url);
  }

  private buildBody(notification: Notification, skipped: number): unknown {
    const ping =
      this.options.discordUserId &&
      LEVEL_RANK[notification.level] >= LEVEL_RANK[this.options.pingLevel]
        ? `<@${this.options.discordUserId}>`
        : '';

    const tail =
      skipped > 0
        ? `\n\n_W miedzyczasie pominieto ${skipped} podobnych zgloszen (wyciszanie powtorek)._`
        : '';

    if (!this.isDiscord()) {
      return {
        level: notification.level,
        kind: notification.kind,
        title: notification.title,
        message: notification.message,
        fields: notification.fields ?? {},
        skippedSinceLast: skipped,
        discordUserId: this.options.discordUserId || null,
        pid: process.pid,
        timestamp: new Date().toISOString(),
      };
    }

    const fields = Object.entries(notification.fields ?? {}).map(([name, value]) => ({
      name: name.slice(0, 256),
      value: String(value).slice(0, 1024) || '-',
      inline: true,
    }));

    return {
      username: this.options.username.slice(0, 80),
      // domyslnie Discord zamienilby kazde @cos na ping; pozwalamy wylacznie
      // na oznaczenie tego jednego uzytkownika, ktory jest wpisany w .env
      allowed_mentions: this.options.discordUserId
        ? { parse: [], users: [this.options.discordUserId] }
        : { parse: [] },
      content: ping || undefined,
      embeds: [
        {
          title: `[${LEVEL_ICON[notification.level]}] ${notification.title}`.slice(0, 256),
          description: `${notification.message}${tail}`.slice(0, 4000),
          color: LEVEL_COLOR[notification.level],
          timestamp: new Date().toISOString(),
          footer: { text: `spotify-wrapped-boost | ${notification.kind} | PID ${process.pid}` },
          ...(fields.length > 0 ? { fields: fields.slice(0, 25) } : {}),
        },
      ],
    };
  }

  private async deliver(notification: Notification, skipped: number): Promise<void> {
    const body = JSON.stringify(this.buildBody(notification, skipped));

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const response = await fetch(this.options.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        if (response.ok) {
          this.log.debug(`Webhook wyslany: ${notification.kind}`);
          return;
        }

        // 429 to limit Discorda, serwer sam mowi, ile ma potrwac cisza
        if (response.status === 429) {
          const waitMs = await parseRetryAfter(response);
          this.log.debug(`Webhook: limit Discorda, ponawiam za ${Math.round(waitMs / 1000)} s`);
          await delay(waitMs);
          continue;
        }

        // 4xx poza 429 to zwykle bledny adres webhooka, ponawianie nic nie da
        if (response.status < 500) {
          this.log.warn(`Webhook odrzucony (HTTP ${response.status}). Sprawdz WEBHOOK_URL w .env.`);
          return;
        }

        await delay(attempt * 1_000);
      } catch (err) {
        if (attempt === MAX_ATTEMPTS) {
          this.log.warn(`Nie udalo sie wyslac webhooka (${notification.kind})`, err);
          return;
        }
        await delay(attempt * 1_000);
      }
    }

    this.log.warn(`Nie udalo sie wyslac webhooka (${notification.kind}) po ${MAX_ATTEMPTS} probach`);
  }
}

/** Odczytuje czas oczekiwania z odpowiedzi 429, z rozsadnym ograniczeniem. */
async function parseRetryAfter(response: Response): Promise<number> {
  const header = Number(response.headers.get('retry-after'));
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1_000, 30_000);

  try {
    const payload = (await response.json()) as { retry_after?: number };
    if (typeof payload.retry_after === 'number' && payload.retry_after > 0) {
      return Math.min(payload.retry_after * 1_000, 30_000);
    }
  } catch {
    // brak czytelnego ciala odpowiedzi, bierzemy wartosc zachowawcza
  }
  return 2_000;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/** Wybiera implementacje na podstawie konfiguracji z .env. */
export function createNotifier(env: Env, log: Logger): Notifier {
  if (!env.WEBHOOK_ENABLED || !env.WEBHOOK_URL) return new NullNotifier();

  return new WebhookNotifier(
    {
      url: env.WEBHOOK_URL,
      discordUserId: env.DISCORD_USER_ID,
      minLevel: env.WEBHOOK_MIN_LEVEL,
      pingLevel: env.WEBHOOK_PING_LEVEL,
      cooldownMinutes: env.WEBHOOK_COOLDOWN_MINUTES,
      username: env.WEBHOOK_USERNAME,
      format: env.WEBHOOK_FORMAT,
    },
    log.child('webhook'),
  );
}
