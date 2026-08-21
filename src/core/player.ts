/**
 * Sterowanie web playerem Spotify.
 *
 * Kluczowa decyzja projektowa: stan odtwarzania czytamy prosto z elementu
 * <video>/<audio> web playera, a nie z etykiety przycisku play/pause. Etykieta
 * jest tlumaczona na jezyk konta, wiec porownywanie jej do "Pause"/"Play" psulo
 * by sie u kazdego, kto ma polski interfejs. Metoda zapasowa, gdy elementu media
 * jeszcze nie ma, to rosnacy licznik pozycji w utworze.
 */
import type { Page } from 'playwright-core';
import type { Env } from '../config/env.js';
import type { NowPlaying, Playlist } from '../types.js';
import type { Logger } from '../util/logger.js';
import { withProgress } from '../util/progress.js';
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

  /**
   * Otwiera strone playlisty i czeka na gotowosc akcji.
   *
   * Najdluzsza pojedyncza operacja w calym programie: przy nieudanym renderze
   * to dwa razy po 25 s czekania na przycisk plus przeladowanie strony. Stad
   * meldunki o postepie - bez nich log milczal przez minute i wygladalo to
   * jak zawieszenie na starcie sesji.
   */
  async openPlaylist(playlist: Playlist): Promise<void> {
    this.log.info(`Otwieram playliste: ${playlist.name}`);
    await withProgress(
      this.log,
      `Otwieranie playlisty "${playlist.name}"`,
      () => this.loadPlaylistPage(playlist),
      { tickMs: 10_000, warnAfterMs: 35_000 },
    );
  }

  /** Wlasciwe wejscie na strone playlisty, z jednym przeladowaniem w zapasie. */
  private async loadPlaylistPage(playlist: Playlist): Promise<void> {
    await this.page.goto(playlist.url, { waitUntil: 'domcontentloaded' });
    await dismissOverlays(this.page);

    let playButton = await firstVisible(this.page, SELECTORS.playlistPlay, 25_000);

    if (!playButton) {
      // Web player potrafi zostac na stronie bledu albo nie dokonczyc renderu -
      // najczesciej po dluzszym bezruchu karty, np. po dwudziestu minutach
      // ustepowania urzadzeniu wlasciciela konta. Przeladowanie leczy to
      // taniej niz restart calej przegladarki, ktory robi orkiestrator
      // dopiero po zliczeniu bledu obiegu.
      this.log.warn(
        `Brak przycisku odtwarzania na stronie "${playlist.name}", przeladowuje strone`,
      );
      await this.page.reload({ waitUntil: 'domcontentloaded' });
      await dismissOverlays(this.page);
      playButton = await firstVisible(this.page, SELECTORS.playlistPlay, 25_000);
    }

    if (!playButton) {
      throw new PlaybackError(
        `Nie znalazlem przycisku odtwarzania na stronie playlisty "${playlist.name}" ` +
          `(takze po przeladowaniu). Stan strony - ${await this.describePage()}. ` +
          `Sprawdz, czy adres jest poprawny i czy playlista jest publiczna.`,
      );
    }
    await humanDelay(800, 2_500);
  }

  /**
   * Krotki opis tego, co faktycznie wisi w karcie.
   * Wchodzi do komunikatu bledu, bo samo "nie znalazlem przycisku" nie
   * rozroznia zlego adresu od strony bledu Spotify albo wylogowania.
   */
  private async describePage(): Promise<string> {
    try {
      const title = await this.page.title();
      const hasPlaylistPage =
        (await this.page.locator('[data-testid="playlist-page"]').count()) > 0;
      const loggedIn = (await this.page.locator(SELECTORS.userWidget[0]).count()) > 0;

      return (
        `adres: ${this.page.url()}, tytul: "${title}", ` +
        `kontener playlisty: ${hasPlaylistPage ? 'jest' : 'BRAK'}, ` +
        `zalogowany: ${loggedIn ? 'tak' : 'NIE'}`
      );
    } catch {
      return 'nie udalo sie odczytac stanu strony';
    }
  }

  /** Aktualna pozycja w utworze (sekundy) albo null, gdy nic nie gra. */
  async playbackPositionSeconds(): Promise<number | null> {
    return parseTimecode(await readText(this.page, SELECTORS.playbackPosition, 2_500));
  }

  /**
   * Czy odtwarzanie faktycznie trwa. Porownuje licznik pozycji w dwoch
   * odczytach oddalonych o `probeMs`.
   *
   * Licznik jest tu jedynym wiarygodnym zrodlem, bo dziala tak samo dla
   * odtwarzania lokalnego i zdalnego. Stan elementu <video>/<audio> zostal
   * sprawdzony i ODRZUCONY, myli sie w obie strony:
   *   - gdy muzyka leci na innym urzadzeniu konta, w przegladarce i tak stoi
   *     odtwarzany <video> z teledyskiem (paused=false), czyli falszywe "gra",
   *   - gdy gra sam web player, elementu media nie ma na stronie w ogole.
   */
  async isPlaying(probeMs = 3_500): Promise<boolean> {
    const first = await this.playbackPositionSeconds();
    if (first === null) return false;

    await sleep(probeMs);
    const second = await this.playbackPositionSeconds();
    if (second === null) return false;

    // rowna pozycja = pauza; rozna (takze mniejsza, przy zmianie utworu) = gra
    return second !== first;
  }

  /**
   * Czy gra wlasnie ta playlista, a nie jakis inny kontekst.
   *
   * Przycisk w pasku akcji playlisty opisuje sam siebie: "Play <nazwa>", gdy
   * ta playlista stoi, i "Pause <nazwa>", gdy to ona leci. Interfejs wymuszamy
   * na en-US (locale w browser.ts), wiec czasownik jest przewidywalny.
   * Nierozpoznana etykieta daje null - wtedy nie mamy zdania i nie blokujemy
   * odtwarzania tylko dlatego, ze Spotify zmienil opis.
   */
  private async playlistContextActive(): Promise<boolean | null> {
    const button = await firstVisible(this.page, SELECTORS.playlistPlay, 3_000);
    if (!button) return null;

    let label: string | null = null;
    try {
      label = await button.getAttribute('aria-label', { timeout: 2_000 });
    } catch {
      return null;
    }
    if (!label) return null;

    if (/^\s*pause\b/i.test(label)) return true;
    if (/^\s*play\b/i.test(label)) return false;
    return null;
  }

  /**
   * Muzyka leci I leci z otwartej playlisty.
   *
   * Sam fakt odtwarzania nie wystarcza: zapasowe sciezki startu (przycisk na
   * dolnym pasku, spacja) wznawiaja to, co web player mial ostatnio zaladowane,
   * wiec bez tej kontroli program potrafilby zaliczyc sesje cudzemu kontekstowi.
   */
  private async playbackConfirmed(): Promise<boolean> {
    if (!(await this.isPlaying())) return false;

    if ((await this.playlistContextActive()) === false) {
      this.log.warn('Cos gra, ale nie jest to otwarta playlista, nie zaliczam startu');
      return false;
    }
    return true;
  }

  /** Startuje odtwarzanie playlisty. Zwraca true, gdy muzyka faktycznie ruszyla. */
  async startPlayback(): Promise<boolean> {
    return withProgress(this.log, 'Rozruch odtwarzania', () => this.pressPlayUntilSound(), {
      tickMs: 12_000,
      warnAfterMs: 40_000,
    });
  }

  /** Trzy podejscia do przycisku play, kazde z wlasnym planem awaryjnym. */
  private async pressPlayUntilSound(): Promise<boolean> {
    if (!(await clickFirst(this.page, SELECTORS.playlistPlay, 15_000))) {
      this.log.warn('Przycisk odtwarzania playlisty niedostepny');
      return false;
    }

    // web player potrzebuje chwili na inicjalizacje strumienia i DRM, a licencja
    // Widevine przy pierwszym odtworzeniu w sesji bywa wolna - stad kilka prob
    // zamiast jednego sztywnego opoznienia
    for (let attempt = 0; attempt < 3; attempt++) {
      await sleep(5_000);
      if (await this.playbackConfirmed()) return true;

      // modal moglby zaslaniac pasek sterowania (np. upsell/"otworz w aplikacji"),
      // dismissOverlays przed kolejna proba klikniecia
      await dismissOverlays(this.page);

      if (attempt === 0) {
        this.log.warn(
          'Odtwarzanie nie ruszylo (proba 1 z 3), probuje przyciskiem na pasku sterowania',
        );
        await clickFirst(this.page, SELECTORS.playPause, 8_000);
      } else {
        // ostatnia deska ratunku: spacja to natywny skrot play/pause web playera,
        // dziala nawet gdy przycisk jest zaslonisty albo selektor sie nie zgadza
        this.log.warn(
          `Nadal cisza (proba ${attempt + 1} z 3), probuje skrotu klawiszowego (spacja)`,
        );
        await this.page.keyboard.press('Space').catch(() => undefined);
      }
    }

    return this.playbackConfirmed();
  }

  /**
   * Wznawia odtwarzanie po pauzie.
   *
   * Gdy celem jest cudzy sprzet, nie robi nic: przycisk play/pause w pasku
   * sterowalby wtedy urzadzeniem wlasciciela konta, czyli program wlaczalby
   * muzyke komus, kto wlasnie ja sobie zatrzymal.
   */
  async resume(): Promise<boolean> {
    const foreign = await this.targetDeviceName();
    if (foreign) {
      this.log.debug(`Odtwarzanie jest na "${foreign}", nie wznawiam`);
      return false;
    }

    if (await this.isPlaying(2_500)) return true;
    await clickFirst(this.page, SELECTORS.playPause, 8_000);
    await sleep(3_500);
    return this.isPlaying(2_500);
  }

  /**
   * Zatrzymuje odtwarzanie. Bledy sa tylko logowane, pauza nie jest krytyczna.
   *
   * Tak samo jak resume(): nigdy nie dotyka odtwarzania na cudzym urzadzeniu.
   * Bez tej bramki zakonczenie sesji po przejeciu konta pauzowaloby muzyke
   * wlasciciela, bo licznik pozycji pilota rosnie i wyglada jak nasze granie.
   */
  async pause(): Promise<void> {
    try {
      const foreign = await this.targetDeviceName();
      if (foreign) {
        this.log.debug(`Odtwarzanie jest na "${foreign}", nie pauzuje`);
        return;
      }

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
   * Czysta kosmetyka, dzwiek i tak jest wyciszony flaga przegladarki -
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
   * Czlowiek robi to regularnie, wraca do refrenu, przeskakuje intro.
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
   * Nazwa urzadzenia, na ktore Spotify kieruje teraz odtwarzanie.
   * `null` oznacza, ze celem jest ten web player.
   *
   * Rozroznienie wazne w trakcie sesji: skoro gralismy u siebie, a cel sie
   * przesunal, to znaczy, ze wlasciciel konta swiadomie przejal sprzet -
   * niezaleznie od tego, czy juz cos na nim leci, czy dopiero wybiera utwor.
   */
  async targetDeviceName(): Promise<string | null> {
    const banner = await readText(this.page, SELECTORS.deviceBanner, 1_500);
    if (!banner) return null;

    const match = /(?:playing on|odtwarzanie na)\s+(.+)/i.exec(banner);
    const device = (match?.[1] ?? banner).trim();

    // wlasny odtwarzacz nie jest "obcym urzadzeniem"
    if (/this web browser|web player|ta przegladarka/i.test(device)) return null;
    return device.slice(0, 120);
  }

  /**
   * Wykrywa, czy wlasciciel konta slucha wlasnie na innym sprzecie.
   * Zwraca nazwe urzadzenia albo null.
   *
   * Sama obecnosc innego urzadzenia nie wystarcza: aplikacja desktopowa potrafi
   * byc celem Spotify Connect, mimo ze stoi zapauzowana, a wtedy nie ma komu
   * ustepowac. Ustepujemy dopiero, gdy tam FAKTYCZNIE cos leci.
   */
  async detectForeignDevice(): Promise<string | null> {
    const device = await this.targetDeviceName();
    if (!device) return null;
    return (await this.isPlaying(2_500)) ? device : null;
  }

  /**
   * Przenosi odtwarzanie na ten web player.
   *
   * Bez tego Spotify Connect kieruje muzyke na ostatnio uzywane urzadzenie -
   * u kogos z otwarta aplikacja desktopowa program sterowalby jej odtwarzaniem
   * zamiast grac u siebie. Zwraca true, gdy celem jest juz nasza przegladarka.
   */
  async connectToWebPlayer(): Promise<boolean> {
    return withProgress(this.log, 'Przejmowanie odtwarzania na web player', () => this.takeOver(), {
      tickMs: 8_000,
      warnAfterMs: 25_000,
    });
  }

  /** Wlasciwe przelaczenie celu Spotify Connect na nasza karte. */
  private async takeOver(): Promise<boolean> {
    const device = await this.targetDeviceName();
    if (!device) return true; // juz gramy u siebie

    // Druga linia obrony. Bramka przed sesja sprawdza obce urzadzenie, ale potem
    // mija jeszcze kilkanascie sekund na otwarcie strony playlisty - wlasciciel
    // konta mogl w tym oknie wlaczyc muzyke. Grajacego sprzetu nie odbieramy
    // nigdy, nawet jesli bramka wczesniej dala zielone swiatlo.
    if (await this.isPlaying(2_500)) {
      this.log.warn(`Na "${device}" wlasnie leci muzyka, nie przejmuje odtwarzania`);
      return false;
    }

    this.log.info(`Odtwarzanie celuje w "${device}", przenosze je na ten web player`);

    if (!(await clickFirst(this.page, SELECTORS.deviceBanner, 5_000))) {
      this.log.warn('Nie udalo sie otworzyc listy urzadzen');
      return false;
    }
    await sleep(2_000);

    const row = this.page
      .locator(SELECTORS.devicePickerRow.join(', '))
      .filter({ hasText: /this web browser|ta przegladarka/i })
      .first();

    try {
      await row.click({ timeout: 6_000 });
    } catch {
      this.log.warn('Nie znalazlem pozycji "This web browser" na liscie urzadzen');
      await this.page.keyboard.press('Escape').catch(() => undefined);
      return false;
    }

    // panel boczny zaslania pasek sterowania, trzeba go zamknac
    await sleep(3_000);
    await this.page.keyboard.press('Escape').catch(() => undefined);
    await sleep(1_000);

    const still = await this.targetDeviceName();
    if (still) {
      this.log.warn(`Przeniesienie nie poskutkowalo, odtwarzanie nadal celuje w "${still}"`);
      return false;
    }

    this.log.info('Odtwarzanie przeniesione na web player');
    return true;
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
