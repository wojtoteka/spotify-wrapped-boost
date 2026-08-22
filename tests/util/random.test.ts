/**
 * Testy generatorow losowych.
 *
 * Losowosci nie da sie sprawdzic pojedynczym wywolaniem, wiec sa tu dwa
 * rodzaje testow: te, ktore podmieniaja `Math.random` i sprawdzaja dokladny
 * wynik, oraz te, ktore krecac tysiacem prob pilnuja granic przedzialu.
 * Progi statystyczne sa celowo szerokie - test ma wylapac zepsuty rozklad,
 * a nie sypac sie raz na sto uruchomien.
 */
import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  chance,
  gaussianInt,
  pickWeighted,
  randomFloat,
  randomInt,
  withJitter,
} from '../../src/util/random.js';

/**
 * Podmienia Math.random na zadana sekwencje wartosci (cyklicznie).
 * Atrapa idzie przez kontekst testu, wiec runner sam ja zdejmuje na koncu -
 * podmieniony na stale generator zepsulby wszystkie kolejne testy w pliku.
 */
function fixedRandom(t: TestContext, ...values: number[]): void {
  let index = 0;
  t.mock.method(Math, 'random', () => {
    const value = values[index % values.length] as number;
    index += 1;
    return value;
  });
}

describe('randomInt', () => {
  it('nie wychodzi poza przedzial domkniety', () => {
    for (let i = 0; i < 2_000; i++) {
      const value = randomInt(3, 7);
      assert.ok(value >= 3 && value <= 7, `poza zakresem: ${value}`);
      assert.equal(Number.isInteger(value), true);
    }
  });

  it('trafia w obie skrajnosci przedzialu', () => {
    const seen = new Set<number>();
    for (let i = 0; i < 2_000; i++) seen.add(randomInt(0, 3));
    assert.deepEqual([...seen].sort(), [0, 1, 2, 3]);
  });

  it('radzi sobie z odwroconymi argumentami i przedzialem jednopunktowym', () => {
    assert.equal(randomInt(5, 5), 5);
    for (let i = 0; i < 100; i++) {
      const value = randomInt(9, 2);
      assert.ok(value >= 2 && value <= 9);
    }
  });

  it('przy Math.random blisko jedynki nie przekracza gornej granicy', (t) => {
    t.mock.method(Math, 'random', () => 0.999_999_999);
    assert.equal(randomInt(1, 10), 10);
  });
});

describe('randomFloat', () => {
  it('trzyma sie przedzialu', () => {
    for (let i = 0; i < 1_000; i++) {
      const value = randomFloat(-2.5, 2.5);
      assert.ok(value >= -2.5 && value < 2.5, `poza zakresem: ${value}`);
    }
  });
});

describe('chance', () => {
  it('zna pewnosc i niemozliwosc', () => {
    assert.equal(chance(0), false);
    assert.equal(chance(-1), false);
    assert.equal(chance(1), true);
    assert.equal(chance(2), true);
  });

  it('dla polowy wypada mniej wiecej po polowie', () => {
    let hits = 0;
    for (let i = 0; i < 2_000; i++) if (chance(0.5)) hits += 1;
    // odchylenie standardowe to ok. 22 trafienia, zakres ponizej to +/- 9 sigma
    assert.ok(hits > 800 && hits < 1_200, `trafien: ${hits}`);
  });
});

describe('gaussianInt', () => {
  it('nigdy nie wychodzi poza przedzial', () => {
    for (let i = 0; i < 3_000; i++) {
      const value = gaussianInt(35, 110);
      assert.ok(value >= 35 && value <= 110, `poza zakresem: ${value}`);
      assert.equal(Number.isInteger(value), true);
    }
  });

  it('skupia wyniki wokol srodka przedzialu', () => {
    const samples: number[] = [];
    for (let i = 0; i < 3_000; i++) samples.push(gaussianInt(0, 100));

    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    assert.ok(Math.abs(mean - 50) < 5, `srednia wypadla na ${mean.toFixed(1)}`);

    // przy rozkladzie rownomiernym w srodkowej polowie ladowaloby ok. 50%
    // probek; dzwon wypycha ten udzial znacznie wyzej (w praktyce ok. 72%)
    const middle = samples.filter((value) => value >= 25 && value <= 75).length;
    assert.ok(middle > samples.length * 0.63, `w srodku bylo tylko ${middle} probek`);
  });

  it('przedzial jednopunktowy zwraca ta jedna wartosc', () => {
    assert.equal(gaussianInt(42, 42), 42);
  });

  it('gdy losowanie uparcie wypada poza zakres, oddaje wynik z fallbacku', (t) => {
    // 0.5 w Box-Mullerze daje cos daleko poza waskim przedzialem, wiec osiem
    // prob przepada i funkcja musi zejsc do rownomiernego randomInt
    fixedRandom(t, 0.000_001, 0.5);
    const value = gaussianInt(10, 12);
    assert.ok(value >= 10 && value <= 12, `poza zakresem: ${value}`);
  });
});

describe('pickWeighted', () => {
  const items = ['a', 'b', 'c'] as const;

  it('odmawia losowania z pustej listy', () => {
    assert.throws(() => pickWeighted([], () => 1), /pusta lista/);
  });

  it('respektuje wagi', () => {
    const counts: Record<string, number> = { a: 0, b: 0, c: 0 };
    const weights: Record<string, number> = { a: 90, b: 5, c: 5 };

    for (let i = 0; i < 3_000; i++) {
      counts[pickWeighted(items, (item) => weights[item] as number)] += 1;
    }

    assert.ok((counts.a as number) > 2_400, `a wypadlo ${counts.a} razy`);
    assert.ok((counts.b as number) > 0 && (counts.c as number) > 0, 'lekkie tez musza wypadac');
  });

  it('nigdy nie wybiera elementu o wadze zero, gdy sa inne', () => {
    const weights: Record<string, number> = { a: 1, b: 0, c: 1 };
    for (let i = 0; i < 1_000; i++) {
      assert.notEqual(pickWeighted(items, (item) => weights[item] as number), 'b');
    }
  });

  it('traktuje wagi ujemne jak zerowe', () => {
    const weights: Record<string, number> = { a: 1, b: -100, c: 1 };
    for (let i = 0; i < 500; i++) {
      assert.notEqual(pickWeighted(items, (item) => weights[item] as number), 'b');
    }
  });

  it('przy samych zerach schodzi do losowania rownomiernego', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1_000; i++) seen.add(pickWeighted(items, () => 0));
    assert.deepEqual([...seen].sort(), ['a', 'b', 'c']);
  });

  it('przy ustalonym losowaniu wybiera przewidywalnie', (t) => {
    t.mock.method(Math, 'random', () => 0.99);
    // 0.99 * suma wag (3) = 2.97, czyli ostatni koszyk
    assert.equal(pickWeighted(items, () => 1), 'c');
  });
});

describe('withJitter', () => {
  it('rozjezdza wartosc o nie wiecej niz zadany procent', () => {
    for (let i = 0; i < 1_000; i++) {
      const value = withJitter(100, 0.15);
      assert.ok(value >= 85 && value <= 115, `poza zakresem: ${value}`);
    }
  });

  it('zerowy jitter nie zmienia niczego', () => {
    assert.equal(withJitter(100, 0), 100);
  });
});
