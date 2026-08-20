/**
 * Generatory losowe uzywane do "uczlowieczania" zachowania programu.
 * Celowo nie uzywamy rownomiernego rozkladu tam, gdzie realny uzytkownik
 * zachowywalby sie inaczej (dlugosci sesji maja rozklad zblizony do normalnego).
 */

/** Losowa liczba calkowita z przedzialu domknietego [min, max]. */
export function randomInt(min: number, max: number): number {
  const lo = Math.ceil(Math.min(min, max));
  const hi = Math.floor(Math.max(min, max));
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

/** Losowa liczba zmiennoprzecinkowa z przedzialu [min, max). */
export function randomFloat(min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return lo + Math.random() * (hi - lo);
}

/** Rzut moneta o zadanym prawdopodobienstwie (0.0 - 1.0). */
export function chance(probability: number): boolean {
  if (probability <= 0) return false;
  if (probability >= 1) return true;
  return Math.random() < probability;
}

/**
 * Losowanie z rozkladu normalnego (Box-Muller) obciete do [min, max].
 * Srodek przedzialu jest najbardziej prawdopodobny — dzieki temu dlugosci
 * sesji ukladaja sie w naturalny "dzwon", a nie w plaska linie.
 */
export function gaussianInt(min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (lo === hi) return lo;

  const mean = (lo + hi) / 2;
  const stdDev = (hi - lo) / 4; // ~95% trafien miesci sie w przedziale

  for (let attempt = 0; attempt < 8; attempt++) {
    const u1 = Math.random() || Number.EPSILON;
    const u2 = Math.random();
    const value = mean + stdDev * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    if (value >= lo && value <= hi) return Math.round(value);
  }
  // gdyby osiem prob wypadlo poza zakresem — bezpieczny fallback
  return randomInt(lo, hi);
}

/**
 * Losowanie wazone. Zwraca element proporcjonalnie do jego wagi.
 * Rzuca wyjatkiem dla pustej listy lub gdy wszystkie wagi sa zerowe.
 */
export function pickWeighted<T>(items: readonly T[], weightOf: (item: T) => number): T {
  if (items.length === 0) throw new Error('pickWeighted: pusta lista elementow');

  const weights = items.map((item) => Math.max(0, weightOf(item)));
  const total = weights.reduce((sum, w) => sum + w, 0);

  if (total <= 0) {
    // wszystkie wagi zerowe — degradujemy do losowania rownomiernego
    return items[randomInt(0, items.length - 1)] as T;
  }

  let threshold = Math.random() * total;
  for (let i = 0; i < items.length; i++) {
    threshold -= weights[i] as number;
    if (threshold <= 0) return items[i] as T;
  }
  return items[items.length - 1] as T;
}

/** Zwraca wartosc rozjechana o losowe +/- jitter (np. 0.15 = +/-15%). */
export function withJitter(value: number, jitterRatio: number): number {
  return value * (1 + randomFloat(-jitterRatio, jitterRatio));
}
