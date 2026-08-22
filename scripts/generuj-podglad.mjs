/**
 * Generator statycznych podgladow panelu:
 *   podglad-login.html   ekran logowania
 *   podglad-panel.html   caly panel, cztery zakladki na zmyslonych danych
 *
 * Po co: zeby zobaczyc, jak panel wyglada, bez stawiania bazy, workera
 * i Next.js. Arkusz stylow jest wklejany BEZ ZMIAN z globals.css, a napisy
 * przepisane z prawdziwych komponentow, wiec podglad nie rozjezdza sie
 * z panelem.
 *
 * Uruchomienie:  npm run podglad
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(resolve(root, 'panel/src/app/globals.css'), 'utf8');

/** Wspolna glowa dokumentu z wklejonym arkuszem. */
function document(title, body, script = '') {
  return `<!doctype html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<!--
  PODGLAD STATYCZNY. Ten plik nie laczy sie z niczym i niczego nie zapisuje.

  Arkusz nizej jest wklejony bez zmian z panel/src/app/globals.css, a napisy
  pochodza z prawdziwych komponentow panelu. Dane sa zmyslone.

  Wygenerowany przez scripts/generuj-podglad.mjs. Po zmianach w stylach
  albo w komponentach uruchom:  npm run podglad
-->
<style>
${css}</style>
</head>
<body>
${body}
${script}
</body>
</html>
`;
}

// ---------------------------------------------------------------- logowanie

const loginBody = `
<div class="signin-page">
  <div class="signin-box">
    <h1>spotify-wrapped-boost</h1>
    <p>Panel sterowania. Zaloguj sie kontem zalozonym poleceniem npm run panel:user.</p>

    <form onsubmit="return false">
      <label for="email">Adres e-mail</label>
      <input id="email" type="email" autocomplete="username" value="ty@example.com">

      <label for="password">Haslo</label>
      <input id="password" type="password" autocomplete="current-password" value="haslo-podgladowe">

      <button type="submit" class="primary">Zaloguj</button>
    </form>

    <p class="faint" style="margin:22px 0 0;font-size:12px">
      Podglad statyczny. Formularz nic nie wysyla.
    </p>
  </div>
</div>`;

// -------------------------------------------------------------------- panel

/** Zmyslone sesje na pulpit. */
const sessions = [
  ['21.08.2026, 14:12', 'Top 50 - Polska', 'JBL Flip 6', '1 h 18 min', 3, 1, 2, 'zakonczona'],
  ['21.08.2026, 12:40', 'Spotify mix #1', 'Galaxy Buds2 Pro', '47 min', 9, 4, 1, 'zakonczona'],
  ['21.08.2026, 11:05', 'Playlista wlasna #1', 'Sony WH-1000XM4', '1 h 42 min', 2, 0, 3, 'zakonczona'],
  ['21.08.2026, 10:22', 'Top 50 - Global', 'Galaxy S23', '12 min', 5, 3, 0, 'inne urzadzenie'],
  ['21.08.2026, 09:30', 'Spotify mix #2', 'Laptop (Chrome)', '38 min', 4, 2, 1, 'pauza z panelu'],
  ['20.08.2026, 22:48', 'Playlista wlasna #2', 'Samsung TV', '1 h 55 min', 1, 0, 4, 'zakonczona'],
  ['20.08.2026, 20:15', 'Top 50 - Polska', 'JBL Charge 5', '1 h 06 min', 2, 1, 2, 'zakonczona'],
];

const sessionRows = sessions
  .map(
    ([start, playlist, device, time, skips, seeks, pauses, reason]) => `
              <tr>
                <td class="mono">${start}</td>
                <td>${playlist}</td>
                <td class="muted">${device}</td>
                <td class="num">${time}</td>
                <td class="num">${skips}</td>
                <td class="num">${seeks}</td>
                <td class="num">${pauses}</td>
                <td><span class="badge">${reason}</span></td>
              </tr>`,
  )
  .join('');

/** Zmyslone utwory do statystyk. */
const tracks = [
  ['Mlody Zdolny', 'Kwiat Jabloni', 41, '2 h 34 min'],
  ['Blinding Lights', 'The Weeknd', 38, '2 h 08 min'],
  ['Chodz', 'Dawid Podsiadlo', 35, '2 h 02 min'],
  ['As It Was', 'Harry Styles', 31, '1 h 27 min'],
  ['Nie ma fal', 'sanah', 29, '1 h 41 min'],
  ['Flowers', 'Miley Cyrus', 27, '1 h 32 min'],
  ['Malomiasteczkowy', 'Dawid Podsiadlo', 24, '1 h 28 min'],
  ['Cruel Summer', 'Taylor Swift', 22, '1 h 05 min'],
];

const trackRows = tracks
  .map(
    ([title, artist, plays, time], index) => `
                  <tr>
                    <td class="rank">${index + 1}</td>
                    <td>${title}<div class="faint" style="font-size:12px">${artist}</div></td>
                    <td class="num">${plays}</td>
                    <td class="num">${time}</td>
                  </tr>`,
  )
  .join('');

const topPlaylists = [
  ['Top 50 - Polska', '37i9dQZEVXbN6itCcaL3Tt', 34, '1 dzien 4 h'],
  ['Spotify mix #1', '37i9dQZF1DX99QlO9EobD7', 31, '22 h 41 min'],
  ['Playlista wlasna #1', '75VkgzDJM2OjEJ8iVmLRZL', 22, '18 h 12 min'],
  ['Top 50 - Global', '37i9dQZEVXbMDoHDwVN2tF', 19, '11 h 05 min'],
  ['Spotify mix #2', '37i9dQZF1DX49bSMRljsho', 14, '8 h 47 min'],
  ['Top 50 - USA', '37i9dQZEVXbLRQDuF5jeBp', 12, '6 h 30 min'],
  ['Playlista wlasna #2', '30VCkJdHzYsXr5fyeyMmPi', 9, '5 h 18 min'],
];

const playlistRows = topPlaylists
  .map(
    ([name, id, count, time], index) => `
                      <tr>
                        <td class="rank">${index + 1}</td>
                        <td><a href="https://open.spotify.com/playlist/${id}" target="_blank" rel="noreferrer noopener">${name}</a></td>
                        <td class="num">${count}</td>
                        <td class="num">${time}</td>
                      </tr>`,
  )
  .join('');

const devices = [
  ['JBL Flip 6', 'glosnik', 38, '1 dzien 6 h'],
  ['Galaxy Buds2 Pro', 'sluchawki douszne', 31, '14 h 22 min'],
  ['Laptop (Chrome)', 'komputer', 24, '16 h 09 min'],
  ['Sony WH-1000XM4', 'sluchawki nauszne', 18, '15 h 41 min'],
  ['Galaxy S23', 'telefon', 14, '5 h 12 min'],
  ['JBL Charge 5', 'glosnik', 9, '7 h 03 min'],
  ['Samsung TV', 'telewizor', 7, '8 h 55 min'],
];

const deviceRows = devices
  .map(
    ([name, kind, count, time]) => `
                      <tr>
                        <td>${name}<div class="faint" style="font-size:12px">${kind}</div></td>
                        <td class="num">${count}</td>
                        <td class="num">${time}</td>
                      </tr>`,
  )
  .join('');

/** Slupki dobowe. Wysokosci dobrane recznie, zeby wykres wygladal zyciowo. */
const dailyHeights = [
  62, 78, 41, 95, 88, 34, 71, 83, 59, 97, 44, 68, 90, 52, 76, 61, 29, 84, 93, 47,
  70, 86, 55, 38, 79, 64, 91, 73, 48, 82,
];

const bars = dailyHeights
  .map(
    (height, index) =>
      `<div class="bar" style="height:${height}%" title="dzien ${index + 1}: ${Math.round(
        (height / 100) * 9.4 * 60,
      )} min"></div>`,
  )
  .join('');

/** Playlisty w edytorze. */
const editorRows = [
  ['Spotify mix #1', '37i9dQZF1DX99QlO9EobD7', 20, true, '', ''],
  ['Top 50 - Global', '37i9dQZEVXbMDoHDwVN2tF', 15, true, '', ''],
  ['Top 50 - Polska', '37i9dQZEVXbN6itCcaL3Tt', 20, true, '', ''],
  ['Top 50 - USA', '37i9dQZEVXbLRQDuF5jeBp', 10, true, '', ''],
  ['Spotify mix #2', '37i9dQZF1DX49bSMRljsho', 10, true, '', ''],
  ['Playlista wlasna #1', '75VkgzDJM2OjEJ8iVmLRZL', 15, true, 40, 130],
  ['Playlista wlasna #2', '30VCkJdHzYsXr5fyeyMmPi', 10, false, '', ''],
];

const activeTotal = editorRows
  .filter(([, , , enabled]) => enabled)
  .reduce((sum, [, , chance]) => sum + chance, 0);

const editorHtml = editorRows
  .map(([name, id, chance, enabled, min, max]) => {
    const share = enabled ? ((chance / activeTotal) * 100).toFixed(2) : '0.00';
    return `
            <tr>
              <td><input type="checkbox" aria-label="Wlacz ${name}"${enabled ? ' checked' : ''}></td>
              <td><input type="text" aria-label="Nazwa" value="${name}"></td>
              <td><input type="text" aria-label="Adres" class="mono" value="https://open.spotify.com/playlist/${id}"></td>
              <td class="num"><input type="number" aria-label="Szansa" min="0" max="100" value="${chance}"></td>
              <td class="num muted">${share}%</td>
              <td class="num"><input type="number" aria-label="Minimalna dlugosc sesji" min="1" placeholder="-" value="${min}"></td>
              <td class="num"><input type="number" aria-label="Maksymalna dlugosc sesji" min="1" placeholder="-" value="${max}"></td>
              <td><button type="button" class="danger" aria-label="Usun wiersz">&times;</button></td>
            </tr>`;
  })
  .join('');

/** Zdarzenia i linie logu. */
const events = [
  ['21.08.2026, 14:12', 'info', 'worker_start', 'Worker wystartowal (PID 24188)'],
  ['21.08.2026, 10:34', 'warn', 'device_conflict', 'Konto gra na innym urzadzeniu (iPhone Wojtka), ustepuje, sprawdzam ponownie za 10 min'],
  ['21.08.2026, 08:03', 'info', 'outside_hours', 'Poza godzinami pracy (23:52-08:07), start za 15h 49m'],
  ['20.08.2026, 23:47', 'info', 'daily_limit', 'Limit dobowy wyczerpany (600/600 min), reset o polnocy'],
  ['20.08.2026, 19:21', 'error', 'cycle_error', 'Trzy nieudane proby wznowienia odtwarzania z rzedu'],
];

const eventRows = events
  .map(
    ([time, level, kind, message]) => `
                <tr>
                  <td class="mono">${time}</td>
                  <td><span class="badge log-level-${level}">${kind}</span></td>
                  <td>${message}</td>
                </tr>`,
  )
  .join('');

const logLines = [
  ['2026-08-21 14:31:08', 'debug', 'run:player', 'Przewinieto utwor do 34% dlugosci'],
  ['2026-08-21 14:30:12', 'info', 'run', 'Sesja: "Top 50 - Polska" na 78 min (urzadzenie: JBL Flip 6)'],
  ['2026-08-21 14:29:55', 'debug', 'run:player', 'Powtarzanie playlisty wlaczone'],
  ['2026-08-21 14:29:40', 'info', 'run:player', 'Otwieram playliste: Top 50 - Polska'],
  ['2026-08-21 14:28:02', 'info', 'run', 'Przerwa: 24 min'],
  ['2026-08-21 14:27:58', 'info', 'run', 'Koniec sesji (completed): 47 min, 9 pominiec, 4 przewiniec, 1 przerw'],
  ['2026-08-21 14:12:31', 'debug', 'run', 'Krotka przerwa: 96 s'],
  ['2026-08-21 13:58:14', 'warn', 'run', 'Odtwarzanie stanelo, probuje wznowic'],
  ['2026-08-21 13:40:07', 'info', 'run:auth', 'Sesja z profilu przegladarki jest wazna, logowanie pominiete'],
  ['2026-08-21 13:39:52', 'info', 'run:browser', 'Uruchamiam przegladarke (kanal: chrome, headless: false)'],
  ['2026-08-21 10:34:19', 'warn', 'run', 'Konto gra na innym urzadzeniu (iPhone Wojtka), ustepuje'],
  ['2026-08-21 08:03:44', 'info', 'app', 'Strefa czasowa: Europe/Warsaw | PID: 24188'],
];

const logHtml = logLines
  .map(
    ([time, level, scope, message]) => `
            <div class="log-line">
              <span class="log-time">${time}</span>
              <span class="log-level log-level-${level}">${level}</span>
              <span class="log-scope">${scope}</span>
              <span>${message}</span>
            </div>`,
  )
  .join('');

const panelBody = `
<header class="topbar">
  <div class="topbar-inner">
    <div class="brand">spotify-wrapped-boost<span>panel sterowania</span></div>

    <nav class="nav">
      <a href="#" data-widok="pulpit" aria-current="page">Pulpit</a>
      <a href="#" data-widok="statystyki">Statystyki</a>
      <a href="#" data-widok="playlisty">Playlisty</a>
      <a href="#" data-widok="logi">Logi</a>
    </nav>

    <div class="topbar-right">
      <select aria-label="Motyw" onchange="motyw(this.value)" style="width:auto;font-size:13px;padding:4px 6px">
        <option value="system">Motyw: system</option>
        <option value="light">Motyw: jasny</option>
        <option value="dark">Motyw: ciemny</option>
      </select>
      <span class="faint">ty@example.com</span>
      <button type="button">Wyloguj</button>
    </div>
  </div>
</header>

<main class="shell">
  <!-- ============================================================ PULPIT -->
  <section class="view" id="widok-pulpit">
    <div class="card-head">
      <div>
        <p class="eyebrow">na zywo</p>
        <h1>Pulpit</h1>
      </div>
      <p>godziny pracy wg .env: 00:00-08:00 &middot; dzis wylosowano 23:52-08:07</p>
    </div>

    <div class="card card--status card--tone-good">
      <div class="card-head">
        <h2>Stan aplikacji</h2>
        <p>odswiezono 21.08.2026, 14:31</p>
      </div>

      <div class="status-line"><span class="dot dot-good" aria-hidden="true"></span>Odtwarza</div>
      <div class="status-detail">Odtwarzanie, koniec sesji za 47m 12s</div>
      <div class="status-detail">Koniec biezacej fazy: 21.08.2026, 15:18 (za 47 min)</div>

      <div class="nowplaying">
        <div class="nowplaying-title">Mlody Zdolny</div>
        <div class="nowplaying-meta">Kwiat Jabloni &middot; Top 50 - Polska &middot; JBL Flip 6</div>
      </div>

      <div class="health">
        <div class="health-line">
          <span class="dot dot-good"></span>
          Kontrola Spotify: Spotify potwierdza odtwarzanie
        </div>
        <div class="health-detail">Spotify potwierdza odtwarzanie ("Mlody Zdolny") i zapisalo 3 utworow w historii.</div>
        <div class="health-detail">sprawdzono 14:29</div>
      </div>

      <div style="margin-top:16px">
        <div class="status-detail" style="margin-top:0">Dzisiaj: 5 h 12 min z 10 h (4 sesji)</div>
        <div class="meter"><div class="meter-fill" style="width:52%"></div></div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Proces</h2>
        <p>to samo, co npm start i Ctrl+C w terminalu</p>
      </div>

      <div class="status-line">
        <span class="dot dot-good"></span>
        Uruchomiony, PID 17944
      </div>

      <div class="status-detail">
        Uruchomiony z panelu, wiec zamkniecie panelu zatrzyma takze workera.
      </div>

      <div class="button-row" style="margin-top:16px">
        <button type="button" class="primary" disabled>Uruchom</button>
        <button type="button">Zatrzymaj</button>
        <button type="button">Restart</button>
        <span class="faint">Zatrzymanie domyka biezaca sesje, moze potrwac kilkanascie sekund.</span>
      </div>

      <div class="status-detail">
        Restartem wczytasz zmiany z pliku <span class="mono">.env</span> - godziny pracy,
        limity i powiadomienia worker czyta wylacznie przy starcie.
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Sterowanie</h2>
        <p>polecenie dociera do workera w ciagu kilkunastu sekund</p>
      </div>

      <div class="field-row" style="margin-bottom:12px">
        <div class="field" style="flex:1 1 100%">
          <label for="pause-reason">Powod (nieobowiazkowy, zapisywany w historii)</label>
          <input id="pause-reason" type="text" placeholder="np. slucham sam na telefonie">
        </div>
      </div>

      <div class="button-row">
        <button type="button">Pauza 5 min</button>
        <button type="button">Pauza 10 min</button>
        <button type="button">Pauza 30 min</button>
        <button type="button">Pauza 1 h</button>
        <button type="button">Pauza do odwolania</button>
      </div>

      <div class="field-row" style="margin-top:12px">
        <div class="field" style="max-width:160px">
          <label for="custom-minutes">Wlasny czas (minuty)</label>
          <input id="custom-minutes" type="number" min="1" max="10080" placeholder="np. 90">
        </div>
        <button type="button">Wstrzymaj na podany czas</button>
      </div>

      <div class="button-row" style="margin-top:16px">
        <button type="button" class="primary" disabled>Wznow teraz</button>
        <span class="faint">Aplikacja pracuje, nie ma czego wznawiac.</span>
      </div>
    </div>

    <div class="rail">
      <div class="tile">
        <div class="tile-label">Dzisiaj</div>
        <div class="tile-value">5.2 h</div>
        <div class="tile-note">5 h 12 min</div>
      </div>
      <div class="tile">
        <div class="tile-label">Ostatnie 7 dni</div>
        <div class="tile-value">41.6 h</div>
        <div class="tile-note">1 dzien 17 h 36 min</div>
      </div>
      <div class="tile">
        <div class="tile-label">Ostatnie 30 dni</div>
        <div class="tile-value">183.4 h</div>
        <div class="tile-note">7 dni 15 h 24 min</div>
      </div>
      <div class="tile">
        <div class="tile-label">Lacznie</div>
        <div class="tile-value">246.9 h</div>
        <div class="tile-note">10 dni 6 h 54 min</div>
      </div>
    </div>

    <div class="card card--table">
      <div class="card-head">
        <h2>Ostatnie sesje</h2>
        <p><a href="#" data-widok="statystyki">pelne statystyki &rarr;</a></p>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Poczatek</th><th>Playlista</th><th>Urzadzenie</th>
              <th class="num">Czas</th><th class="num">Pom.</th>
              <th class="num">Przew.</th><th class="num">Przerwy</th><th>Koniec</th>
            </tr>
          </thead>
          <tbody>${sessionRows}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Harmonogram i powiadomienia</h2>
        <p>ustawienia z pliku .env, zmiana wymaga restartu workera</p>
      </div>
      <div class="grid grid-4">
        <div class="tile">
          <div class="tile-label">Tryb doby</div>
          <div class="tile-value" style="font-size:17px">Godziny pracy</div>
          <div class="tile-note">gra tylko w wybranym oknie</div>
        </div>
        <div class="tile">
          <div class="tile-label">Okno pracy</div>
          <div class="tile-value" style="font-size:17px">00:00-08:00</div>
          <div class="tile-note">losowe przesuniecie +/-15 min</div>
        </div>
        <div class="tile">
          <div class="tile-label">Limit dobowy</div>
          <div class="tile-value" style="font-size:17px">10.0 h</div>
          <div class="tile-note">wiekszy niz okno, granice wyznacza okno</div>
        </div>
        <div class="tile">
          <div class="tile-label">Powiadomienia</div>
          <div class="tile-value" style="font-size:17px">Webhook wlaczony</div>
          <div class="tile-note">od poziomu warn, ping Discord od warn</div>
        </div>
        <div class="tile">
          <div class="tile-label">Kontrola Spotify</div>
          <div class="tile-value" style="font-size:17px">Web API wlaczone</div>
          <div class="tile-note">pytanie co 5 min, alarm po 25 min bez wpisu w historii, restart po 3 problemach z rzedu</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Stan workera (data/state.json)</h2>
        <p>to, czym program kieruje sie miedzy restartami</p>
      </div>
      <div class="grid grid-4">
        <div class="tile">
          <div class="tile-label">Doba</div>
          <div class="tile-value" style="font-size:17px">2026-08-21</div>
        </div>
        <div class="tile">
          <div class="tile-label">Sesje dzis</div>
          <div class="tile-value">4</div>
          <div class="tile-note">lacznie 141</div>
        </div>
        <div class="tile">
          <div class="tile-label">Godziny pracy dzis</div>
          <div class="tile-value" style="font-size:17px">23:52-08:07</div>
          <div class="tile-note">gra tylko w tym oknie</div>
        </div>
        <div class="tile">
          <div class="tile-label">Ostatnio grane</div>
          <div class="tile-note mono" style="margin-top:4px;white-space:pre-line">37i9dQZEVXbN6itCcaL3Tt
37i9dQZF1DX99QlO9EobD7
75VkgzDJM2OjEJ8iVmLRZL</div>
        </div>
      </div>
    </div>
  </section>

  <!-- ======================================================== STATYSTYKI -->
  <section class="view" id="widok-statystyki" hidden>
    <div class="card-head">
      <div>
        <p class="eyebrow">historia odtwarzania</p>
        <h1>Statystyki</h1>
      </div>
      <nav class="button-row">
        <a href="#" class="button">7 dni</a>
        <a href="#" class="button" aria-current="page">30 dni</a>
        <a href="#" class="button">90 dni</a>
        <a href="#" class="button">Cala historia</a>
      </nav>
    </div>

    <div class="rail">
      <div class="tile">
        <div class="tile-label">Lacznie przesluchane</div>
        <div class="tile-value">246.9 h</div>
        <div class="tile-note">10.29 dnia &middot; 10 dni 6 h 54 min</div>
      </div>
      <div class="tile">
        <div class="tile-label">Sesje</div>
        <div class="tile-value">141</div>
        <div class="tile-note">srednio 1 h 45 min na sesje</div>
      </div>
      <div class="tile">
        <div class="tile-label">Odtworzenia utworow</div>
        <div class="tile-value">3418</div>
        <div class="tile-note">612 unikalnych</div>
      </div>
      <div class="tile">
        <div class="tile-label">Wykonawcy</div>
        <div class="tile-value">287</div>
        <div class="tile-note">w calej historii</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Minuty dzien po dniu</h2>
        <p>ostatnie 30 dni z zapisem</p>
      </div>
      <div class="bars">${bars}</div>
      <div class="bars-labels">
        <span>2026-07-23</span><span>maks. 9 h 24 min / dzien</span><span>2026-08-21</span>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card card--table">
        <div class="card-head">
          <h2>Najczesciej odtwarzane utwory</h2>
          <p>30 dni</p>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th class="rank">#</th><th>Utwor</th><th class="num">Odtw.</th><th class="num">Czas</th></tr>
            </thead>
            <tbody>${trackRows}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <div class="card card--table">
          <div class="card-head">
            <h2>Najczesciej grane playlisty</h2>
            <p>30 dni</p>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th class="rank">#</th><th>Playlista</th><th class="num">Sesje</th><th class="num">Czas</th></tr>
              </thead>
              <tbody>${playlistRows}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card card--table">
          <div class="card-head">
            <h2>Urzadzenia</h2>
            <p>persony losowane przez workera</p>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th>Urzadzenie</th><th class="num">Sesje</th><th class="num">Czas</th></tr>
              </thead>
              <tbody>${deviceRows}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  </section>

  <!-- ========================================================== PLAYLISTY -->
  <section class="view" id="widok-playlisty" hidden>
    <div class="card-head">
      <div>
        <p class="eyebrow">co i jak czesto gra</p>
        <h1>Playlisty</h1>
      </div>
      <p class="mono">/opt/spotify-wrapped-boost/music.json</p>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Edycja listy</h2>
        <p>szansa steruje tym, jak czesto playlista jest losowana</p>
      </div>

      <div class="note note-warn">
        Podane szanse sumuja sie do ${activeTotal}%, a nie do 100%. To nie jest blad, program
        przelicza je proporcjonalnie. Kolumna &bdquo;realnie&rdquo; pokazuje faktyczny udzial.
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:40px">Wl.</th><th>Nazwa</th><th>Adres playlisty</th>
              <th class="num" style="width:90px">Szansa %</th>
              <th class="num" style="width:80px">Realnie</th>
              <th class="num" style="width:90px">Min. min</th>
              <th class="num" style="width:90px">Maks. min</th>
              <th style="width:40px"></th>
            </tr>
          </thead>
          <tbody>${editorHtml}
          </tbody>
        </table>
      </div>

      <div class="button-row" style="margin-top:16px">
        <button type="button">Dodaj playliste</button>
        <button type="button" class="primary">Zapisz music.json</button>
        <span class="faint">Puste pola minut oznaczaja dlugosc sesji z .env.</span>
      </div>
    </div>

    <p class="note">
      Zapis nadpisuje music.json i odklada kopie zapasowa jako music.json.bak. Worker sprawdza
      czas modyfikacji pliku co 10 sekund i przeladowuje liste bez restartu. Sesja grajaca
      w danym momencie dobiega konca na starych ustawieniach.
    </p>
  </section>

  <!-- =============================================================== LOGI -->
  <section class="view" id="widok-logi" hidden>
    <div class="card-head">
      <div>
        <p class="eyebrow">dziennik pracy</p>
        <h1>Logi</h1>
      </div>
      <p class="mono">/opt/spotify-wrapped-boost/logs/app.log &middot; 4.18 MB</p>
    </div>

    <div class="card card--table">
      <div class="card-head">
        <h2>Zdarzenia z bazy</h2>
        <p>starty, przerwy, konflikty urzadzen i bledy</p>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Kiedy</th><th>Rodzaj</th><th>Tresc</th></tr></thead>
          <tbody>${eventRows}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card card--table">
      <div class="card-head">
        <h2>Plik logu</h2>
        <nav class="button-row">
          <a href="#" class="button" aria-current="page">wszystko</a>
          <a href="#" class="button">info</a>
          <a href="#" class="button">warn</a>
          <a href="#" class="button">error</a>
          <a href="#" class="button">debug</a>
        </nav>
      </div>

      <div class="log-list">${logHtml}
      </div>
    </div>

    <p class="note">
      Pokazywanych jest do 400 ostatnich linii z konca pliku. Plik logu nigdy nie jest
      wczytywany w calosci. Przy dlugiej pracy warto podpiac logrotate albo ustawic LOG_LEVEL=warn.
    </p>
  </section>

  <footer class="foot">
    <span>Projekt edukacyjny. Automatyzacja odtwarzania lamie regulamin Spotify.</span>
    <span>Podglad statyczny, dane sa zmyslone.</span>
  </footer>
</main>`;

const themeScript = `
<script>
  function motyw(wybor) {
    if (wybor === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = wybor;
  }
</script>`;

const panelScript = `${themeScript}
<script>
  // Przelaczanie zakladek. W prawdziwym panelu to osobne adresy obslugiwane
  // przez router Next.js, tutaj wszystko siedzi w jednym pliku.
  document.addEventListener('click', function (event) {
    var link = event.target.closest('[data-widok]');
    if (!link) return;
    event.preventDefault();

    var wybrany = link.dataset.widok;

    document.querySelectorAll('.view').forEach(function (section) {
      section.hidden = section.id !== 'widok-' + wybrany;
    });

    document.querySelectorAll('.nav a').forEach(function (item) {
      if (item.dataset.widok === wybrany) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });

    window.scrollTo(0, 0);
  });
</script>`;

writeFileSync(
  resolve(root, 'podglad-login.html'),
  document('Podglad logowania, spotify-wrapped-boost', loginBody, themeScript),
  'utf8',
);

writeFileSync(
  resolve(root, 'podglad-panel.html'),
  document('Podglad panelu, spotify-wrapped-boost', panelBody, panelScript),
  'utf8',
);

console.log('Zapisano podglad-login.html i podglad-panel.html');
