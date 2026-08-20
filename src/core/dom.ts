/**
 * Warstwa odporna na zmiany layoutu Spotify.
 *
 * Kazdy element opisany jest lista selektorow-kandydatow. Te funkcje probuja
 * ich po kolei i zwracaja pierwszy, ktory faktycznie jest widoczny na stronie.
 * Dzieki temu drobna przebudowa UI po stronie Spotify nie wywala calego programu.
 */
import type { Locator, Page } from 'playwright-core';
import { randomInt } from '../util/random.js';
import { sleep } from '../util/time.js';

/**
 * Zwraca pierwszy widoczny element pasujacy do ktoregokolwiek z selektorow.
 * `null`, jesli w zadanym czasie nie pojawil sie zaden.
 */
export async function firstVisible(
  page: Page,
  selectors: readonly string[],
  timeoutMs = 10_000,
): Promise<Locator | null> {
  const deadline = Date.now() + timeoutMs;

  // pierwszy obieg jest natychmiastowy, kolejne czekaja — dzieki temu
  // element juz obecny w DOM zwracamy bez zadnego opoznienia
  do {
    for (const selector of selectors) {
      try {
        const locator = page.locator(selector).first();
        if (await locator.isVisible({ timeout: 250 })) return locator;
      } catch {
        // niepoprawny selektor lub zmiana nawigacji w trakcie — probujemy dalej
      }
    }
    if (Date.now() >= deadline) break;
    await sleep(400);
  } while (Date.now() < deadline);

  return null;
}

/** Czy ktorykolwiek z selektorow jest widoczny (bez dlugiego czekania). */
export async function isAnyVisible(
  page: Page,
  selectors: readonly string[],
  timeoutMs = 3_000,
): Promise<boolean> {
  return (await firstVisible(page, selectors, timeoutMs)) !== null;
}

/**
 * Klika pierwszy widoczny element z listy. Zwraca false, gdy nic nie znaleziono —
 * wywolujacy decyduje, czy to blad, czy sytuacja dopuszczalna.
 */
export async function clickFirst(
  page: Page,
  selectors: readonly string[],
  timeoutMs = 10_000,
): Promise<boolean> {
  const locator = await firstVisible(page, selectors, timeoutMs);
  if (!locator) return false;

  try {
    await locator.click({ timeout: 5_000 });
    return true;
  } catch {
    // element mogl zniknac miedzy sprawdzeniem widocznosci a klinieciem;
    // druga proba z wymuszeniem zwykle konczy sie sukcesem
    try {
      await locator.click({ timeout: 3_000, force: true });
      return true;
    } catch {
      return false;
    }
  }
}

/** Wpisuje tekst znak po znaku z losowym opoznieniem — jak czlowiek. */
export async function typeHumanLike(locator: Locator, value: string): Promise<void> {
  await locator.click({ timeout: 5_000 });
  await locator.fill('');
  for (const char of value) {
    await locator.press(char === ' ' ? 'Space' : char, { delay: randomInt(45, 165) });
  }
}

/** Odczyt tekstu pierwszego widocznego elementu; `null`, gdy brak. */
export async function readText(
  page: Page,
  selectors: readonly string[],
  timeoutMs = 3_000,
): Promise<string | null> {
  const locator = await firstVisible(page, selectors, timeoutMs);
  if (!locator) return null;

  try {
    const text = await locator.innerText({ timeout: 3_000 });
    return text.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Odczyt atrybutu aria-checked — Spotify oznacza nim stan przyciskow
 * shuffle i repeat. Zwraca 'true' | 'false' | 'mixed' | null.
 */
export async function readAriaChecked(locator: Locator): Promise<string | null> {
  try {
    return await locator.getAttribute('aria-checked', { timeout: 3_000 });
  } catch {
    return null;
  }
}

/** Krotka, losowa pauza imitujaca czas reakcji czlowieka. */
export async function humanDelay(minMs = 400, maxMs = 1_800): Promise<void> {
  await sleep(randomInt(minMs, maxMs));
}
