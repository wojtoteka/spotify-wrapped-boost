/**
 * Testy losowania playlist.
 *
 * Sedno: blokada powtorzen nie moze doprowadzic do sytuacji, w ktorej nie ma
 * czego wylosowac. Kazdy przypadek brzegowy (jedna playlista, okno szersze
 * niz pula, zmiana konfiguracji w trakcie pracy) musi konczyc sie playlista,
 * a nie wyjatkiem w petli glownej.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PickerError, PlaylistPicker } from '../../src/core/picker.js';
import { fakePlaylist } from '../helpers/stubs.js';

const three = [
  fakePlaylist('aaaaaaaaaaaaaaaa', 0.5, 'Rano'),
  fakePlaylist('bbbbbbbbbbbbbbbb', 0.3, 'Praca'),
  fakePlaylist('cccccccccccccccc', 0.2, 'Wieczor'),
];

describe('PlaylistPicker, budowa puli', () => {
  it('odmawia pracy bez playlist', () => {
    assert.throws(() => new PlaylistPicker([], 1), PickerError);
  });

  it('odmawia pracy, gdy wszystkie wagi sa zerowe', () => {
    const wylaczone = [fakePlaylist('aaaaaaaaaaaaaaaa', 0), fakePlaylist('bbbbbbbbbbbbbbbb', 0)];
    assert.throws(() => new PlaylistPicker(wylaczone, 1), /Brak aktywnych playlist/);
  });

  it('pomija wylaczone pozycje w losowaniu', () => {
    const picker = new PlaylistPicker([...three, fakePlaylist('dddddddddddddddd', 0)], 0);
    for (let i = 0; i < 300; i++) {
      assert.notEqual(picker.pick([]).id, 'dddddddddddddddd');
    }
  });
});

describe('PlaylistPicker, okno bez powtorzen', () => {
  it('przycina okno tak, by zawsze zostal wybor', () => {
    assert.equal(new PlaylistPicker(three, 10).effectiveWindow, 2);
    assert.equal(new PlaylistPicker(three, 1).effectiveWindow, 1);
    assert.equal(new PlaylistPicker(three, 0).effectiveWindow, 0);
    assert.equal(new PlaylistPicker(three.slice(0, 1), 5).effectiveWindow, 0);
  });

  it('nie gra tego samego dwa razy pod rzad', () => {
    const picker = new PlaylistPicker(three, 1);
    for (let i = 0; i < 500; i++) {
      assert.notEqual(picker.pick(['aaaaaaaaaaaaaaaa']).id, 'aaaaaaaaaaaaaaaa');
    }
  });

  it('przy oknie dwa omija dwie ostatnie pozycje', () => {
    const picker = new PlaylistPicker(three, 2);
    for (let i = 0; i < 200; i++) {
      assert.equal(picker.pick(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']).id, 'cccccccccccccccc');
    }
  });

  it('patrzy tylko na tyle ostatnich pozycji, ile wynosi okno', () => {
    const picker = new PlaylistPicker(three, 1);
    const historia = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc'];
    const wyniki = new Set<string>();
    for (let i = 0; i < 500; i++) wyniki.add(picker.pick(historia).id);

    // starsze wpisy sa poza oknem, wiec wracaja do gry
    assert.deepEqual([...wyniki].sort(), ['bbbbbbbbbbbbbbbb', 'cccccccccccccccc']);
  });

  it('okno zero pozwala powtorzyc te sama playliste', () => {
    const picker = new PlaylistPicker(three, 0);
    const wyniki = new Set<string>();
    for (let i = 0; i < 500; i++) wyniki.add(picker.pick(['aaaaaaaaaaaaaaaa']).id);
    assert.ok(wyniki.has('aaaaaaaaaaaaaaaa'), 'bez okna powtorka jest dozwolona');
  });

  it('jedyna playlista w puli wraca mimo blokady', () => {
    const picker = new PlaylistPicker([fakePlaylist('aaaaaaaaaaaaaaaa', 1)], 3);
    assert.equal(picker.pick(['aaaaaaaaaaaaaaaa']).id, 'aaaaaaaaaaaaaaaa');
  });

  it('okno szersze niz pula nie zaglodzi losowania', () => {
    // sytuacja z zycia: NO_REPEAT_WINDOW=10 przy trzech playlistach, a w historii
    // siedza identyfikatory pokrywajace cala aktualna pule
    const picker = new PlaylistPicker(three, 10);
    const historia = ['cccccccccccccccc', 'bbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaa'];

    for (let i = 0; i < 200; i++) {
      const wybor = picker.pick(historia);
      // przyciete okno blokuje dwie najswiezsze pozycje, ale zawsze cos zostaje
      assert.equal(wybor.id, 'aaaaaaaaaaaaaaaa');
    }
  });

  it('pusta historia nie blokuje niczego', () => {
    const picker = new PlaylistPicker(three, 2);
    const wyniki = new Set<string>();
    for (let i = 0; i < 1_000; i++) wyniki.add(picker.pick([]).id);
    assert.equal(wyniki.size, 3);
  });
});

describe('PlaylistPicker.describe', () => {
  it('wypisuje nazwy z realnym udzialem procentowym', () => {
    const opis = new PlaylistPicker(three, 1).describe();
    assert.match(opis, /Rano, 50\.00%/);
    assert.match(opis, /Praca, 30\.00%/);
    assert.match(opis, /Wieczor, 20\.00%/);
  });

  it('nie pokazuje playlist wylaczonych', () => {
    const opis = new PlaylistPicker(
      [...three, fakePlaylist('dddddddddddddddd', 0, 'Wylaczona')],
      1,
    ).describe();
    assert.equal(opis.includes('Wylaczona'), false);
  });
});
