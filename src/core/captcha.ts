/**
 * Obejscie reCAPTCHA (v2 "nie jestem robotem") przez usluge CapMonster Cloud.
 *
 * Klucz API bierzesz z https://dash.capmonster.cloud/, wklejasz do .env jako
 * CAPMONSTER_API_KEY i wlaczasz flaga CAPTCHA_BYPASS_ENABLED=true. Gdy funkcja
 * nie znajdzie na stronie widgetu recaptcha, nic nie robi - logowanie idzie
 * dalej normalnym torem.
 */
import type { Page } from 'playwright-core';
import type { Env } from '../config/env.js';
import type { Logger } from '../util/logger.js';
import { sleep } from '../util/time.js';
import { SELECTORS } from './selectors.js';

const API_BASE = 'https://api.capmonster.cloud';
const POLL_INTERVAL_MS = 3_000;
const SOLVE_TIMEOUT_MS = 120_000;

export class CaptchaError extends Error {}

interface CreateTaskResponse {
  errorId: number;
  errorCode?: string;
  errorDescription?: string;
  taskId?: number;
}

interface TaskResultResponse {
  errorId: number;
  errorCode?: string;
  errorDescription?: string;
  status?: 'processing' | 'ready';
  solution?: { gRecaptchaResponse: string };
}

/** Znajduje sitekey widgetu recaptcha widocznego na stronie, jesli taki jest. */
async function findSiteKey(page: Page): Promise<string | null> {
  const div = page.locator('div.g-recaptcha[data-sitekey], #recaptcha[data-sitekey]').first();
  if (await div.count()) {
    const key = await div.getAttribute('data-sitekey').catch(() => null);
    if (key) return key;
  }

  const iframe = page.locator('iframe[src*="recaptcha"]').first();
  if (await iframe.count()) {
    const src = await iframe.getAttribute('src').catch(() => null);
    if (src) {
      const match = /[?&]k=([^&]+)/.exec(src);
      if (match) return decodeURIComponent(match[1]);
    }
  }

  return null;
}

/** Zleca rozwiazanie CapMonster Cloud i czeka na wynik. Zwraca token g-recaptcha-response. */
async function solveViaCapMonster(
  apiKey: string,
  websiteURL: string,
  websiteKey: string,
  log: Logger,
): Promise<string> {
  const createRes = await fetch(`${API_BASE}/createTask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientKey: apiKey,
      task: { type: 'NoCaptchaTaskProxyless', websiteURL, websiteKey },
    }),
  });
  const created = (await createRes.json()) as CreateTaskResponse;

  if (created.errorId || !created.taskId) {
    throw new CaptchaError(
      `CapMonster odrzucil zlecenie: ${created.errorCode ?? created.errorId} ${created.errorDescription ?? ''}`,
    );
  }

  log.info(`CapMonster: zlecenie rozwiazania captcha przyjete (taskId=${created.taskId})`);

  const deadline = Date.now() + SOLVE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);

    const resultRes = await fetch(`${API_BASE}/getTaskResult`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientKey: apiKey, taskId: created.taskId }),
    });
    const result = (await resultRes.json()) as TaskResultResponse;

    if (result.errorId) {
      throw new CaptchaError(
        `CapMonster zglosil blad: ${result.errorCode ?? result.errorId} ${result.errorDescription ?? ''}`,
      );
    }

    if (result.status === 'ready' && result.solution?.gRecaptchaResponse) {
      log.info('CapMonster: captcha rozwiazana');
      return result.solution.gRecaptchaResponse;
    }
  }

  throw new CaptchaError('CapMonster nie zwrocil rozwiazania w wyznaczonym czasie');
}

/**
 * Wstrzykuje token do g-recaptcha-response i wywoluje callback widgetu,
 * tak jak zrobilaby to przegladarka po reczne kliknieciu "nie jestem robotem".
 */
async function injectToken(page: Page, token: string): Promise<void> {
  await page.evaluate((grecaptchaToken) => {
    const doc = (globalThis as Record<string, unknown>).document as unknown as {
      querySelectorAll(selector: string): Iterable<{ style: { display: string }; value: string }>;
    };
    const textareas = doc.querySelectorAll(
      'textarea#g-recaptcha-response, textarea[name="g-recaptcha-response"]',
    );
    for (const el of textareas) {
      el.style.display = '';
      el.value = grecaptchaToken;
    }

    // recaptcha rejestruje wewnetrzny callback w window.___grecaptcha_cfg.clients,
    // trzeba go samemu odpalic, bo sama zmiana textarea niczego nie uruchamia
    const cfg = (globalThis as unknown as { ___grecaptcha_cfg?: { clients?: Record<string, unknown> } })
      .___grecaptcha_cfg;
    const clients = cfg?.clients;
    if (!clients) return;

    const invokeCallbacks = (node: unknown, depth: number): void => {
      if (!node || typeof node !== 'object' || depth > 6) return;
      for (const value of Object.values(node as Record<string, unknown>)) {
        if (typeof value === 'function') {
          try {
            (value as (t: string) => void)(grecaptchaToken);
          } catch {
            // funkcja mogla nie byc wlasciwym callbackiem, probujemy dalej
          }
        } else if (value && typeof value === 'object') {
          invokeCallbacks(value, depth + 1);
        }
      }
    };

    invokeCallbacks(clients, 0);
  }, token);
}

/**
 * Jesli na stronie widoczny jest widget reCAPTCHA, rozwiazuje go przez
 * CapMonster Cloud i wstrzykuje token. Nic nie robi, gdy captcha nie wystapila
 * albo funkcja jest wylaczona w .env (CAPTCHA_BYPASS_ENABLED=false).
 */
export async function bypassCaptchaIfPresent(page: Page, env: Env, log: Logger): Promise<boolean> {
  if (!env.CAPTCHA_BYPASS_ENABLED) return false;

  const present = await page
    .locator(SELECTORS.recaptchaFrame.join(', '))
    .first()
    .isVisible({ timeout: 2_500 })
    .catch(() => false);

  if (!present) return false;

  log.warn('Wykryto reCAPTCHA na formularzu logowania, obchodze przez CapMonster Cloud');

  const siteKey = await findSiteKey(page);
  if (!siteKey) {
    log.warn('Nie udalo sie odczytac sitekey recaptcha, pomijam obejscie');
    return false;
  }

  const token = await solveViaCapMonster(env.CAPMONSTER_API_KEY, page.url(), siteKey, log);
  await injectToken(page, token);
  await sleep(1_000);
  return true;
}
