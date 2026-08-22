# spotify-wrapped-boost

[![CI](https://github.com/wojtoteka/spotify-wrapped-boost/actions/workflows/ci.yml/badge.svg)](https://github.com/wojtoteka/spotify-wrapped-boost/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Next.js](https://img.shields.io/badge/Next.js-15-000000?logo=next.js&logoColor=white)](https://nextjs.org)
[![Playwright](https://img.shields.io/badge/Playwright-Chrome%20%2B%20Widevine-2EAD33?logo=playwright&logoColor=white)](https://playwright.dev)

Automat, który odtwarza wybrane playlisty Spotify na serwerze i robi to tak, żeby
wyglądało to jak słuchanie przez człowieka: losowe długości sesji, przerwy, cisza
nocna, limit dobowy i ważony dobór playlist. W komplecie panel webowy ze
statystykami, edytorem playlist i ręcznym wstrzymywaniem.

**Dla kogo:** dla osób, które chcą zobaczyć, jak wygląda sterowanie web playerem
Spotify z poziomu Playwrighta — od DRM/Widevine, przez Spotify Connect, po pracę
24/7 pod PM2. Projekt jest w całości po polsku: komentarze, logi, panel
i dokumentacja.

---

## ⚠️ Przeczytaj zanim uruchomisz

**To jest projekt edukacyjny.** Automatyzowanie odtwarzania po to, żeby nabić
statystyki, narusza [Regulamin Spotify](https://www.spotify.com/legal/end-user-agreement/)
— punkt o „artificial streaming". Realne konsekwencje:

- Spotify wykrywa takie wzorce i **może zawiesić lub skasować konto**,
- sztuczne odtworzenia bywają **wykluczane z Wrapped** i z rozliczeń,
- każde odtworzenie przesuwa realne pieniądze w puli tantiem — to nie jest
  działanie bez ofiar.

Żadne z zabezpieczeń w tym repozytorium nie daje gwarancji, że odtwarzanie
zostanie uznane za naturalne. Robisz to na własne konto i własną odpowiedzialność.

---

## Spis treści

- [Kluczowe funkcje](#kluczowe-funkcje) · [Stack technologiczny](#stack-technologiczny) · [Jak to działa](#jak-to-działa)
- [Wymagania](#wymagania) · [Instalacja](#instalacja) · [Konfiguracja](#konfiguracja)
- [Playlisty](#playlisty-i-procenty) · [Uruchamianie](#uruchamianie) · [Panel](#panel)
- [Kontrola przez Spotify API](#kontrola-przez-spotify-api) · [Powiadomienia](#powiadomienia-webhook)
- [Struktura projektu](#struktura-projektu) · [Testy i CI](#testy-i-ci) · [Rozwiązywanie problemów](#rozwiązywanie-problemów)
- [Rozwój projektu](#rozwój-projektu) · [Licencja](#licencja) · [Autor](#autor)

---

## Kluczowe funkcje

| Funkcja | Opis |
|---|---|
| **Logowanie bez hasła** | Kod jednorazowy z e-maila; sesja przeżywa restart, więc kod podaje się raz |
| **Ważone losowanie playlist** | `chance` w procentach na playlistę, bez powtórek pod rząd |
| **Realistyczny rytm** | Sesje z rozkładu normalnego, mikro-pauzy, pomijanie utworów, przewijanie |
| **Cisza nocna z jitterem** | Granice przesuwają się codziennie o losową wartość |
| **Twardy limit dobowy** | Sufit minut, którego nie da się przekroczyć nawet przy złej konfiguracji |
| **Ustępowanie miejsca** | Gdy zaczniesz słuchać sam, program milknie i nigdy nie przejmuje cudzego odtwarzania |
| **Kontrola przez Web API** | Sprawdza u Spotify, czy odtwarzanie faktycznie trafia do historii — nie tylko czy „wygląda na grające" |
| **Persony urządzeń** | Głośnik, słuchawki, telefon — każda kształtuje inny wzorzec słuchania |
| **Panel webowy** | Pulpit na żywo, statystyki, edytor `music.json`, podgląd logów, start/stop/restart workera |
| **Powiadomienia** | Webhook na Discorda (lub dowolny endpoint JSON) przy awariach i prośbie o kod |
| **Praca 24/7** | PM2 + Xvfb, odporność na błędy, stan utrwalany na dysku |

## Stack technologiczny

| Warstwa | Technologia |
|---|---|
| Worker | Node.js ≥ 20, TypeScript 5.7 (ESM, `strict`), `playwright-core` + Google Chrome |
| Panel | Next.js 15 (App Router), React 19, Auth.js 5 (credentials + bcrypt) |
| Baza | MySQL 8 / MariaDB 10.5+ przez `mysql2` |
| Walidacja | Zod — schemat `.env` i `music.json` |
| Uruchomienie | PM2 (`ecosystem.config.cjs`), Xvfb na serwerze |

## Jak to działa

```
┌──────────────┐   tabela control    ┌──────────────┐
│    PANEL     │ ──────────────────► │    WORKER    │
│  (Next.js)   │                     │  (Node.js)   │
│              │ ◄────────────────── │              │
└──────┬───────┘  worker_status,     └──────┬───────┘
       │          listening_sessions,       │  Playwright
       │          track_plays, events       │  + Chrome (Widevine)
       │                                    ▼
       │  music.json (odczyt/zapis)   ┌──────────────┐
       └───────────────────────────►  │   Spotify    │
                                      │  Web Player  │
                                      └──────────────┘
```

Panel i worker to **dwa osobne procesy, które nie rozmawiają po sieci**. Wszystko
idzie przez bazę: panel zapisuje polecenie do tabeli `control`, worker odpytuje ją
co `CONTROL_POLL_SECONDS`. Dzięki temu polecenie przetrwa restart którejkolwiek
ze stron.

Wyjątkiem jest **uruchamianie i zatrzymywanie procesu** — zatrzymany worker
niczego nie odpytuje, więc panel czyta plik blokady `data/worker.lock` i startuje
proces bezpośrednio. Wymaga to, żeby panel i worker stały na tej samej maszynie.

Worker uruchomiony z panelu **kończy pracę razem z nim**: dostaje `SWB_OWNER_PID`,
sprawdza go co 3 sekundy i po zniknięciu panelu zamyka się tą samą drogą co po
`Ctrl+C` — domyka sesję, zapisuje statystyki, zwalnia blokadę. Workera
uruchomionego osobno (`npm start`, PM2) to nie dotyczy; tak wygląda praca 24/7
na serwerze.

`music.json` jest wspólny — panel go zapisuje, worker śledzi czas modyfikacji
co 10 sekund i przeładowuje listę **bez restartu**.

### Dlaczego zwykły Chrome, a nie tryb headless

Spotify odtwarza muzykę przez EME/Widevine (DRM). Chromium dostarczany
z Playwrightem nie ma modułu Widevine, a tryb headless psuje go nawet
w prawdziwym Chrome. Dlatego zależnością jest `playwright-core` (nie pobiera
własnych przeglądarek), na serwerze instaluje się `google-chrome-stable`,
a Chrome działa normalnie w oknie — tyle że na wirtualnym ekranie Xvfb, którego
nikt nie ogląda.

Na Windowsie Xvfb nie istnieje, więc przy `HIDE_BROWSER_WINDOW=true` okno zjeżdża
poza obszar monitorów i znika z paska zadań oraz Alt+Tab. Okno dalej się renderuje
— celowo **nie** jest minimalizowane, bo Chrome przestałby rysować klatki
i interfejs web playera potrafiłby zamarznąć.

## Wymagania

| Element | Wersja | Uwagi |
|---|---|---|
| Node.js | ≥ 20 (zalecane 22) | |
| Google Chrome | dowolna aktualna | **nie** Chromium — brak Widevine |
| Xvfb | dowolna | wirtualny ekran, tylko na serwerze |
| Spotify | **Premium** | konto darmowe dostaje reklamy i ograniczenia web playera |
| MySQL / MariaDB | 8.0 / 10.5+ | tylko przy `PANEL=true` |
| RAM | ~1 GB wolnego | Chrome plus panel |

> **Uwaga o systemie plików:** na exFAT (pendrive, dysk przenośny) `readlink`
> zwraca `EISDIR` zamiast `EINVAL`, na czym potykał się build panelu. Skrypty
> panelu doładowują poprawkę `panel/scripts/exfat-readlink-fix.cjs`, ale na
> dłuższą metę lepiej trzymać projekt na ext4 albo NTFS.

## Instalacja

### Serwer (Debian 12 / Ubuntu 22.04+)

```bash
git clone https://github.com/wojtoteka/spotify-wrapped-boost.git
cd spotify-wrapped-boost

# Node 22, Google Chrome, Xvfb, PM2 i opcjonalnie MariaDB. Skrypt jest idempotentny.
sudo bash scripts/setup-vps.sh
```

Dalej już jako zwykły użytkownik:

```bash
cp .env.example .env
nano .env              # minimum: SPOTIFY_EMAIL

npm ci
npm run build
npm run check          # kontrola konfiguracji, nic nie uruchamia
npm run login          # jednorazowe logowanie kodem z e-maila
```

Przy `PANEL=true` dochodzi jeszcze baza i konto do panelu:

```bash
npm run db:init                                   # tabele (idempotentne)
npm run panel:user -- ty@example.com twoje-haslo  # konto do panelu
npm --prefix panel ci
npm --prefix panel run build
```

Start pod PM2:

```bash
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup     # start po restarcie maszyny
pm2 logs swb-worker
```

### Lokalnie (Windows / macOS / Linux)

To samo bez `setup-vps.sh` i bez PM2 — wystarczy Node ≥ 20 i zainstalowany
Google Chrome:

```bash
git clone https://github.com/wojtoteka/spotify-wrapped-boost.git
cd spotify-wrapped-boost
npm ci
cp .env.example .env       # Windows: copy .env.example .env
npm run check
npm run login
npm run dev                # worker prosto ze zrodel (tsx)
```

## Konfiguracja

Cała konfiguracja siedzi w jednym pliku `.env` — również ustawienia panelu.
Wzorzec z komentarzami to [`.env.example`](.env.example). Poniżej skrót
najważniejszych zmiennych.

> **Nigdy nie commituj `.env`.** Plik jest w `.gitignore` razem z `data/`
> i `logs/`. Sekrety (`AUTH_SECRET`, `DB_PASSWORD`, `WEBHOOK_URL`,
> `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REFRESH_TOKEN`) trzymaj wyłącznie tam.

### Konto

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `SPOTIFY_EMAIL` | — | **wymagane.** Adres konta Spotify |
| `SPOTIFY_PASSWORD` | puste | Puste = logowanie kodem z e-maila (zalecane) |

### Rytm dnia

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `SESSION_MIN_MINUTES` / `SESSION_MAX_MINUTES` | 35 / 110 | Długość jednej sesji |
| `BREAK_MIN_MINUTES` / `BREAK_MAX_MINUTES` | 7 / 40 | Przerwa między sesjami |
| `LONG_BREAK_EVERY_SESSIONS` | 4 | Co ile sesji dłuższa przerwa |
| `LONG_BREAK_MIN_MINUTES` / `..._MAX_...` | 70 / 180 | Długość dłuższej przerwy |
| `MICRO_PAUSE_CHANCE` | 0.18 | Szansa na krótką pauzę w trakcie słuchania |
| `MICRO_PAUSE_MIN_SECONDS` / `..._MAX_...` | 20 / 210 | Długość takiej pauzy |
| `SKIP_TRACK_CHANCE` | 0.12 | Szansa na pominięcie utworu |
| `DAILY_MAX_LISTEN_MINUTES` | 600 | Twardy limit minut na dobę |
| `QUIET_HOURS_START` / `QUIET_HOURS_END` | 01:30 / 08:20 | Cisza nocna |
| `QUIET_HOURS_JITTER_MINUTES` | 40 | Codzienne losowe przesunięcie granic |
| `ACTIVE_HOURS_ENABLED` | `false` | `true` = gra **wyłącznie** w oknie godzin pracy; wyłącza `QUIET_HOURS_*` |
| `ACTIVE_HOURS_START` / `ACTIVE_HOURS_END` | 00:00 / 08:00 | Okno pracy, może przechodzić przez północ |
| `ACTIVE_HOURS_JITTER_MINUTES` | 0 | Codzienne przesunięcie granic okna |

Godziny pracy i cisza nocna opisują tę samą dobę z dwóch stron, więc obowiązuje
dokładnie jedna z nich. Sesja nigdy nie przekroczy końca okna, a poniżej 5 minut
budżetu nowa sesja się nie zaczyna. `npm run check` wypisuje, które ustawienie
jest aktywne, i ostrzega, gdy limit dobowy zjada ponad 85% doby.

### Losowanie i zachowanie

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `NO_REPEAT_WINDOW` | 1 | Ile ostatnich playlist jest zablokowanych |
| `SHUFFLE` | `true` | Tryb losowy w playliście |
| `PERSONAS_ENABLED` | `true` | Persony urządzeń |
| `SEEK_ENABLED` | `true` | Przewijanie w obrębie utworu |
| `YIELD_ON_FOREIGN_DEVICE` | `true` | Ustępowanie, gdy słuchasz sam |
| `YIELD_RECHECK_MINUTES` | 10 | Co ile sprawdzać, czy można wrócić |

### Przeglądarka

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `HEADLESS` | `false` | **Zostaw `false`** — Widevine nie działa bezokiennie |
| `HIDE_BROWSER_WINDOW` | `true` | Windows: okno poza ekranem i bez paska zadań |
| `BROWSER_CHANNEL` | `chrome` | `chrome`, `chrome-beta` albo `msedge` |
| `CHROME_EXECUTABLE_PATH` | puste | Ręczna ścieżka, gdy autowykrywanie zawiedzie |
| `MUTE_AUDIO` | `true` | Wyciszenie na poziomie przeglądarki |
| `NO_SANDBOX` | `true` | Wymagane, gdy proces działa jako root |
| `PROFILE_DIR` | `./data/profile` | Trwały profil, tu żyje sesja logowania |

### Panel i baza

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `PANEL` | `false` | `true` włącza panel i wymusza `DB_ENABLED=true` |
| `PANEL_PORT` / `PANEL_HOST` | 3000 / 127.0.0.1 | `0.0.0.0` wystawia panel do sieci |
| `AUTH_SECRET` | — | Sekret sesji, wygeneruj: `openssl rand -base64 32` |
| `AUTH_URL` | `http://127.0.0.1:3000` | Adres, pod którym panel jest widoczny |
| `CONTROL_POLL_SECONDS` | 15 | Jak szybko worker reaguje na polecenia z panelu |
| `DB_ENABLED` | `false` | Zapis historii do bazy |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | — | Dostęp do bazy |

### Pozostałe

Zmienne `SPOTIFY_API_*` oraz `WEBHOOK_*` / `DISCORD_USER_ID` opisane są
w rozdziałach [Kontrola przez Spotify API](#kontrola-przez-spotify-api)
i [Powiadomienia webhook](#powiadomienia-webhook). Ścieżki i logi:
`MUSIC_FILE`, `DATA_DIR`, `LOG_FILE`, `LOG_LEVEL`, `TZ`, `OTP_FILE`.

## Playlisty i procenty

`music.json` — obok każdej playlisty wpisujesz `chance`, czyli procentową szansę
wylosowania. Wartości nie muszą sumować się do 100, program je znormalizuje.

```json
{
  "playlists": [
    {
      "name": "Top 50 - Polska",
      "url": "https://open.spotify.com/playlist/37i9dQZEVXbN6itCcaL3Tt",
      "chance": 20,
      "enabled": true
    },
    {
      "name": "Wieczorne granie",
      "url": "https://open.spotify.com/playlist/<id-twojej-playlisty>",
      "chance": 15,
      "enabled": true,
      "minMinutes": 40,
      "maxMinutes": 130
    }
  ]
}
```

- `enabled: false` wyłącza playlistę bez kasowania wpisu,
- `minMinutes` / `maxMinutes` nadpisują globalną długość sesji dla tej playlisty,
- parametry śledzące (`?si=...`) są obcinane automatycznie,
- plik można edytować z panelu — worker przeładuje go bez restartu.

## Uruchamianie

| Polecenie | Co robi |
|---|---|
| `npm run check` | Kontrola konfiguracji i połączeń, nic nie uruchamia |
| `npm run login` | Jednorazowe logowanie i zapis sesji |
| `npm run spotify:auth` | Jednorazowe wydanie kluczy do Web API |
| `npm run webhook:test` | Wysyła wiadomość próbną na skonfigurowany webhook |
| `npm run dev` | Worker prosto ze źródeł (tsx) |
| `npm run build` → `npm start` | Worker z `dist/` |
| `npm run stop` | Zatrzymuje workera, gdziekolwiek go uruchomiono |
| `npm run db:init` | Zakłada/aktualizuje tabele (idempotentne) |
| `npm run panel:user -- <e-mail> <hasło>` | Zakłada lub zmienia konto do panelu |
| `npm run panel:dev` / `panel:build` / `panel:start` | Panel Next.js |
| `npm test` | Testy jednostkowe logiki (bez konta i bez sieci) |
| `npm run test:watch` | To samo, ale w trybie ciągłym przy edycji |
| `npm run typecheck` | `tsc --noEmit` dla źródeł i testów |
| `npm run podglad` | Regeneruje statyczne podglądy HTML |

### Przykład: pierwsze uruchomienie

`npm run check` przechodzi po kolei przez konfigurację, playlisty, harmonogram
doby, symulację zachowań, Web API, webhook, panel z bazą i katalogi — każdy wiersz
oznaczony jako `[ok]`, `[!]` (ostrzeżenie) albo `[x]` (błąd):

```console
$ npm run check

Konfiguracja (.env)
-------------------
  [ok]  E-mail konta: t***@example.com
  [ok]  Strefa czasowa: Europe/Warsaw
  [ok]  Przegladarka: chrome (headless: false)

Playlisty (music.json)
----------------------
  [ok]  Top 50 - Polska              20.0 %
        https://open.spotify.com/playlist/37i9dQZEVXbN6itCcaL3Tt
```

Sam worker loguje w formacie `data godzina POZIOM [zakres] komunikat`:

```console
$ npm run dev
2026-08-22 19:04:11 INFO  [app] spotify-wrapped-boost, projekt edukacyjny
2026-08-22 19:04:11 INFO  [app] Strefa czasowa: Europe/Warsaw | PID: 18244
2026-08-22 19:04:19 INFO  [app:run] Widevine dziala (com.widevine.alpha)
2026-08-22 19:04:26 INFO  [app:run] Wylosowano playliste "Top 50 - Polska", sesja 72 min
```

### Kod z e-maila na serwerze bez konsoli

Worker czekający na kod zapisuje o tym w logu i wysyła powiadomienie. Kod można
podać, wpisując go do pliku wskazanego przez `OTP_FILE` (domyślnie
`data/otp.txt`) — działa też pod PM2, gdzie nie ma terminala.

## Panel

Ustaw `PANEL=true` i `DB_ENABLED=true`, załóż tabele (`npm run db:init`) i konto
(`npm run panel:user -- e-mail hasło`).

| Zakładka | Zawartość |
|---|---|
| **Pulpit** | Stan na żywo (co 5 s), aktualny utwór, playlista i urządzenie, minuty na tle limitu, ostatnie sesje, pauza na 5/10/30/60 min lub własny czas |
| **Proces** | Start, stop i restart workera z przeglądarki; PID, właściciel procesu, wpis w dzienniku zdarzeń przy każdym poleceniu |
| **Statystyki** | Łączne minuty, najczęstsze utwory i playlisty, podział na urządzenia, słupki dzień po dniu; zakres 7 / 30 / 90 dni lub cała historia |
| **Playlisty** | Edytor `music.json` z podglądem realnych procentów i kopią `.bak` przed zapisem |
| **Logi** | Ostatnie 400 linii pliku logu z filtrem po poziomie oraz zdarzenia z bazy |

Zatrzymanie zaczyna się od **prośby, nie od ubicia**: panel zostawia workerowi
plik `data/worker.stop`, a ten zamyka się sam — domyka sesję, zapisuje statystyki,
zamyka przeglądarkę. Działa tak samo na Windowsie, który sygnałów nie zna. Worker,
który nie odpowie w 45 sekund, kończy się twardo.

**Restart** jest tu po coś konkretnego: prawie wszystko z `.env` (godziny pracy,
limit dobowy, powiadomienia, klucze API) worker czyta **raz, przy starcie**.

Minuty trafiają do bazy **w trakcie sesji**, przy każdym sprawdzeniu stanu
odtwarzania, a nie dopiero na jej koniec — dzięki temu kafelki pokazują prawdę
w trakcie dwugodzinnej sesji, a nagłe ubicie procesu nie zabiera całego jej
dorobku.

> Pod PM2 albo systemd zatrzymanie z panelu zadziała tylko na chwilę — nadzorca
> podniesie proces z powrotem. Tam używaj `pm2 stop swb-worker`, a panelu do pauzy.
> Z tego samego powodu na serwerze uruchamiaj workera przez PM2, a nie przyciskiem
> w panelu: proces wystartowany z panelu jest do niego przypisany.

### Dostęp do panelu

Domyślnie `PANEL_HOST=127.0.0.1` — panel nie wychodzi poza serwer. Najprościej
dostać się do niego tunelem SSH:

```bash
ssh -L 3000:127.0.0.1:3000 uzytkownik@adres-serwera
# potem http://127.0.0.1:3000 na swoim komputerze
```

Przy `PANEL_HOST=0.0.0.0` postaw panel za reverse proxy z HTTPS i ogranicz dostęp
firewallem. Panel wysyła `X-Frame-Options: DENY`, `noindex` i nie ujawnia, czy
dany adres e-mail istnieje, ale to nie zastępuje szyfrowania połączenia.

### Podgląd bez uruchamiania

W repozytorium leżą dwa samodzielne pliki HTML — otwierasz je podwójnym
kliknięciem, bez bazy, workera i Next.js:

| Plik | Co pokazuje | Na żywo |
|---|---|---|
| [`podglad-panel.html`](podglad-panel.html) | Cały panel, wszystkie zakładki, przełączane na górze | [demo](https://wojtoteka.github.io/spotify-wrapped-boost/podglad/podglad-panel.html) |
| [`podglad-login.html`](podglad-login.html) | Ekran logowania wraz z komunikatem błędu | [demo](https://wojtoteka.github.io/spotify-wrapped-boost/podglad/podglad-login.html) |

Oba mają działający przełącznik motywu jasny/ciemny, dane są zmyślone, a arkusz
stylów jest wklejany bez zmian z `panel/src/app/globals.css`. Po zmianach
w stylach: `npm run podglad`.

## Kontrola przez Spotify API

Reszta programu wie o odtwarzaniu tylko tyle, ile widzi w karcie przeglądarki.
To nie odpowiada na kluczowe pytanie: **czy Spotify to zalicza**. Web player
potrafi wyglądać na grający, gdy strumień dawno padł albo historia po stronie
Spotify w ogóle nie przyrasta.

Przy `SPOTIFY_API_ENABLED=true` program pyta o to samo Spotify i porównuje obie
odpowiedzi. Uprawnienia są **wyłącznie do odczytu** — przez API nic nie jest
sterowane.

| Kontrola | Kiedy | Co wykrywa |
|---|---|---|
| `GET /v1/me` | raz przy starcie | konto bez Premium |
| `GET /v1/me/player` | co `SPOTIFY_API_CHECK_MINUTES` | Spotify nie widzi urządzenia albo widzi odtwarzanie jako zatrzymane |
| `GET /v1/me/player/recently-played` | jw. | **nic nie trafia do historii** — jedyna kontrola odpowiadająca na właściwe pytanie |

Werdykt trafia do logu, do panelu, do dziennika zdarzeń i — gdy sprawa jest
poważna — na webhooka. Po `SPOTIFY_API_FAIL_LIMIT` potwierdzonych problemach
z rzędu program przerywa sesję i stawia przeglądarkę od nowa
(`SPOTIFY_API_AUTO_RECOVER=false` zostawia samo zgłoszenie). Nieudane zapytanie
**nie jest** oskarżeniem — zerwana sieć daje werdykt „brak kontaktu z Web API"
i nie liczy się do serii problemów.

Utwór trafia do historii Spotify po jakichś 30 sekundach grania, a sam wpis
potrafi się spóźnić o kilka minut — dlatego werdykt zapada dopiero po
`SPOTIFY_API_SCROBBLE_GRACE_MINUTES` (domyślnie 25) ciszy w historii.

### Wydanie kluczy, raz

1. [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) → **Create app**.
2. W ustawieniach aplikacji dodaj Redirect URI: `http://127.0.0.1:8888/callback`
   — musi być **znak w znak** taki sam jak `SPOTIFY_REDIRECT_URI`. Spotify nie
   przyjmuje już `localhost`, tylko `127.0.0.1`.
3. Client ID i Client secret przepisz do `.env`.
4. Uruchom `npm run spotify:auth` — skrypt wypisze link do strony zgody, poczeka
   na powrót przeglądarki i poda gotową linijkę `SPOTIFY_REFRESH_TOKEN=...`.

Token nie wygasa sam z siebie, więc robi się to jeden raz. Na serwerze bez
przeglądarki przekieruj port tunelem:
`ssh -L 8888:127.0.0.1:8888 uzytkownik@adres-serwera`.

## Powiadomienia webhook

Program pracuje bez nadzoru, więc awarie widać dopiero wtedy, gdy ktoś zajrzy do
logu. Webhook odwraca tę kolejność — to program zgłasza się sam.

```env
WEBHOOK_ENABLED=true
WEBHOOK_URL=<adres-webhooka-z-discorda>
DISCORD_USER_ID=<twoje-id-uzytkownika-same-cyfry>
WEBHOOK_MIN_LEVEL=warn
```

Sprawdzenie: `npm run webhook:test`.

Wysyłane zdarzenia to m.in. `otp_required` (program **stoi** i czeka na kod),
`login_failed`, `drm_missing`, `cycle_error`, `cooldown`, `db_error`, `fatal`
oraz — przy `WEBHOOK_MIN_LEVEL=info` — zwykły rytm pracy (`quiet_hours`,
`daily_limit`, `device_conflict`).

Ten sam rodzaj zdarzenia jest wysyłany najwyżej raz na `WEBHOOK_COOLDOWN_MINUTES`,
więc awaria w pętli nie zasypie kanału. Wysyłka idzie w tle i nigdy nie wstrzymuje
odtwarzania. `WEBHOOK_FORMAT=json` wysyła surowy obiekt
(`level`, `kind`, `title`, `message`, `fields`, `timestamp`) na dowolny endpoint —
do własnego bota, n8n albo czegokolwiek, co przyjmuje POST z JSON-em.

## Zabezpieczenia i persony

Reguły, które mają utrudnić rozpoznanie automatu — to **utrudnienia, nie
gwarancje**: cisza nocna z losowym przesunięciem granic, twardy limit dobowy,
długości sesji z rozkładu normalnego, dłuższe przerwy co kilka sesji, brak
powtórek playlisty pod rząd, ustępowanie innym urządzeniom, blokada drugiej
instancji i stan zapisywany na dysk.

Przy `PERSONAS_ENABLED=true` każda sesja dostaje wylosowaną personę (głośnik,
słuchawki douszne, telefon, laptop, telewizor). Persona zmienia **styl słuchania**:
głośnik gra długo i bez skakania po utworach, telefon to krótkie zrywy i dużo
przewijania, a sprzęt pasujący do pory dnia ma trzykrotnie większą szansę.

> **Uczciwie:** nazwy urządzenia w Spotify Connect **nie da się podmienić**
> z poziomu web playera — Spotify zawsze zaraportuje „Web Player (Chrome)".
> Persona nie kłamie co do sprzętu; kształtuje wyłącznie wzorzec zachowania.

## Struktura projektu

```
.
├── src/                      worker
│   ├── config/               walidacja .env (Zod) i music.json
│   ├── core/
│   │   ├── browser.ts        uruchomienie Chrome + test Widevine
│   │   ├── window.ts         chowanie okna Chrome na Windowsie
│   │   ├── auth.ts           logowanie (kod z e-maila / hasło)
│   │   ├── player.ts         sterowanie web playerem
│   │   ├── spotify-api.ts    klient Web API, druga opinia o odtwarzaniu
│   │   ├── health.ts         kontrola: czy Spotify to widzi i zalicza
│   │   ├── persona.ts        persony urządzeń
│   │   ├── picker.ts         losowanie ważone + blokada powtórek
│   │   ├── scheduler.ts      cisza nocna, godziny pracy, przerwy, limit
│   │   ├── state.ts          trwały stan między restartami
│   │   └── orchestrator.ts   główna pętla
│   ├── db/                   schemat SQL i zapis historii
│   ├── util/                 logger, losowość, czas, blokada, OTP, webhook,
│   │                          nadzór panelu (owner) i zatrzymanie (stop)
│   └── cli/                  check, stop, login, spotify:auth, db:init,
│                              panel:user, webhook:test
├── panel/                    panel Next.js 15
│   └── src/
│       ├── app/              strony i trasy API
│       ├── components/       pulpit, edytor playlist
│       └── lib/              auth, baza, statystyki, sterowanie
├── tests/                    testy jednostkowe (node:test + tsx)
│   ├── config/               music.json
│   ├── core/                 picker, persona, scheduler, state, Web API
│   ├── util/                 czas, losowość, blokada, stop, postęp, webhook
│   └── helpers/              atrapy: logger, katalog tymczasowy, konfiguracja
├── .github/workflows/ci.yml  typy + testy + build (Node 20 i 22) oraz panel
├── scripts/setup-vps.sh      przygotowanie serwera
├── scripts/test.mjs          uruchamianie testów (jednakowo na Windows i CI)
├── ecosystem.config.cjs      PM2: Xvfb + worker + panel
├── music.json                playlisty i procenty
└── .env.example              wzorzec konfiguracji
```

## Testy i CI

```bash
npm test                         # wszystkie testy
npm run test:watch               # w trybie ciągłym
npm test -- --test-name-pattern "okno"   # tylko pasujące nazwą
```

Testy chodzą na wbudowanym runnerze Node (`node --test`) i na `tsx`, więc nie ma
tu żadnej dodatkowej zależności ani osobnego kroku budowania. Pliki leżą
w [`tests/`](tests/) i odpowiadają układem katalogom `src/`.

Sprawdzana jest logika, która potrafi zepsuć dobę pracy po cichu:

| Obszar | Co konkretnie |
| --- | --- |
| [`util/time`](tests/util/time.test.ts) | okna przechodzące przez północ, parsowanie `HH:MM`, przerywalne czekanie, limity czasu |
| [`core/scheduler`](tests/core/scheduler.test.ts) | cisza nocna i godziny pracy (raz wylosowane granice przeżywają restart), przerwy, limit dobowy |
| [`core/state`](tests/core/state.test.ts) | zmiana doby, cofanie pustej sesji, odporność na uszkodzony `state.json` |
| [`core/picker`](tests/core/picker.test.ts) | wagi i blokada powtórek, w tym przypadki, w których nie ma czego losować |
| [`core/persona`](tests/core/persona.test.ts) | poprawność katalogu person i zakresy po przemnożeniu przez mnożniki |
| [`config/playlists`](tests/config/playlists.test.ts) | normalizacja procentów i komunikaty błędów `music.json` |
| [`util/lock`](tests/util/lock.test.ts), [`util/stop`](tests/util/stop.test.ts) | blokada instancji (osierocona vs żywa) i imienna prośba o zatrzymanie |
| [`util/notifier`](tests/util/notifier.test.ts) | wyciszanie powtórek, progi poziomów, kształt wiadomości dla Discorda |

Czego testy **nie** dotykają: przeglądarki, Widevine, logowania, bazy i sieci.
Te warstwy wymagają prawdziwego konta Premium, więc ich weryfikacja pozostaje
ręczna — `npm run check` i uruchomienie workera na żywym koncie.

[CI](.github/workflows/ci.yml) robi przy każdym pushu i pull requeście dokładnie
to samo, co da się zrobić bez konta: kontrolę typów, testy i budowę `dist/` na
Node 20 i 22, a osobnym zadaniem kontrolę typów panelu.

## Rozwiązywanie problemów

<details>
<summary><b>Muzyka gra dalej po zamknięciu panelu</b></summary>

Worker uruchomiony z panelu nie ma własnego okna, a przeglądarka jest ukryta poza
ekranem. Zatrzymuje go `npm run stop` z katalogu głównego — działa na każdego
workera i zawsze prosi najpierw o porządne zamknięcie: sesja zostaje domknięta,
statystyki zapisane, przeglądarka zamknięta. Menedżer zadań tego nie zrobi.

Jeśli to się w ogóle zdarzyło, worker pochodzi ze starszego `dist/`: panel
uruchamia `dist/index.js`, a nie źródła, więc po każdej zmianie w `src/` potrzebny
jest `npm run build`.
</details>

<details>
<summary><b>Muzyka nie startuje, w logach <code>Nie udalo sie uruchomic odtwarzania</code></b></summary>

Program sam testuje DRM i wypisuje `Widevine dziala (com.widevine.alpha)` albo
błąd z powodem.

- Błąd Widevine → sprawdź, czy uruchamia się prawdziwy Chrome
  (`google-chrome-stable --version`), a nie Chromium, czy `HEADLESS=false` i czy
  w katalogu Chrome istnieje podkatalog `WidevineCdm`.
- Widevine działa, a muzyka stoi → to niemal na pewno konto bez Premium.

> Modyfikując `browser.ts`: nie dodawaj własnej flagi `--disable-features` — Chrome
> honoruje wyłącznie **ostatnie** wystąpienie tego przełącznika, więc własna lista
> kasuje całą listę Playwrighta. Nie przywracaj też `--disable-component-update`:
> to on blokuje rejestrację modułu Widevine i przez niego odtwarzanie nie rusza.
</details>

<details>
<summary><b>Program przy każdym starcie prosi o kod z e-maila</b></summary>

Nośnikiem sesji jest `data/auth-state.json`, a nie profil Chrome — Spotify wydaje
`sp_dc` i `sp_key` jako ciasteczka sesyjne, których przeglądarka z zasady nie
zapisuje na dysk. Program zamienia je na trwałe i zrzuca do tego pliku przy
logowaniu oraz przed każdym zamknięciem przeglądarki. Sprawdź w logu linię
`Wczytano zapisana sesje (N ciasteczek Spotify)` i uprawnienia do zapisu
w `DATA_DIR`.
</details>

<details>
<summary><b>Panel nie loguje: <code>CallbackRouteError</code>, <code>connect ETIMEDOUT</code></b></summary>

Panel trzyma konta w tej samej bazie co historię odtwarzania, więc bez niej nie ma
kogo zalogować. `npm run check` → wiersz „Panel i baza danych" poda konkretny
powód. Najczęstsza przyczyna to nieaktualny `DB_HOST` — jeśli baza stoi na maszynie
wirtualnej z DHCP, wpisz nazwę hosta zamiast adresu IP. Po zmianie `.env`
zrestartuj panel, bo zmienne czyta raz przy starcie.
</details>

<details>
<summary><b>Panel stoi, w logach <code>Unknown column</code> albo <code>doesn't exist</code></b></summary>

Baza odpowiada, ale ma starszy schemat niż kod — najczęściej po aktualizacji, która
dołożyła kolumnę. Worker gra dalej, tylko nie ma gdzie zapisać statusu, więc panel
zamarza na ostatniej migawce. Naprawa: `npm run db:init` (bezpieczne przy każdym
powtórzeniu). Worker podniesie się sam w ciągu kilku minut, bez restartu.
</details>

<details>
<summary><b>Pozostałe</b></summary>

- **Worker startuje i od razu kończy z kodem 3** — działa druga instancja. Sprawdź
  `pm2 list`; jeśli żadnej nie ma, skasuj osierocony `data/worker.lock`.
- **`Nie znalazlem pola na adres e-mail`** — Spotify zmienił formularz albo pokazał
  captchę. Uruchom `npm run login` z widocznym oknem (lokalnie albo przez VNC do
  Xvfb) i przejdź logowanie ręcznie.
- **Okno Chrome wyskakuje na pulpicie (Windows)** — sprawdź w logu z
  `LOG_LEVEL=debug` linie `[okno]`; blokada polityk PowerShella kończy się
  ostrzeżeniem `Skrypt chowajacy okno`. Ukrywanie omija świadomie `npm run login`,
  bo ręczne logowanie wymaga widocznego okna.
- **`Spotify odrzucilo klucze API`** — aplikacja skasowana albo secret wymieniony.
  Wydaj klucze od nowa (`npm run spotify:auth`) albo wyłącz `SPOTIFY_API_ENABLED`
  — odtwarzanie działa dalej bez kontroli.
- **`INVALID_CLIENT: Invalid redirect URI`** — adres w panelu Spotify musi być znak
  w znak taki sam jak `SPOTIFY_REDIRECT_URI`, razem ze ścieżką i portem.
- **Panel pokazuje „Brak kontaktu"** — worker nie zaktualizował statusu od 5 minut.
  `pm2 logs swb-worker`.
- **Panel nie chce się zbudować, `EISDIR: readlink`** — projekt leży na exFAT.
  Przenieś go na ext4 albo NTFS.
- **Godziny w logach się nie zgadzają** — ustaw `TZ` w `.env`, np. `Europe/Warsaw`.
</details>

## Rozwój projektu

Pull requesty są mile widziane — zwłaszcza poprawki selektorów po zmianach
w interfejsie Spotify, bo to one psują się najczęściej.

```bash
git checkout -b poprawka/krotki-opis
npm run typecheck                  # worker (źródła i testy)
npm test                           # testy jednostkowe
npm --prefix panel run typecheck   # panel
git commit -m "fix: krotki opis w trybie rozkazujacym"
```

Zasady, o które proszę:

- **Język** — komentarze, logi i komunikaty po polsku, bez znaków diakrytycznych
  w kodzie; diakrytyki tylko w dokumentacji i w interfejsie panelu.
- **Commit message** — `feat:` / `fix:` / `chore:` / `docs:` / `style:` plus zwięzły
  opis. W treści warto napisać **dlaczego**, nie tylko co.
- **TypeScript** — `strict` jest włączony i ma taki zostać; `npm run typecheck`
  musi przechodzić w obu projektach.
- **Testy** — logika bez przeglądarki i bez sieci ma mieć test w [`tests/`](tests/);
  poprawka błędu najchętniej razem z przypadkiem, który wcześniej się wywracał.
  Szczegóły w sekcji [Testy i CI](#testy-i-ci).
- **Bez sekretów** — nigdy nie commituj `.env`, `data/` ani `logs/`. Nie wrzucaj też
  realnych adresów webhooków ani prywatnych ID playlist.
- **Nowa zmienna w `.env`** — trafia w trzy miejsca naraz: do schematu
  w [`src/config/env.ts`](src/config/env.ts), do [`.env.example`](.env.example)
  i do tabeli w tym pliku.

Błędy i pomysły: [Issues](https://github.com/wojtoteka/spotify-wrapped-boost/issues).

## Licencja

[MIT](LICENSE) © 2026 Wojtoteka.

Licencja dotyczy **kodu**. Nie jest zgodą na łamanie regulaminu Spotify ani
zapewnieniem, że użycie tego programu jest bezpieczne dla Twojego konta.

## Autor

**Wojtoteka** — [github.com/wojtoteka](https://github.com/wojtoteka), [wojtoteka.ovh](https://wojtoteka.ovh/)

Pytania, błędy i propozycje zmian najlepiej zgłaszać przez
[Issues](https://github.com/wojtoteka/spotify-wrapped-boost/issues).
