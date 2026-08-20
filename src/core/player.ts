/**
 * Sterowanie web playerem Spotify.
 *
 * Kluczowa decyzja projektowa: stan odtwarzania sprawdzamy po licznku pozycji
 * w utworze, a nie po etykiecie przycisku play/pause. Etykieta jest tlumaczona
 * na jezyk konta, wiec porownywanie jej do "Pause"/"Play" psulo by sie u kazdego,
 * kto ma polski interfejs. Rosnaca pozycja to jednoznaczny dowod, ze muzyka leci.
 */
import type { Page } from 'playwright-core';
import type { Env } from '../config/env.js';
import type { NowPlaying, Playlist } from '../types.js';
import type { Logger } from '../util/logger.js';
import { randomFloat } from '../util/random.js';
import { sleep } from '../util/time.js';
import {
  clickFirst,
  firstVisible,
  humanDelay,
  readAriaChecked,
  readText,
} from './dom.js';
import { dismissOverlays } from './auth.js';
import { SELECTORS } from './selectors.js';

export class PlaybackError extends Error {}

/** Zamienia "1:23" albo "1:02:03" na sekundy. */
function parseTimecode(value: string | null): number | null {
  if (!value) return null;

  const parts = value.trim().split(':').map((part) => Number.parseInt(part, 10));
  if (parts.some((n) => Number.isNaN(n))) return null;

  if (parts.length === 2) return (parts[0] as number) * 60 + (parts[1] as number);
  if (parts.length === 3) {
    return (parts[0] as number) * 3600 + (parts[1] as number) * 60 + (parts[2] as number);
  }
  return null;
}

export class SpotifyPlayer {
  constructor(
    private readonly page: Page,
    private readonly env: Env,
    private readonly log: Logger,
  ) {}

  /** Otwiera strone playlisty i czeka na gotowosc akcji. */
  async openPlaylist(playlist: Playlist): Promise<void> {
    this.log.info(`Otwieram playliste: ${playlist.name}`);
    await this.page.goto(playlist.url, { waitUntil: 'domcontentloaded' });
    await dismissOverlays(this.page);

    const playButton = await firstVisible(this.page, SELECTORS.playlistPlay, 25_000);
    if (!playButton) {
      throw new PlaybackError(
        `Nie znalazlem przycisku odtwarzania na stronie playlisty "${playlist.name}". ` +
          `Sprawdz, czy adres jest poprawny i czy playlista jest publiczna.`,
      );
    }
    await humanDelay(800, 2_500);
  }

  /** Aktualna pozycja w utworze (sekundy) albo null, gdy nic nie gra. */
  async playbackPositionSeconds(): Promise<number | null> {
    return parseTimecode(await readText(this.page, SELECTORS.playbackPosition, 2_500));
  }

  /**
   * Czy odtwarzanie faktycznie trwa.
   * Porownuje pozycje w dwoch odczytach oddalonych o `probeMs`.
   */
  async isPlaying(probeMs = 3_500): Promise<boolean> {
    const first = await this.playbackPositionSeconds();
    if (first === null) return false;

    await sleep(probeMs);
    const second = await this.playbackPositionSeconds();
    if (second === null) return false;

    // rowna pozycja = pauza; rozna (takze mniejsza — przy zmianie utworu) = gra
    return second !== first;
  }

  /** Startuje odtwarzanie playlisty. Zwraca true, gdy muzyka faktycznie ruszyla. */
  async startPlayback(): Promise<boolean> {
    if (!(await clickFirst(this.page, SELECTORS.playlistPlay, 15_000))) {
      this.log.warn('Przycisk odtwarzania playlisty niedostepny');
      return false;
    }

    // web player potrzebuje chwili na inicjalizacje strumienia i DRM
    await sleep(6_000);

    if (await this.isPlaying()) return true;

    // jedna proba ratunkowa dolnym przyciskiem play/pause
    this.log.warn('Odtwarzanie nie ruszylo — probuje przyciskiem na pasku sterowania');
    await clickFirst(this.page, SELECTORS.playPause, 8_000);
    await sleep(5_000);

    return this.isPlaying();
  }

  /** Wznawia odtwarzanie po pauzie. */
  async resume(): Promise<boolean> {
    if (await this.isPlaying(2_500)) return true;
    await clickFirst(this.page, SELECTORS.playPause, 8_000);
    await sleep(3_500);
    return this.isPlaying(2_500);
  }

  /** Zatrzymuje odtwarzanie. Bledy sa tylko logowane — pauza nie jest krytyczna. */
  async pause(): Promise<void> {
    try {
      if (!(await this.isPlaying(2_000))) return;
      await clickFirst(this.page, SELECTORS.playPause, 5_000);
      await sleep(1_200);
    } catch (err) {
      this.log.debug('Nie udalo sie zapauzowac (ignorowane)', err);
    }
  }

  /** Ustawia tryb losowy zgodnie z konfiguracja. */
  async setShuffle(enabled: boolean): Promise<void> {
    const button = await firstVisible(this.page, SELECTORS.shuffle, 8_000);
    if (!button) return;

    const state = await readAriaChecked(button);
    const isOn = state === 'true';
    if (isOn === enabled) return;

    try {
      await button.click({ timeout: 4_000 });
      this.log.debug(`Tryb losowy: ${enabled ? 'wlaczony' : 'wylaczony'}`);
    } catch (err) {
      this.log.debug('Nie udalo sie przelaczyc trybu losowego', err);
    }
  }

  /**
   * Wlacza powtarzanie calej playlisty.
   * Przycisk cyklicznie zmienia stan: off -> context ("true") -> track ("mixed"),
   * wiec klikamy az trafimy w powtarzanie kontekstu.
   */
  async setRepeatContext(): Promise<void> {
    const button = await firstVisible(this.page, SELECTORS.repeat, 8_000);
    if (!button) return;

    for (let attempt = 0; attempt < 3; attempt++) {
      if ((await readAriaChecked(button)) === 'true') {
        this.log.debug('Powtarzanie playlisty wlaczone');
        return;
      }
      try {
        await button.click({ timeout: 4_000 });
        await sleep(600);
      } catch {
        return;
      }
    }
  }

  /** Przewija do nastepnego utworu. */
  async skipTrack(): Promise<void> {
    if (await clickFirst(this.page, SELECTORS.skipForward, 5_000)) {
      this.log.debug('Przewinieto utwor');
      await sleep(2_000);
    }
  }

  /**
   * Ustawia glosnosc klikajac w suwak.
   * Czysta kosmetyka — dzwiek i tak jest wyciszony flaga przegladarki —
   * ale realny uzytkownik nie ma glosnosci na 100% przez cala dobe.
   */
  async setVolume(level: number): Promise<void> {
    try {
      const bar = await firstVisible(this.page, SELECTORS.volumeBar, 5_000);
      if (!bar) return;

      const box = await bar.boundingBox();
      if (!box || box.width < 10) return;

      const clamped = Math.min(1, Math.max(0, level));
      await this.page.mouse.click(box.x + box.width * clamped, box.y + box.height / 2);
      this.log.debug(`Glosnosc ustawiona na ${Math.round(clamped * 100)}%`);
    } catch (err) {
      this.log.debug('Nie udalo sie ustawic glosnosci (ignorowane)', err);
    }
  }

  /**
   * Przewija w obrebie utworu klikajac w pasek postepu.
   * Czlowiek robi to regularnie — wraca do refrenu, przeskakuje intro.
   * Celujemy w przedzial 5-70% utworu, zeby przewijanie nie konczylo
   * przypadkiem piosenki tuz po jej rozpoczeciu.
   */
  async seekWithinTrack(): Promise<boolean> {
    try {
      const bar = await firstVisible(this.page, SELECTORS.progressBar, 4_000);
      if (!bar) return false;

      const box = await bar.boundingBox();
      if (!box || box.width < 40) return false;

      const target = randomFloat(0.05, 0.7);
      await this.page.mouse.click(box.x + box.width * target, box.y + box.height / 2);
      this.log.debug(`Przewinieto utwor do ${Math.round(target * 100)}% dlugosci`);
      await sleep(1_500);
      return true;
    } catch (err) {
      this.log.debug('Nie udalo sie przewinac utworu (ignorowane)', err);
      return false;
    }
  }

  /**
   * Wykrywa, czy konto gra na innym urzadzeniu.
   * Zwraca nazwe sprzetu albo null. Uzywane do ustepowania miejsca
   * wlascicielowi konta — program nigdy nie przejmuje odtwarzania sila.
   */
  async detectForeignDevice(): Promise<string | null> {
    const banner = await readText(this.page, SELECTORS.connectBar, 1_500);
    if (banner) {
      // baner ma postac "Playing on <urzadzenie>" — wyciagamy sama nazwe
      const match = /(?:playing on|odtwarzanie na)\s+(.+)/i.exec(banner);
      return (match?.[1] ?? banner).trim().slice(0, 120);
    }

    const picker = await firstVisible(this.page, SELECTORS.devicePicker, 1_500);
    if (!picker) return null;

    try {
      const label = (await picker.getAttribute('aria-label', { timeout: 2_000})) ?? '';
      // gdy gra u nas, etykieta zacheca do polaczenia; gdy gdzie indziej — nazywa sprzet
      const match = /(?:current device|urzadzenie):?\s*(.+)/i.exec(label);
      if (match?.[1]) {
        const device = match[1].trim();
        return /web player/i.test(device) ? null : device.slice(0, 120);
      }
    } catch {
      // brak atrybutu traktujemy jak brak konfliktu
    }

    return null;
  }

  /** Odczytuje aktualnie grany utwor. */
  async nowPlaying(): Promise<NowPlaying | null> {
    const title = await readText(this.page, SELECTORS.nowPlayingTitle, 2_500);
    if (!title) return null;

    const artist = await readText(this.page, SELECTORS.nowPlayingArtist, 1_500);
    return { title, artist: artist ?? 'nieznany wykonawca' };
  }

  /** Ustawienia stosowane raz, po starcie odtwarzania playlisty. */
  async applySessionSettings(): Promise<void> {
    await this.setShuffle(this.env.SHUFFLE);
    if (this.env.REPEAT_CONTEXT) await this.setRepeatContext();
  }
}
