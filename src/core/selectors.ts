/**
 * Selektory interfejsu Spotify Web Player.
 *
 * Spotify potrafi zmienic layout z dnia na dzien, dlatego kazdy element ma
 * liste kandydatow probowanych po kolei. Priorytet maja atrybuty `data-testid`,
 * bo sa niezalezne od jezyka interfejsu, teksty w `aria-label` roznia sie
 * miedzy wersja polska a angielska.
 */

export const SELECTORS = {
  /** Baner zgody na cookies (OneTrust). */
  cookieAccept: [
    '#onetrust-accept-btn-handler',
    'button#onetrust-accept-btn-handler',
    '[data-testid="cookie-banner-accept"]',
  ],

  /** Rozne modale/nakladki blokujace interfejs po zaladowaniu. */
  dismissDialog: [
    'button[data-testid="dismiss-button"]',
    'button[aria-label="Close"]',
    'button[aria-label="Zamknij"]',
    '[data-testid="modal-close-button"]',
  ],

  /** Przycisk logowania na stronie glownej web playera. */
  loginEntry: [
    'button[data-testid="login-button"]',
    'a[data-testid="login-button"]',
    '[data-testid="login-button"]',
  ],

  /** Formularz logowania na accounts.spotify.com. */
  loginUsername: [
    '#login-username',
    'input[data-testid="login-username"]',
    'input[name="username"]',
    'input[autocomplete="username"]',
    'form input[type="email"]',
  ],
  loginPassword: [
    '#login-password',
    'input[data-testid="login-password"]',
    'input[name="password"]',
    'input[type="password"]',
  ],
  loginSubmit: [
    '#login-button',
    'button[data-testid="login-button"]',
    'button[type="submit"]',
  ],

  /** Przelaczenie na logowanie kodem jednorazowym. */
  otpOption: [
    'button[data-testid="login-with-otp"]',
    'button:has-text("one-time code")',
    'button:has-text("kodem jednorazowym")',
    'button:has-text("kod jednorazowy")',
    'a:has-text("one-time code")',
  ],

  /** Przelaczenie na logowanie haslem, gdy Spotify domyslnie proponuje kod. */
  passwordOption: [
    'button[data-testid="login-with-password"]',
    'button:has-text("Log in with a password")',
    'button:has-text("Zaloguj sie haslem")',
    'button:has-text("haslem")',
  ],

  /** Pole (lub pola) na kod jednorazowy. */
  otpInput: [
    'input[autocomplete="one-time-code"]',
    'input[data-testid="one-time-code-input"]',
    'input[name="code"]',
    'input[name="otp"]',
    'input[inputmode="numeric"]',
  ],

  /** Widget reCAPTCHA (checkbox v2 lub wersja niewidzialna) na formularzu logowania. */
  recaptchaFrame: [
    'iframe[src*="recaptcha"]',
    'iframe[title*="recaptcha" i]',
    'div.g-recaptcha[data-sitekey]',
    '#recaptcha[data-sitekey]',
  ],

  /** Checkbox zapamietania sesji, przedluza jej zycie. */
  rememberMe: [
    'input#login-remember',
    'input[data-testid="login-remember-me"]',
    'input[name="remember"]',
  ],

  /** Awatar uzytkownika, dowod, ze jestesmy zalogowani. */
  userWidget: [
    'button[data-testid="user-widget-link"]',
    '[data-testid="user-widget-link"]',
    '[data-testid="user-widget-avatar"]',
    'figure[data-testid="user-widget-avatar"]',
  ],

  /**
   * Duzy zielony przycisk odtwarzania NA STRONIE PLAYLISTY.
   *
   * Kazdy kafelek biblioteki w lewym pasku ma wlasny [data-testid="play-button"].
   * Na stronie playlisty naliczylismy ich 24, a PIERWSZY w DOM to
   * "Play Liked Songs" - przez to program wlaczal polubione utwory zamiast
   * wybranej playlisty. Dlatego kazdy kandydat jest zakotwiczony w <main>
   * (pasek boczny i topbar sa poza nim) i nie wolno tu dopisac golego
   * 'button[data-testid="play-button"]'.
   */
  playlistPlay: [
    'main [data-testid="action-bar-row"] button[data-testid="play-button"]',
    'main [data-testid="action-bar"] button[data-testid="play-button"]',
    'main [data-testid="playlist-page"] button[data-testid="play-button"]',
    'main button[data-testid="play-button"]',
    'main button[data-testid="play-pause-button"]',
  ],

  /** Przycisk play/pause na dolnym pasku sterowania. */
  playPause: [
    'button[data-testid="control-button-playpause"]',
    '[data-testid="playback-control"] button[data-testid="control-button-playpause"]',
  ],

  shuffle: [
    'button[data-testid="shuffle-button"]',
    'button[data-testid="control-button-shuffle"]',
  ],

  repeat: [
    'button[data-testid="control-button-repeat"]',
    'button[data-testid="repeat-button"]',
  ],

  skipForward: [
    'button[data-testid="control-button-skip-forward"]',
    'button[data-testid="control-button-next"]',
  ],

  /** Widget "teraz odtwarzane" w lewym dolnym rogu. */
  nowPlayingWidget: ['[data-testid="now-playing-widget"]'],

  nowPlayingTitle: [
    '[data-testid="now-playing-widget"] [data-testid="context-item-link"]',
    '[data-testid="context-item-link"]',
    '[data-testid="nowplaying-track-link"]',
  ],

  nowPlayingArtist: [
    '[data-testid="now-playing-widget"] [data-testid="context-item-info-artist"]',
    '[data-testid="context-item-info-artist"]',
  ],

  /**
   * Licznik pozycji w utworze (np. "1:23").
   * To najpewniejszy, niezalezny od jezyka wskaznik odtwarzania: jesli wartosc
   * rosnie miedzy dwoma odczytami, to muzyka faktycznie leci. Sprawdzanie
   * aria-label przycisku play/pause zawodzi przy zmianie jezyka konta.
   */
  playbackPosition: [
    '[data-testid="playback-position"]',
    '[data-testid="playback-progressbar"] + div',
  ],

  /** Suwak glosnosci. */
  volumeBar: ['[data-testid="volume-bar"]'],

  /** Pasek postepu utworu, klikniecie w niego przewija w obrebie piosenki. */
  progressBar: [
    '[data-testid="playback-progressbar"] [data-testid="progress-bar"]',
    '[data-testid="playback-progressbar"]',
    '[data-testid="progress-bar"]',
  ],

  /** Calkowita dlugosc biezacego utworu. */
  playbackDuration: ['[data-testid="playback-duration"]'],

  /**
   * Napis "Playing on <urzadzenie>" w pasku odtwarzacza.
   *
   * Pojawia sie WYLACZNIE wtedy, gdy odtwarzanie jest skierowane na inny sprzet
   * tego samego konta (np. aplikacja desktopowa). Gdy gra sam web player,
   * napisu nie ma w ogole - i to jest nasz sygnal "gra u nas".
   *
   * Element nie ma wlasnego data-testid, kotwiczymy go wiec w pasku odtwarzacza.
   * Interfejs wymuszamy na en-US (locale w browser.ts), polski wariant jest
   * dolozony na wszelki wypadek.
   */
  deviceBanner: [
    '[data-testid="now-playing-bar"] button:has-text("Playing on")',
    '[data-testid="now-playing-bar"] a:has-text("Playing on")',
    '[data-testid="now-playing-bar"] button:has-text("Odtwarzanie na")',
  ],

  /** Wiersz na liscie urzadzen w panelu bocznym Spotify Connect. */
  devicePickerRow: ['[data-testid="device-picker-row-sidepanel"]'],
} as const;

export type SelectorKey = keyof typeof SELECTORS;
