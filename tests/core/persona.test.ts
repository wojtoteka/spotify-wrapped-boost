/**
 * Testy person urzadzen.
 *
 * Katalog person jest danymi, a nie kodem, wiec latwo o literowke przy
 * dopisywaniu kolejnego sprzetu (waga zero, glosnosc 1.5, godzina 25).
 * Pierwsza grupa testow pilnuje wlasnie danych, druga - tego, ze mnozniki
 * nigdy nie wypychaja wyniku poza sensowny zakres.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEVICE_PERSONAS,
  type DevicePersona,
  personaSessionMinutes,
  personaShouldSeek,
  personaShouldSkip,
  personaVolume,
  pickPersona,
} from '../../src/core/persona.js';
import { atLocalTime } from '../helpers/stubs.js';

/** Persona z katalogu po nazwie; brak oznacza, ze test opisuje nieistniejacy sprzet. */
function personaByName(name: string): DevicePersona {
  const found = DEVICE_PERSONAS.find((entry) => entry.name === name);
  if (!found) throw new Error(`Brak persony "${name}" w katalogu`);
  return found;
}

describe('katalog person', () => {
  it('nie jest pusty i ma unikalne nazwy', () => {
    assert.ok(DEVICE_PERSONAS.length > 0);
    const nazwy = new Set(DEVICE_PERSONAS.map((persona) => persona.name));
    assert.equal(nazwy.size, DEVICE_PERSONAS.length);
  });

  it('kazda persona ma sensowne wartosci', () => {
    for (const persona of DEVICE_PERSONAS) {
      assert.ok(persona.weight > 0, `${persona.name}: waga musi byc dodatnia`);
      assert.ok(persona.sessionScale > 0, `${persona.name}: mnoznik sesji musi byc dodatni`);
      assert.ok(persona.skipScale >= 0, `${persona.name}: mnoznik pomijania nie moze byc ujemny`);
      assert.ok(
        persona.seekChance >= 0 && persona.seekChance <= 1,
        `${persona.name}: szansa przewijania poza 0-1`,
      );

      const [low, high] = persona.volumeRange;
      assert.ok(low >= 0 && high <= 1, `${persona.name}: glosnosc poza 0-1`);
      assert.ok(low < high, `${persona.name}: dolna granica glosnosci nie jest nizsza od gornej`);

      for (const hour of persona.preferredHours) {
        assert.ok(
          Number.isInteger(hour) && hour >= 0 && hour <= 23,
          `${persona.name}: godzina ${hour} poza doba`,
        );
      }
    }
  });
});

describe('pickPersona', () => {
  it('zwraca persone z katalogu', () => {
    for (let i = 0; i < 200; i++) {
      assert.ok(DEVICE_PERSONAS.includes(pickPersona()));
    }
  });

  it('czesciej wybiera sprzet pasujacy do pory dnia', () => {
    const policz = (hour: number, nazwa: string): number => {
      const when = atLocalTime(hour);
      let hits = 0;
      for (let i = 0; i < 3_000; i++) if (pickPersona(when).name === nazwa) hits += 1;
      return hits;
    };

    // telewizor to sprzet wieczorny (19-23), o osmej rano nie ma swojej premii
    const rano = policz(8, 'Samsung TV');
    const wieczorem = policz(20, 'Samsung TV');

    assert.ok(
      wieczorem > rano * 1.5,
      `telewizor: rano ${rano}, wieczorem ${wieczorem} - premia za pore dnia nie zadzialala`,
    );
  });
});

describe('personaSessionMinutes', () => {
  const buds = personaByName('Galaxy Buds2 Pro');
  const tv = personaByName('Samsung TV');

  it('skaluje przedzial mnoznikiem sprzetu', () => {
    for (let i = 0; i < 500; i++) {
      const krotkie = personaSessionMinutes(buds, 35, 110);
      const dlugie = personaSessionMinutes(tv, 35, 110);

      assert.ok(krotkie >= Math.round(35 * buds.sessionScale), `za krotko: ${krotkie}`);
      assert.ok(krotkie <= Math.round(110 * buds.sessionScale), `za dlugo: ${krotkie}`);
      assert.ok(dlugie >= Math.round(35 * tv.sessionScale), `za krotko: ${dlugie}`);
      assert.ok(dlugie <= Math.round(110 * tv.sessionScale), `za dlugo: ${dlugie}`);
    }
  });

  it('nigdy nie schodzi ponizej jednej minuty', () => {
    const mikroskopijna = { ...tv, sessionScale: 0.001 };
    for (let i = 0; i < 100; i++) {
      assert.ok(personaSessionMinutes(mikroskopijna, 1, 2) >= 1);
    }
  });

  it('odwrocony przedzial nie wywraca losowania', () => {
    const wynik = personaSessionMinutes(tv, 100, 10);
    assert.ok(Number.isInteger(wynik) && wynik > 0);
  });
});

describe('personaShouldSkip', () => {
  const s23 = personaByName('Galaxy S23');
  const sony = personaByName('Sony WH-1000XM4');

  it('sprzet mobilny pomija czesciej niz sluchawki do skupienia', () => {
    let mobilne = 0;
    let skupione = 0;
    for (let i = 0; i < 3_000; i++) {
      if (personaShouldSkip(s23, 0.12)) mobilne += 1;
      if (personaShouldSkip(sony, 0.12)) skupione += 1;
    }

    assert.ok(mobilne > skupione * 2, `mobilne ${mobilne}, skupione ${skupione}`);
  });

  it('nawet skrajna konfiguracja nie pomija zawsze', () => {
    let niepominietych = 0;
    for (let i = 0; i < 2_000; i++) if (!personaShouldSkip(s23, 1)) niepominietych += 1;

    // przy suficie 0.9 statystycznie zostaje ok. 200 utworow bez pominiecia
    assert.ok(niepominietych > 50, `bez pominiecia tylko ${niepominietych} razy`);
  });

  it('zerowa szansa bazowa wylacza pomijanie', () => {
    for (let i = 0; i < 500; i++) assert.equal(personaShouldSkip(s23, 0), false);
  });
});

describe('personaShouldSeek i personaVolume', () => {
  it('przewijanie trzyma sie szansy zapisanej w personie', () => {
    for (const persona of DEVICE_PERSONAS) {
      let hits = 0;
      for (let i = 0; i < 2_000; i++) if (personaShouldSeek(persona)) hits += 1;
      // szerokie widelki, chodzi o wylapanie oczywistej pomylki, nie o istotnosc
      assert.ok(
        hits < 2_000 * (persona.seekChance + 0.05),
        `${persona.name}: przewijanie ${hits} razy przy szansie ${persona.seekChance}`,
      );
    }
  });

  it('glosnosc miesci sie w zakresie sprzetu i ma dwa miejsca po przecinku', () => {
    for (const persona of DEVICE_PERSONAS) {
      const [low, high] = persona.volumeRange;
      for (let i = 0; i < 200; i++) {
        const volume = personaVolume(persona);
        assert.ok(volume >= low - 0.005 && volume <= high, `${persona.name}: ${volume}`);
        assert.equal(Number(volume.toFixed(2)), volume);
      }
    }
  });
});
