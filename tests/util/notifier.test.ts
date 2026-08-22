/**
 * Testy powiadomien webhook.
 *
 * Powiadomienia sa jedynym oknem na program pracujacy na VPS, ale nie moga
 * kosztowac ani odtwarzania, ani spokoju: awaria w petli ma zostac wyciszona,
 * a blad wysylki nigdy nie moze wyleciec na zewnatrz. Testy sprawdzaja
 * wlasnie te dwie obietnice, plus ksztalt tego, co idzie na Discorda.
 *
 * `fetch` jest podmieniony atrapa - zaden test nie wychodzi do sieci.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import {
  NullNotifier,
  WebhookNotifier,
  createNotifier,
  type Notification,
  type NotifierOptions,
} from '../../src/util/notifier.js';
import { fakeEnv, keepEventLoopAwake, stubLogger } from '../helpers/stubs.js';

keepEventLoopAwake();

const DISCORD_URL = 'https://discord.com/api/webhooks/123/abc';

/** Domyslna konfiguracja wysylki; testy zmieniaja tylko to, co badaja. */
function options(overrides: Partial<NotifierOptions> = {}): NotifierOptions {
  return {
    url: DISCORD_URL,
    discordUserId: '',
    minLevel: 'info',
    pingLevel: 'warn',
    cooldownMinutes: 0,
    username: 'spotify-wrapped-boost',
    format: 'auto',
    ...overrides,
  };
}

function notification(overrides: Partial<Notification> = {}): Notification {
  return {
    level: 'warn',
    kind: 'test',
    title: 'Cos sie stalo',
    message: 'Tresc wiadomosci',
    ...overrides,
  };
}

interface Wyslane {
  url: string;
  body: Record<string, unknown>;
}

/**
 * Podmienia globalny fetch i zbiera to, co program probowal wyslac.
 * `status` pozwala udawac odpowiedzi inne niz 204.
 */
function przechwycFetch(t: TestContext, status = 204): Wyslane[] {
  const wyslane: Wyslane[] = [];

  t.mock.method(globalThis, 'fetch', async (url: unknown, init: unknown) => {
    const request = init as { body?: string };
    wyslane.push({
      url: String(url),
      body: JSON.parse(request.body ?? '{}') as Record<string, unknown>,
    });
    return new Response(null, { status });
  });

  return wyslane;
}

describe('NullNotifier', () => {
  it('nie robi nic i nie rzuca', async () => {
    const notifier = new NullNotifier();
    assert.equal(notifier.enabled, false);
    notifier.notify();
    await notifier.flush();
  });
});

describe('createNotifier', () => {
  it('bez WEBHOOK_ENABLED oddaje wersje pusta', () => {
    const notifier = createNotifier(fakeEnv({ WEBHOOK_ENABLED: false }), stubLogger());
    assert.equal(notifier.enabled, false);
  });

  it('wlaczony webhook bez adresu tez jest pusty', () => {
    const notifier = createNotifier(
      fakeEnv({ WEBHOOK_ENABLED: true, WEBHOOK_URL: '' }),
      stubLogger(),
    );
    assert.equal(notifier.enabled, false);
  });

  it('komplet ustawien daje dzialajacy webhook', () => {
    const notifier = createNotifier(
      fakeEnv({
        WEBHOOK_ENABLED: true,
        WEBHOOK_URL: DISCORD_URL,
        WEBHOOK_MIN_LEVEL: 'warn',
        WEBHOOK_PING_LEVEL: 'error',
        WEBHOOK_COOLDOWN_MINUTES: 10,
        WEBHOOK_USERNAME: 'worker',
        WEBHOOK_FORMAT: 'auto',
        DISCORD_USER_ID: '',
      }),
      stubLogger(),
    );
    assert.equal(notifier.enabled, true);
  });
});

describe('WebhookNotifier, co w ogole leci', () => {
  it('wysyla wiadomosc na podany adres', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(options(), stubLogger());

    notifier.notify(notification());
    await notifier.flush();

    assert.equal(wyslane.length, 1);
    assert.equal(wyslane[0]?.url, DISCORD_URL);
  });

  it('milczy ponizej progu WEBHOOK_MIN_LEVEL', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(options({ minLevel: 'warn' }), stubLogger());

    notifier.notify(notification({ level: 'info', kind: 'drobiazg' }));
    await notifier.flush();
    assert.equal(wyslane.length, 0);

    notifier.notify(notification({ level: 'error', kind: 'awaria' }));
    await notifier.flush();
    assert.equal(wyslane.length, 1);
  });

  it('notify nigdy nie czeka na siec', (t) => {
    przechwycFetch(t);
    const notifier = new WebhookNotifier(options(), stubLogger());

    const przed = Date.now();
    notifier.notify(notification());
    assert.ok(Date.now() - przed < 20, 'notify wrocilo natychmiast');
  });

  it('blad sieci nie wychodzi na zewnatrz', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => {
      throw new Error('siec padla');
    });

    const log = stubLogger();
    const notifier = new WebhookNotifier(options(), log);

    notifier.notify(notification({ kind: 'siec' }));
    // po pierwszej nieudanej probie kod czeka sekunde przed kolejna; nie ma
    // sensu przesiadywac tu az do konca, wazne ze nikt nie zobaczyl wyjatku
    await notifier.flush(50);
  });

  it('odrzucenie przez serwer konczy sie wpisem w logu, bez ponawiania', async (t) => {
    const wyslane = przechwycFetch(t, 404);
    const log = stubLogger();
    const notifier = new WebhookNotifier(options(), log);

    notifier.notify(notification({ kind: 'zly-adres' }));
    await notifier.flush();

    assert.equal(wyslane.length, 1, '4xx poza 429 nie ma sensu ponawiac');
    assert.ok(log.has('Webhook odrzucony (HTTP 404)'));
  });

  it('limit Discorda konczy sie ponowieniem', async (t) => {
    let proby = 0;

    t.mock.method(globalThis, 'fetch', async () => {
      proby += 1;
      if (proby === 1) {
        return new Response('{}', { status: 429, headers: { 'retry-after': '0.01' } });
      }
      return new Response(null, { status: 204 });
    });

    const notifier = new WebhookNotifier(options(), stubLogger());
    notifier.notify(notification({ kind: 'limit' }));
    await notifier.flush(2_000);

    assert.equal(proby, 2);
  });
});

describe('WebhookNotifier, wyciszanie powtorek', () => {
  it('to samo zdarzenie w petli leci tylko raz', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(options({ cooldownMinutes: 10 }), stubLogger());

    for (let i = 0; i < 5; i++) notifier.notify(notification({ kind: 'awaria-przegladarki' }));
    await notifier.flush();

    assert.equal(wyslane.length, 1);
  });

  it('rozne rodzaje zdarzen nie zaglusza sie nawzajem', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(options({ cooldownMinutes: 10 }), stubLogger());

    notifier.notify(notification({ kind: 'awaria' }));
    notifier.notify(notification({ kind: 'kod-otp' }));
    notifier.notify(notification({ kind: 'awaria' }));
    await notifier.flush();

    assert.equal(wyslane.length, 2);
  });

  it('zerowy cooldown wylacza wyciszanie', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(options({ cooldownMinutes: 0 }), stubLogger());

    for (let i = 0; i < 3; i++) notifier.notify(notification({ kind: 'to-samo' }));
    await notifier.flush();

    assert.equal(wyslane.length, 3);
  });
});

describe('WebhookNotifier, ksztalt wiadomosci', () => {
  it('do Discorda idzie embed z tytulem, trescia i polami', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(options({ username: 'worker' }), stubLogger());

    notifier.notify(
      notification({
        level: 'error',
        title: 'Sesja Spotify wygasla',
        message: 'Wymagane ponowne logowanie',
        fields: { playlista: 'Rano', minuty: 42 },
      }),
    );
    await notifier.flush();

    const body = wyslane[0]?.body as {
      username: string;
      embeds: Array<{ title: string; description: string; fields?: Array<{ name: string }> }>;
    };

    assert.equal(body.username, 'worker');
    assert.equal(body.embeds.length, 1);
    assert.match(body.embeds[0]?.title ?? '', /Sesja Spotify wygasla/);
    assert.match(body.embeds[0]?.description ?? '', /Wymagane ponowne logowanie/);
    assert.deepEqual(
      (body.embeds[0]?.fields ?? []).map((field) => field.name),
      ['playlista', 'minuty'],
    );
  });

  it('bez ustawionego uzytkownika nikt nie dostaje pingu', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(options({ discordUserId: '' }), stubLogger());

    notifier.notify(notification({ level: 'error' }));
    await notifier.flush();

    const body = wyslane[0]?.body as { content?: string; allowed_mentions: { parse: string[] } };
    assert.equal(body.content, undefined);
    assert.deepEqual(body.allowed_mentions.parse, []);
  });

  it('ping leci dopiero od progu pingLevel', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(
      options({ discordUserId: '284567891234567890', pingLevel: 'error' }),
      stubLogger(),
    );

    notifier.notify(notification({ level: 'warn', kind: 'ostrzezenie' }));
    notifier.notify(notification({ level: 'error', kind: 'awaria' }));
    await notifier.flush();

    const ostrzezenie = wyslane[0]?.body as { content?: string };
    const awaria = wyslane[1]?.body as {
      content?: string;
      allowed_mentions: { users?: string[] };
    };

    assert.equal(ostrzezenie.content, undefined);
    assert.equal(awaria.content, '<@284567891234567890>');
    assert.deepEqual(awaria.allowed_mentions.users, ['284567891234567890']);
  });

  it('format json wysyla plaski obiekt zamiast embeda', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(options({ format: 'json' }), stubLogger());

    notifier.notify(notification({ kind: 'stan', fields: { minuty: 10 } }));
    await notifier.flush();

    const body = wyslane[0]?.body as Record<string, unknown>;
    assert.equal(body.embeds, undefined);
    assert.equal(body.kind, 'stan');
    assert.equal(body.level, 'warn');
    assert.deepEqual(body.fields, { minuty: 10 });
    assert.equal(body.pid, process.pid);
  });

  it('obcy adres bez wymuszonego formatu tez dostaje plaski JSON', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(
      options({ url: 'https://przyklad.pl/hook', format: 'auto' }),
      stubLogger(),
    );

    notifier.notify(notification());
    await notifier.flush();

    assert.equal((wyslane[0]?.body as Record<string, unknown>).embeds, undefined);
  });

  it('format discord wymusza embed nawet na obcym adresie', async (t) => {
    const wyslane = przechwycFetch(t);
    const notifier = new WebhookNotifier(
      options({ url: 'https://przyklad.pl/hook', format: 'discord' }),
      stubLogger(),
    );

    notifier.notify(notification());
    await notifier.flush();

    assert.ok(Array.isArray((wyslane[0]?.body as Record<string, unknown>).embeds));
  });
});
