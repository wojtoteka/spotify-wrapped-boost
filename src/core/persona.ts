/**
 * Persony urzadzen — profile zachowan udajace rozne sprzety.
 *
 * UCZCIWA UWAGA TECHNICZNA:
 * Nazwy urzadzenia w Spotify Connect nie da sie podmienic z poziomu web playera —
 * Spotify zawsze zaraportuje "Web Player (Chrome)". Persona nie klamie wiec
 * Spotify co do sprzetu; ksztaltuje natomiast SPOSOB sluchania, a to wlasnie
 * wzorzec zachowania (dlugosc sesji, czestosc pomijania, przewijanie, pora dnia)
 * jest tym, co odroznia czlowieka od skryptu.
 *
 * Persona jest losowana na sesje, zapisywana w bazie i widoczna w panelu,
 * dzieki czemu historia sluchania wyglada jak zycie kogos, kto raz sluchal
 * na glosniku, raz na sluchawkach, a raz przy komputerze.
 */
import { chance, gaussianInt, pickWeighted, randomFloat } from '../util/random.js';

export interface DevicePersona {
  /** Nazwa pokazywana w panelu i zapisywana w historii. */
  name: string;
  /** Typ sprzetu — wplywa na ikone i grupowanie statystyk. */
  kind: 'speaker' | 'headphones' | 'earbuds' | 'desktop' | 'phone' | 'tv';
  /** Waga losowania persony. */
  weight: number;
  /** Mnoznik dlugosci sesji (1.0 = wartosci z .env bez zmian). */
  sessionScale: number;
  /** Mnoznik szansy na pominiecie utworu. */
  skipScale: number;
  /** Szansa na przewiniecie w obrebie utworu przy cyklu kontrolnym. */
  seekChance: number;
  /** Zakres glosnosci charakterystyczny dla tego sprzetu. */
  volumeRange: [number, number];
  /**
   * Godziny, w ktorych ten sprzet jest uzywany najchetniej (0-23).
   * Pusta lista = sprzet uniwersalny, bez preferencji.
   */
  preferredHours: number[];
}

/**
 * Katalog person. Wagi dobrane tak, by najczesciej wypadal sprzet,
 * ktorego przecietny uzytkownik uzywa na co dzien.
 */
export const DEVICE_PERSONAS: DevicePersona[] = [
  {
    name: 'Galaxy Buds2 Pro',
    kind: 'earbuds',
    weight: 22,
    // sluchawki douszne to muzyka w ruchu — krotsze sesje, duzo przeskakiwania
    sessionScale: 0.75,
    skipScale: 1.6,
    seekChance: 0.1,
    volumeRange: [0.35, 0.65],
    preferredHours: [7, 8, 9, 15, 16, 17, 18],
  },
  {
    name: 'JBL Flip 6',
    kind: 'speaker',
    weight: 20,
    // glosnik gra w tle godzinami i rzadko ktos do niego podchodzi
    sessionScale: 1.35,
    skipScale: 0.5,
    seekChance: 0.03,
    volumeRange: [0.45, 0.8],
    preferredHours: [12, 13, 14, 15, 16, 17, 18, 19, 20],
  },
  {
    name: 'Laptop (Chrome)',
    kind: 'desktop',
    weight: 20,
    sessionScale: 1.1,
    skipScale: 1.0,
    seekChance: 0.08,
    volumeRange: [0.25, 0.55],
    preferredHours: [9, 10, 11, 12, 13, 14, 15, 16, 17, 21, 22],
  },
  {
    name: 'Sony WH-1000XM4',
    kind: 'headphones',
    weight: 14,
    // sluchawki nauszne to sluchanie w skupieniu — dlugo i bez skakania
    sessionScale: 1.45,
    skipScale: 0.4,
    seekChance: 0.04,
    volumeRange: [0.3, 0.6],
    preferredHours: [10, 11, 12, 13, 14, 20, 21, 22, 23],
  },
  {
    name: 'Galaxy S23',
    kind: 'phone',
    weight: 12,
    // telefon w kieszeni: krotkie zrywy, najwiecej pomijania
    sessionScale: 0.6,
    skipScale: 1.9,
    seekChance: 0.14,
    volumeRange: [0.4, 0.75],
    preferredHours: [7, 8, 12, 16, 17, 18, 19],
  },
  {
    name: 'JBL Charge 5',
    kind: 'speaker',
    weight: 7,
    sessionScale: 1.3,
    skipScale: 0.6,
    seekChance: 0.03,
    volumeRange: [0.5, 0.85],
    preferredHours: [17, 18, 19, 20, 21, 22],
  },
  {
    name: 'Samsung TV',
    kind: 'tv',
    weight: 5,
    sessionScale: 1.6,
    skipScale: 0.35,
    seekChance: 0.02,
    volumeRange: [0.4, 0.7],
    preferredHours: [19, 20, 21, 22, 23],
  },
];

/**
 * Losuje persone na najblizsza sesje.
 * Sprzet pasujacy do aktualnej pory dnia dostaje potrojna wage — dzieki temu
 * o 8 rano czesciej wypadna sluchawki niz telewizor, tak jak u czlowieka.
 */
export function pickPersona(now: Date = new Date()): DevicePersona {
  const hour = now.getHours();

  return pickWeighted(DEVICE_PERSONAS, (persona) => {
    const matchesHour =
      persona.preferredHours.length === 0 || persona.preferredHours.includes(hour);
    return matchesHour ? persona.weight * 3 : persona.weight;
  });
}

/** Dlugosc sesji w minutach z uwzglednieniem charakteru sprzetu. */
export function personaSessionMinutes(
  persona: DevicePersona,
  baseMin: number,
  baseMax: number,
): number {
  const min = Math.max(1, Math.round(baseMin * persona.sessionScale));
  const max = Math.max(min, Math.round(baseMax * persona.sessionScale));
  return gaussianInt(min, max);
}

/** Czy w tym cyklu kontrolnym pominac utwor. */
export function personaShouldSkip(persona: DevicePersona, baseChance: number): boolean {
  return chance(Math.min(0.9, baseChance * persona.skipScale));
}

/** Czy w tym cyklu kontrolnym przewinac utwor. */
export function personaShouldSeek(persona: DevicePersona): boolean {
  return chance(persona.seekChance);
}

/** Glosnosc typowa dla tego sprzetu. */
export function personaVolume(persona: DevicePersona): number {
  const [low, high] = persona.volumeRange;
  return Number(randomFloat(low, high).toFixed(2));
}
