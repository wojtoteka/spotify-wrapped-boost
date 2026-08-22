# spotify-wrapped-boost

Automat, który odtwarza wybrane playlisty Spotify na serwerze i robi to tak,
żeby wyglądało to jak słuchanie przez człowieka, z przerwami, ciszą nocną,
limitem dobowym i losowym doborem playlist. Do tego panel webowy ze
statystykami i ręcznym wstrzymywaniem.

Napisane w TypeScripcie: worker na Node.js + Playwright, panel na Next.js 15
z Auth.js, historia w MySQL/MariaDB.

---

## ⚠️ Przeczytaj zanim uruchomisz

**To jest projekt edukacyjny.** Automatyzowanie odtwarzania po to, żeby nabić
statystyki, narusza [Regulamin Spotify](https://www.spotify.com/legal/end-user-agreement/)
- punkt o „artificial streaming". Realne konsekwencje:

- Spotify wykrywa takie wzorce i **może zawiesić lub skasować konto**,
- sztuczne odtworzenia bywają **wykluczane z Wrapped** i z rozliczeń,
- każde odtworzenie przesuwa realne pieniądze w puli tantiem, to nie jest
  działanie bez ofiar.

Żadne z zabezpieczeń w tym repozytorium nie daje gwarancji, że odtwarzanie
zostanie uznane za naturalne. Robisz to na własne konto i własną
odpowiedzialność.

---

## Spis treści

- [Co to robi](#co-to-robi)
- [Jak to działa](#jak-to-działa)
- [Wymagania](#wymagania)
- [Instalacja na VPS](#instalacja-na-vps)
- [Konfiguracja](#konfiguracja)
- [Playlisty i procenty](#playlisty-i-procenty)
- [Godziny pracy](#godziny-pracy)
- [Powiadomienia na Discorda](#powiadomienia-na-discorda)
- [Kontrola przez Spotify API](#kontrola-przez-spotify-api)
- [Panel](#panel)
- [Podgląd bez uruchamiania](#podgląd-bez-uruchamiania)
- [Uruchamianie](#uruchamianie)
- [Zabezpieczenia](#zabezpieczenia)
- [Persony urządzeń](#persony-urządzeń)
- [Rozwiązywanie problemów](#rozwiązywanie-problemów)
- [Struktura projektu](#struktura-projektu)

---

## Co to robi

- Loguje się na Twoje konto Spotify, **kodem jednorazowym z e-maila**
  (albo hasłem, jeśli je podasz). Sesja zostaje w profilu przeglądarki, więc
  kod jest potrzebny raz.
- Losuje playlistę z `music.json` z uwzględnieniem **procentowej szansy**
  przypisanej każdej z nich. Ta sama playlista **nie zagra dwa razy pod rząd**.
- Gra sesję o losowej długości, robi krótkie przerwy w trakcie, czasem pomija
  utwór, czasem przewija w środku piosenki.
- Po sesji robi przerwę, co kilka sesji dłuższą.
- W nocy milknie, a granice ciszy **codziennie losowo się przesuwają**.
- Pilnuje twardego **limitu minut na dobę**.
- Kiedy zaczniesz słuchać sam na telefonie albo głośniku, **ustępuje** i
  sprawdza co 10 minut, czy może wrócić. Nigdy nie przejmuje odtwarzania siłą.
- Dźwięk jest wyciszony na poziomie przeglądarki, serwer nie potrzebuje karty
  dźwiękowej.
- **Sam sprawdza przez Spotify Web API, czy to wszystko ma sens**: czy konto ma
  Premium, czy Spotify widzi odtwarzanie i czy cokolwiek trafia do historii.
  Gdy przez kilka kontroli z rzędu coś się nie zgadza, przerywa sesję i stawia
  przeglądarkę od nowa, zamiast grać w próżnię do rana.
- Przy `PANEL=true` dostajesz panel: co teraz gra, ile minut dziś, najczęściej
  odtwarzane utwory i playlisty, edytor `music.json`, podgląd logów oraz
  wstrzymanie na 5 / 10 / 30 / 60 minut, własny czas albo bezterminowo.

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

Panel i worker to **dwa osobne procesy**, które nie rozmawiają po sieci.
Wszystko idzie przez bazę: panel zapisuje polecenie do tabeli `control`,
worker odpytuje ją co kilkanaście sekund. Dzięki temu polecenie przetrwa
restart którejkolwiek ze stron, a panel nie musi wiedzieć, gdzie stoi worker.

Jeden wyjątek to **uruchamianie i zatrzymywanie samego procesu** workera.
Tego nie da się załatwić przez bazę - zatrzymany worker nie odpytuje niczego -
więc panel robi to bezpośrednio: czyta plik blokady `data/worker.lock`, żeby
wiedzieć, czy proces żyje, i startuje go tak samo jak `npm start`. Działa to
tylko wtedy, gdy panel i worker stoją na **tej samej maszynie**.

Worker uruchomiony z panelu **należy do panelu i kończy pracę razem z nim**.
Zamknięcie panelu ma znaczyć to, na co wygląda - bez tego łatwo zamknąć okno
w przekonaniu, że program został wyłączony, podczas gdy ten gra dalej w tle,
bez żadnego śladu na ekranie. Pilnuje tego sam worker: dostaje w zmiennej
`SWB_OWNER_PID` numer procesu panelu, sprawdza go co 3 sekundy i po jego
zniknięciu zamyka się tą samą drogą co po `Ctrl+C` - domyka bieżącą sesję,
zapisuje statystyki i zwalnia blokadę. Nadzór siedzi po stronie workera, bo
panel ubity twardo (zamknięte okno terminala, awaria zasilania) nie miałby jak
wydać ostatniego polecenia, a na Windowsie i tak nie byłoby to porządne
zamknięcie, tylko urwanie procesu w połowie sesji.

Workera uruchomionego **osobno** - przez `npm start` albo przez PM2 - to nie
dotyczy: nie ma właściciela, żyje własnym życiem, a panel tylko nim steruje.
Tak właśnie wygląda praca 24/7 na serwerze.

Plik `music.json` jest wspólny, panel go zapisuje, worker śledzi czas
modyfikacji co 10 sekund i przeładowuje listę **bez restartu**.

### Dlaczego zwykły Chrome, a nie tryb headless

Spotify odtwarza muzykę przez EME/Widevine (DRM). Chromium dostarczany
z Playwrightem nie ma modułu Widevine, a tryb headless psuje go nawet
w prawdziwym Chrome. Dlatego:

- zależnością jest `playwright-core` (nie pobiera własnych przeglądarek),
- na serwerze instaluje się `google-chrome-stable`,
- Chrome działa **normalnie, w oknie**, tyle że na wirtualnym ekranie Xvfb,
  którego nikt nie ogląda.

Na Windowsie Xvfb nie istnieje, więc okno chowa sam program: przy
`HIDE_BROWSER_WINDOW=true` (domyślnie) zjeżdża poza obszar monitorów i znika
z paska zadań oraz z Alt+Tab. Okno dalej się renderuje - dlatego **nie** jest
minimalizowane ani ukrywane przez `ShowWindow`, bo Chrome przestałby wtedy
rysować klatki i interfejs web playera potrafiłby zamarznąć.

## Wymagania

| Element | Wersja | Uwagi |
|---|---|---|
| Node.js | ≥ 20 (zalecane 22) | |
| Google Chrome | dowolna aktualna | **nie** Chromium, brak Widevine |
| Xvfb | dowolna | wirtualny ekran na serwerze |
| Spotify | **Premium** | konto darmowe dostaje reklamy i ograniczenia web playera |
| MySQL / MariaDB | 8.0 / 10.5+ | tylko przy `PANEL=true` |
| RAM | ~1 GB wolnego | Chrome plus panel |

> **Uwaga o systemie plików:** na wolumenie exFAT (pendrive, dysk przenośny)
> `readlink` zwraca `EISDIR` zamiast `EINVAL`, na czym potykał się build panelu.
> Skrypty panelu doładowują poprawkę `panel/scripts/exfat-readlink-fix.cjs`,
> więc build przechodzi także tam. Na dłuższą metę i tak lepiej trzymać projekt
> na ext4 (Linux) albo NTFS (Windows) - exFAT jest wolny i nie zna uprawnień.

## Instalacja na VPS

```bash
git clone <adres-repozytorium> spotify-wrapped-boost
cd spotify-wrapped-boost

# instaluje Node, Chrome, Xvfb, PM2 i opcjonalnie MariaDB
sudo bash scripts/setup-vps.sh
```

Potem, już jako zwykły użytkownik:

```bash
cp .env.example .env
nano .env                 # e-mail, ewentualnie baza i AUTH_SECRET

npm ci
npm run build
npm run check             # kontrola konfiguracji, nic nie uruchamia
npm run login             # jednorazowe logowanie kodem z e-maila
```

Przy `PANEL=true` dochodzi jeszcze:

```bash
npm run db:init                                   # tabele
npm run panel:user -- ty@example.com twoje-haslo  # konto do panelu
npm --prefix panel ci
npm --prefix panel run build
```

I start:

```bash
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup     # start po restarcie maszyny
pm2 logs swb-worker
```

## Konfiguracja

Wszystko siedzi w jednym pliku `.env`, również ustawienia panelu.

### Konto

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `SPOTIFY_EMAIL` | - | **wymagane.** Adres konta Spotify |
| `SPOTIFY_PASSWORD` | puste | Puste = logowanie kodem z e-maila (zalecane) |

### Kontrola przez Web API

Opis i sposób wydania kluczy: [Kontrola przez Spotify API](#kontrola-przez-spotify-api).

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `SPOTIFY_API_ENABLED` | `false` | Czy sprawdzać u Spotify, że odtwarzanie się liczy |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | puste | Klucze aplikacji z developer.spotify.com |
| `SPOTIFY_REFRESH_TOKEN` | puste | Wynik `npm run spotify:auth`, nie wygasa |
| `SPOTIFY_REDIRECT_URI` | `http://127.0.0.1:8888/callback` | Ten sam adres, co w ustawieniach aplikacji |
| `SPOTIFY_API_CHECK_MINUTES` | 5 | Co ile minut pytać o stan odtwarzania |
| `SPOTIFY_API_SCROBBLE_GRACE_MINUTES` | 25 | Ile ciszy w historii Spotify uznać za normalne opóźnienie |
| `SPOTIFY_API_FAIL_LIMIT` | 3 | Po ilu problemach z rzędu przerwać sesję |
| `SPOTIFY_API_AUTO_RECOVER` | `true` | `false` = tylko zgłoś, graj dalej |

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
| `ACTIVE_HOURS_ENABLED` | false | `true` = gra **wyłącznie** w oknie godzin pracy. Wyłącza `QUIET_HOURS_*` |
| `ACTIVE_HOURS_START` / `ACTIVE_HOURS_END` | 00:00 / 08:00 | Okno godzin pracy, może przechodzić przez północ |
| `ACTIVE_HOURS_JITTER_MINUTES` | 0 | Codzienne losowe przesunięcie granic okna pracy |

Szczegóły w rozdziale [Godziny pracy](#godziny-pracy).

### Losowanie i zachowanie

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `NO_REPEAT_WINDOW` | 1 | Ile ostatnich playlist jest zablokowanych. `1` = brak powtórek pod rząd |
| `SHUFFLE` | true | Tryb losowy w playliście |
| `PERSONAS_ENABLED` | true | Symulacja różnych urządzeń |
| `SEEK_ENABLED` | true | Przewijanie w obrębie utworu |
| `YIELD_ON_FOREIGN_DEVICE` | true | Ustępowanie, gdy słuchasz sam |
| `YIELD_RECHECK_MINUTES` | 10 | Co ile sprawdzać, czy można wrócić |

### Przeglądarka

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `HEADLESS` | false | **Zostaw `false`.** Widevine nie działa bezokiennie |
| `HIDE_BROWSER_WINDOW` | true | Windows: okno poza ekranem i bez paska zadań |
| `BROWSER_CHANNEL` | chrome | `chrome`, `chrome-beta` albo `msedge` |
| `CHROME_EXECUTABLE_PATH` | puste | Ręczna ścieżka, gdy autowykrywanie zawiedzie |
| `MUTE_AUDIO` | true | Wyciszenie na poziomie przeglądarki |
| `NO_SANDBOX` | true | Wymagane, gdy proces działa jako root |
| `PROFILE_DIR` | ./data/profile | Trwały profil, tu żyje sesja logowania |

### Powiadomienia webhook

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `WEBHOOK_ENABLED` | false | Włącza wysyłkę powiadomień |
| `WEBHOOK_URL` | - | Adres webhooka Discorda (albo dowolny endpoint HTTP) |
| `WEBHOOK_FORMAT` | auto | `auto` rozpoznaje Discorda po adresie, `discord` wymusza embed, `json` wysyła surowy JSON |
| `WEBHOOK_USERNAME` | spotify-wrapped-boost | Nazwa nadawcy widoczna w Discordzie |
| `WEBHOOK_MIN_LEVEL` | warn | Od jakiego poziomu wysyłać: `info` / `warn` / `error` |
| `WEBHOOK_PING_LEVEL` | warn | Od jakiego poziomu oznaczać użytkownika |
| `DISCORD_USER_ID` | puste | ID użytkownika Discorda do pingu, **same cyfry** |
| `WEBHOOK_COOLDOWN_MINUTES` | 10 | Cisza po zdarzeniu danego rodzaju, chroni przed zalewem powtórek |

Szczegóły w rozdziale [Powiadomienia na Discorda](#powiadomienia-na-discorda).

### Panel i baza

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `PANEL` | false | `true` włącza panel i wymusza `DB_ENABLED=true` |
| `PANEL_PORT` | 3000 | Port panelu |
| `PANEL_HOST` | 127.0.0.1 | `127.0.0.1` = tylko lokalnie, `0.0.0.0` = z sieci |
| `AUTH_SECRET` | - | Sekret sesji. `openssl rand -base64 32` |
| `CONTROL_POLL_SECONDS` | 15 | Jak szybko worker reaguje na polecenia z panelu |
| `DB_ENABLED` | false | Zapis historii do bazy |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | | Dostęp do bazy |

## Playlisty i procenty

`music.json`, obok każdej playlisty wpisujesz `chance`, czyli procentową
szansę jej wylosowania:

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
      "name": "Playlista własna",
      "url": "https://open.spotify.com/playlist/75VkgzDJM2OjEJ8iVmLRZL",
      "chance": 15,
      "enabled": true,
      "minMinutes": 40,
      "maxMinutes": 130
    }
  ]
}
```

| Pole | Wymagane | Znaczenie |
|---|---|---|
| `name` | tak | Nazwa w logach i panelu, czysto opisowa |
| `url` | tak | Adres, `spotify:playlist:ID` albo samo ID. Parametr `?si=...` jest usuwany |
| `chance` | tak | Szansa w procentach |
| `enabled` | nie | `false` wyłącza wpis bez kasowania |
| `minMinutes` / `maxMinutes` | nie | Nadpisują globalną długość sesji dla tej playlisty |

**Procenty nie muszą sumować się do 100**, program normalizuje je
proporcjonalnie i pokazuje realny udział (`npm run check` albo zakładka
Playlisty w panelu). Dwie playlisty o `chance: 30` i `chance: 10` dadzą
75% i 25%.

## Godziny pracy

Domyślnie program pracuje całą dobę poza ciszą nocną. Jeśli chcesz odwrotnie -
żeby grał **tylko** w wybranym oknie, np. codziennie w nocy - włącz godziny pracy:

```env
ACTIVE_HOURS_ENABLED=true
ACTIVE_HOURS_START=00:00
ACTIVE_HOURS_END=08:00
ACTIVE_HOURS_JITTER_MINUTES=15
```

Program obudzi się o północy, będzie grać do 8:00 i prześpi resztę doby.
Poza oknem zamyka przeglądarkę, żeby nie zajmowała pamięci serwera.

Co warto wiedzieć:

- **Godziny pracy wyłączają ciszę nocną.** Oba ustawienia opisują tę samą dobę
  z dwóch stron, więc obowiązuje dokładnie jedno. Przy `ACTIVE_HOURS_ENABLED=true`
  wpisy `QUIET_HOURS_*` są ignorowane, a `npm run check` wypisze to wprost.
- **Okno może przechodzić przez północ**, np. `22:00` - `06:00` działa poprawnie.
- **Sesja nigdy nie przekroczy końca okna.** Jeśli o 7:40 zostało 20 minut,
  program zagra co najwyżej 20 minut, a nie zaplanowane 90.
- **Ostatnie minuty okna są pomijane.** Poniżej 5 minut budżetu nowa sesja się
  nie zaczyna - tak krótkie odtworzenia i tak nie liczą się w statystykach Spotify.
- **`ACTIVE_HOURS_JITTER_MINUTES` przesuwa granice**, codziennie o inną wartość,
  utrwaloną w `data/state.json`. Restart w środku nocy nie losuje ich po raz drugi.
  `0` znaczy „start i koniec co do minuty” - regularniej, ale bardziej maszynowo.
- **`DAILY_MAX_LISTEN_MINUTES` nadal obowiązuje.** Przy 8-godzinnym oknie limit
  600 minut nigdy nie zadziała, bo górną granicę wyznacza samo okno. `npm run check`
  ostrzega o takim ustawieniu.

W panelu widać to na pulpicie: kafelek **Tryb doby** pokazuje, które okno działa,
a stan **Poza godzinami pracy** wraz z czasem do startu pojawia się w karcie
„Stan aplikacji”.

---

## Powiadomienia na Discorda

Program pracuje bez nadzoru, więc awarie widać dopiero wtedy, gdy ktoś zajrzy
do logu. Webhook odwraca tę kolejność - to program zgłasza się sam.

### Konfiguracja

1. W Discordzie: **ustawienia kanału → Integracje → Webhooki → Nowy webhook →
   Kopiuj adres URL webhooka**.
2. ID do pingu: **Ustawienia → Zaawansowane → Tryb dewelopera**, potem prawy
   przycisk na swoim profilu → **Kopiuj ID użytkownika**. To sam ciąg cyfr,
   bez `@` i bez nicku.
3. Uzupełnij `.env`:

```env
WEBHOOK_ENABLED=true
WEBHOOK_URL=https://discord.com/api/webhooks/.../...
DISCORD_USER_ID=284567891234567890
WEBHOOK_MIN_LEVEL=warn
WEBHOOK_PING_LEVEL=warn
```

4. Sprawdź, czy działa:

```bash
npm run webhook:test
```

Wiadomość próbna przychodzi natychmiast. Jeśli nie - w terminalu zobaczysz kod
odpowiedzi HTTP (np. `401` przy złym adresie webhooka).

### Co przychodzi

| Zdarzenie | Poziom | Kiedy |
|---|---|---|
| `session_expired` | warn | Sesja Spotify wygasła, program się przelogowuje |
| `otp_required` | error | Program czeka na kod z e-maila i **stoi**, dopóki go nie podasz |
| `login_success` | warn | Udało się zalogować ponownie |
| `login_failed` | error | Logowanie nie przeszło, odtwarzanie nie ruszy |
| `drm_missing` | error | Brak Widevine, Spotify nie zagra ani sekundy |
| `cycle_error` | error | Błąd w obiegu pętli |
| `cooldown` | error | Seria błędów, program robi dłuższą przerwę |
| `recovered` | warn | Po serii błędów wróciło do normy |
| `db_error` | warn | Baza nie odpowiada, panel przestaje dostawać dane |
| `worker_start` / `worker_stop` | info / warn | Start i zatrzymanie programu |
| `fatal` | error | Nieobsłużony wyjątek, proces się kończy |
| `quiet_hours`, `outside_hours`, `daily_limit`, `device_conflict` | info | Zwykły rytm pracy |

Przy domyślnym `WEBHOOK_MIN_LEVEL=warn` przychodzą tylko rzeczy wymagające uwagi.
`info` włącza też codzienny rytm (cisza nocna, limit dobowy) - bywa gadatliwe.

### Ochrona przed zalewem wiadomości

Ten sam rodzaj zdarzenia jest wysyłany najwyżej raz na `WEBHOOK_COOLDOWN_MINUTES`
(domyślnie 10 min). Awaria powtarzająca się w pętli nie zasypie kanału - kolejna
wiadomość dopisze tylko, ile zgłoszeń pominięto w międzyczasie. Wysyłka idzie
w tle i nigdy nie wstrzymuje odtwarzania: nieudany webhook kończy się wpisem
w logu, nie przerwaniem sesji.

### Inny odbiorca niż Discord

`WEBHOOK_FORMAT=json` wysyła na podany adres surowy obiekt
(`level`, `kind`, `title`, `message`, `fields`, `timestamp`) - do własnego bota,
n8n albo czegokolwiek, co przyjmuje POST z JSON-em.

---

## Kontrola przez Spotify API

Cała reszta programu wie o odtwarzaniu tylko tyle, ile widzi w karcie
przeglądarki. To nie odpowiada na pytanie, o które w tym projekcie naprawdę
chodzi: **czy Spotify to zalicza**. Web player potrafi wyglądać na grający,
gdy strumień dawno padł, konto zostało przejęte na innym sprzęcie albo
historia po stronie Spotify w ogóle nie przyrasta. Godzina takiego grania jest
warta dokładnie tyle, co godzina wyłączonego komputera.

Przy `SPOTIFY_API_ENABLED=true` program pyta o to samo Spotify i porównuje obie
odpowiedzi. Uprawnienia są **wyłącznie do odczytu**, przez API nic nie jest
sterowane.

| Kontrola | Kiedy | Co wykrywa |
|---|---|---|
| `GET /v1/me` | raz przy starcie | konto bez Premium, czyli ścianę, o którą program rozbijałby się całą noc |
| `GET /v1/me/player` | co `SPOTIFY_API_CHECK_MINUTES` | Spotify nie widzi żadnego urządzenia albo widzi odtwarzanie jako zatrzymane, mimo że przeglądarka pokazuje granie |
| `GET /v1/me/player/recently-played` | jw. | **nic nie trafia do historii** - jedyna kontrola, która sprawdza to, o co chodzi |

Nazwa urządzenia z API trafia do opisu, ale **nie** wywołuje alarmu. Rozpoznanie
własnego web playera po nazwie („Web Player (Chrome)") jest zgadywaniem, a od
ustępowania miejsca jest odczyt z samej karty przeglądarki, który niczego
zgadywać nie musi. Sprawdzenie historii idzie zawsze, niezależnie od tego, co
API mówi o urządzeniu - pomyłka w nazwie nie ma prawa wyłączyć jedynej kontroli,
która odpowiada na pytanie „czy to się w ogóle liczy".

Werdykt trafia w cztery miejsca naraz: do logu, do panelu (wiersz „Kontrola
Spotify" w karcie stanu), do dziennika zdarzeń i - gdy sprawa jest poważna -
na webhooka. Po `SPOTIFY_API_FAIL_LIMIT` potwierdzonych problemach z rzędu
program przerywa sesję i wchodzi w tę samą ścieżkę odzyskiwania co po błędzie
przeglądarki: wymienia ją na nową i zaczyna od zera. Wyłącza to
`SPOTIFY_API_AUTO_RECOVER=false`, wtedy zostaje samo zgłoszenie.

Nieudane zapytanie do API **nie jest** oskarżeniem. Zerwana sieć na VPS daje
werdykt „brak kontaktu z Web API" i nie liczy się do serii problemów - inaczej
każde kichnięcie łącza kończyłoby się restartem przeglądarki.

### Wydanie kluczy, raz

```bash
# 1. https://developer.spotify.com/dashboard -> Create app (dowolna nazwa)
# 2. w ustawieniach aplikacji dodaj Redirect URI:
#       http://127.0.0.1:8888/callback
#    (musi być identyczny z SPOTIFY_REDIRECT_URI; "localhost" Spotify odrzuca)
# 3. Client ID i Client secret przepisz do .env
npm run spotify:auth
```

Skrypt wypisuje link do strony zgody, czeka na powrót przeglądarki i podaje
gotową linijkę `SPOTIFY_REFRESH_TOKEN=...` do wklejenia w `.env`. Token nie
wygasa sam z siebie, więc robi się to jeden raz. Sprawdzenie całości:
`npm run check`.

Na serwerze bez przeglądarki przekieruj port tunelem i otwórz link u siebie:

```bash
ssh -L 8888:127.0.0.1:8888 uzytkownik@adres-serwera
```

### Kiedy alarm o historii jest fałszywy

Utwór trafia do historii Spotify po jakichś 30 sekundach grania, a sam wpis
potrafi się spóźnić o kilka minut. Dlatego werdykt zapada dopiero po
`SPOTIFY_API_SCROBBLE_GRACE_MINUTES` (domyślnie 25) ciszy w historii. Schodząc
niżej kupujesz sobie fałszywe alarmy o trzeciej w nocy, a nie szybszą reakcję.

## Panel

Ustaw `PANEL=true` i `DB_ENABLED=true`, załóż tabele (`npm run db:init`)
i konto (`npm run panel:user -- e-mail hasło`).

**Pulpit**, stan aplikacji odświeżany co 5 sekund, aktualny utwór, playlista
i urządzenie, licznik minut na tle limitu dobowego, ostatnie sesje oraz
sterowanie: pauza na 5 / 10 / 30 / 60 minut, własny czas albo do odwołania,
plus natychmiastowe wznowienie.

Karta **Proces** uruchamia, zatrzymuje i restartuje workera, czyli robi
z przeglądarki to samo, co `npm start` i `Ctrl+C` w terminalu. Pokazuje PID
działającego procesu, a przycisk startu jest nieaktywny, dopóki worker nie
zostanie zbudowany (`npm run build`). Każde z tych poleceń trafia do dziennika
zdarzeń razem z adresem osoby, która kliknęła.

Zatrzymanie zaczyna się od **prośby, nie od ubicia**: panel zostawia workerowi
kartkę (`data/worker.stop`), a ten zamyka się sam - domyka bieżącą sesję,
zapisuje statystyki, zamyka przeglądarkę i zwalnia blokadę. Działa to tak samo
na Windowsie, który sygnałów nie zna. Dopiero worker, który nie odpowiada,
kończy twardo, razem z drzewem procesów potomnych.

Karta mówi też, **czyj jest ten worker**: uruchomiony z panelu zatrzyma się
razem z nim, uruchomiony osobno (`npm start`, PM2) przetrwa zamknięcie panelu.
Przy wyjściu panel wypisuje w terminalu, co dzieje się z workerem, więc `Ctrl+C`
nie zostawia pytania, czy coś jeszcze gra w tle.

Obietnicy „zniknie razem z panelem" dotrzymuje sam worker, nie panel - panel
zamknięty twardo nie zdąży wydać żadnego polecenia. Dlatego panel jej **nie
zakłada, tylko jej słucha**: po starcie czeka, aż worker potwierdzi nadzór
(`data/worker-owner.ack`), a workera, który milczy, zatrzymuje od razu
i mówi dlaczego. Najczęstsza przyczyna milczenia to `dist/` zbudowane przed
powstaniem tego mechanizmu - panel uruchamia `dist/index.js`, a nie źródła,
więc po każdej zmianie w `src/` potrzebny jest `npm run build`.

Worker, który mimo prośby nie zdąży zamknąć się w 45 sekund - bo przeglądarka
albo baza przestały odpowiadać - kończy się sam. Bez tego terminu zamknięty
panel zostawiałby proces grający bez okna, bez panelu i bez oczywistego
sposobu na zatrzymanie.

**Restart** to zatrzymanie i start w jednym kliknięciu, i jest tu po coś
konkretnego: prawie wszystko z `.env` (godziny pracy, limit dobowy,
powiadomienia, klucze do Web API) worker czyta **raz, przy starcie**. Bez
restartu zmiana w pliku nie ma jak do niego dotrzeć. Potrwa do minuty, bo
najpierw trzeba poczekać na porządne zamknięcie poprzedniego procesu.
Restart zatrzymanego workera po prostu go uruchamia - panel woli dokończyć to,
o co poproszono, niż protestować, że stan się nie zgadza.

> Pod PM2 albo systemd zatrzymanie z panelu zadziała tylko na chwilę: nadzorca
> zobaczy martwy proces i podniesie go z powrotem. Tam zatrzymuj workera
> poleceniem `pm2 stop swb-worker`, a panelu używaj do pauzy.
>
> Z tego samego powodu na serwerze uruchamiaj workera przez PM2, a nie
> przyciskiem w panelu: proces wystartowany z panelu jest do niego przypisany
> i zniknie przy najbliższym restarcie panelu.

Minuty trafiają do bazy **w trakcie sesji**, przy każdym sprawdzeniu stanu
odtwarzania (co 45-120 s wg `HEALTH_CHECK_*`), a nie dopiero na jej koniec.
Dzięki temu kafelki pokazują prawdę w trakcie dwugodzinnej sesji, a nagłe ubicie
procesu nie zabiera ze sobą całego jej dorobku. Sesja porzucona przez ubity
proces zostaje domknięta przy następnym starcie workera i dostaje `aborted`.
Sam pulpit odświeża się w tle: stan aplikacji co 5 sekund, kafelki i tabela
sesji co 15 sekund.

**Statystyki**, łącznie przesłuchane minuty w przeliczeniu na godziny i dni,
najczęściej odtwarzane utwory i playlisty, podział na urządzenia, słupki dzień
po dniu. Zakres: 7 / 30 / 90 dni albo cała historia.

**Playlisty**, edytor `music.json` prosto w przeglądarce, z podglądem
realnych procentów i kopią zapasową `.bak` przed każdym zapisem.

**Logi**, ostatnie 400 linii pliku logu z filtrem po poziomie oraz zdarzenia
z bazy (starty, przerwy, konflikty urządzeń, błędy).

### Dostęp do panelu

Domyślnie `PANEL_HOST=127.0.0.1`, panel nie wychodzi poza serwer. Najprościej
dostać się do niego tunelem SSH:

```bash
ssh -L 3000:127.0.0.1:3000 uzytkownik@adres-serwera
# potem http://127.0.0.1:3000 na swoim komputerze
```

Jeśli ustawisz `PANEL_HOST=0.0.0.0`, panel jest widoczny z sieci, postaw go
wtedy za reverse proxy z HTTPS i ogranicz dostęp firewallem. Panel wysyła
`X-Frame-Options: DENY`, `noindex` i nie ujawnia, czy dany adres e-mail
istnieje, ale to nie zastępuje szyfrowania połączenia.

## Podgląd bez uruchamiania

W repozytorium leżą dwa samodzielne pliki HTML, otwierasz je podwójnym
kliknięciem, bez bazy, workera i Next.js:

| Plik | Co pokazuje |
|---|---|
| `podglad-login.html` | Ekran logowania wraz z komunikatem błędu |
| `podglad-panel.html` | Cały panel, wszystkie cztery zakładki, przełączane na górze |

Oba mają działający przełącznik motywu jasny/ciemny. Dane są zmyślone, przyciski
nic nie robią. Arkusz stylów jest wklejany bez zmian z `panel/src/app/globals.css`,
więc podgląd nie rozjeżdża się z panelem. Po zmianach w stylach wygeneruj je
ponownie:

```bash
npm run podglad
```

## Uruchamianie

| Polecenie | Co robi |
|---|---|
| `npm run check` | Kontrola konfiguracji, nic nie uruchamia |
| `npm run webhook:test` | Wysyła wiadomość próbną na skonfigurowany webhook |
| `npm run login` | Jednorazowe logowanie i zapis sesji w profilu |
| `npm run spotify:auth` | Jednorazowe wydanie kluczy do Web API (kontrola odtwarzania) |
| `npm run dev` | Worker z kodu źródłowego (tsx) |
| `npm run build` && `npm start` | Worker z `dist/` |
| `npm run stop` | Zatrzymuje działającego workera, gdziekolwiek go uruchomiono |
| `npm run db:init` | Zakłada tabele (idempotentne) |
| `npm run panel:user -- <e-mail> <hasło>` | Zakłada lub zmienia konto do panelu |
| `npm run panel:dev` | Panel w trybie deweloperskim |
| `npm run panel:build` / `npm run panel:start` | Panel produkcyjnie |

### Kod z e-maila na serwerze bez konsoli

Pod PM2 stdin nie jest interaktywny. Kod można wtedy podać plikiem, worker
nasłuchuje na oba kanały jednocześnie:

```bash
echo 123456 > data/otp.txt
```

Plik jest kasowany od razu po odczycie.

### Restart po awarii

Trzy poziomy:

- **problem, którego nie widać z przeglądarki** wykrywa kontrola przez Web API:
  gdy Spotify przez `SPOTIFY_API_FAIL_LIMIT` sprawdzeń z rzędu nie potwierdza
  odtwarzania, worker sam przerywa sesję i wchodzi w poziom niżej,
- błędy przewidywalne (Spotify, sieć, przeglądarka) łapie sama pętla, po nich
  worker wymienia przeglądarkę i próbuje dalej, a po serii niepowodzeń robi
  15-minutową przerwę,
- wyjątek nieobsłużony kończy proces kodem 1, a PM2 podnosi go z rosnącym
  opóźnieniem. Proces, który nie wie, w jakim jest stanie, jest gorszy niż
  proces zrestartowany.

Z panelu workera można też zrestartować ręcznie, przyciskiem w karcie
**Proces** - to jedyna droga, żeby wczytał zmienione `.env`.

## Zabezpieczenia

Wbudowane reguły, które mają utrudnić rozpoznanie automatu:

| Zabezpieczenie | Po co |
|---|---|
| Cisza nocna z losowym przesunięciem granic | Stała godzina zasypiania co do minuty widać w każdym raporcie |
| Twardy limit minut na dobę | Sufit, którego nie da się przekroczyć nawet przy błędnej konfiguracji |
| Długości sesji z rozkładu normalnego | Człowiek nie słucha równych bloków po 60 minut |
| Dłuższe przerwy co kilka sesji | Odpowiednik wyjścia z domu |
| Brak powtórek playlisty pod rząd | Pętla na jednej playliście to najbardziej maszynowy wzorzec |
| Ustępowanie innym urządzeniom | Dwa równoległe strumienie z jednego konta to jasny sygnał |
| Blokada drugiej instancji | Dwie kopie na jednym koncie, jak wyżej |
| Stan zapisywany na dysk | Restart nie zeruje licznika minut |
| Ostrzeżenia w `npm run check` | Krzyczy, gdy limit dobowy zjada ponad 85% doby |

Nie ma tu obietnicy skuteczności, to są utrudnienia, nie gwarancje.

## Persony urządzeń

Przy `PERSONAS_ENABLED=true` każda sesja dostaje wylosowaną „personę": JBL
Flip 6, Galaxy Buds2 Pro, Sony WH-1000XM4, Galaxy S23, laptop, JBL Charge 5
albo telewizor Samsung. Persona zmienia **styl słuchania**:

- głośnik gra długo i rzadko ktoś przy nim skacze po utworach,
- słuchawki douszne to krótsze sesje i dużo pomijania,
- telefon, najkrótsze zrywy i najwięcej przewijania,
- sprzęt pasujący do aktualnej pory dnia ma trzykrotnie większą szansę
  (o 8 rano częściej wypadną słuchawki niż telewizor).

Persona jest zapisywana w historii i widać ją w panelu w podziale na
urządzenia.

> **Uczciwie:** nazwy urządzenia w Spotify Connect **nie da się podmienić**
> z poziomu web playera, Spotify zawsze zaraportuje „Web Player (Chrome)".
> Persona nie kłamie więc co do sprzętu; kształtuje wyłącznie wzorzec
> zachowania, a to on odróżnia człowieka od skryptu.

## Rozwiązywanie problemów

**Muzyka gra dalej po zamknięciu panelu i nie wiadomo, jak to zatrzymać**
Worker uruchomiony z panelu nie ma własnego okna, a jego przeglądarka jest
ukryta poza ekranem, więc na pierwszy rzut oka nie ma czego kliknąć.
Zatrzymuje go jedno polecenie z katalogu głównego projektu:

```bash
npm run stop
```

Działa na każdego workera, niezależnie od tego, jak został uruchomiony,
i zawsze prosi najpierw o porządne zamknięcie: sesja zostaje domknięta,
statystyki zapisane, przeglądarka zamknięta. Menedżer zadań tego nie zrobi.

Jeśli to się w ogóle zdarzyło, worker pochodzi ze starszego `dist/`: panel
uruchamia `dist/index.js`, a nie źródła, więc nadzór nad procesem trafia tam
dopiero po `npm run build`. Nowszy panel takiego workera nie zostawi - zatrzyma
go zaraz po starcie i powie wprost, czego brakuje.

**Panel nie loguje, w konsoli `CallbackRouteError` i `connect ETIMEDOUT`**
Panel trzyma konta w tej samej bazie co historię odtwarzania, więc bez niej
nie ma kogo zalogować. Sprawdź `npm run check` - wiersz „Panel i baza danych"
poda konkretny powód. Najczęstsza przyczyna to nieaktualny `DB_HOST`: jeśli
baza stoi na maszynie wirtualnej Hyper-V, jej adres IP zmienia się po każdym
restarcie hosta. Wpisz w `.env` nazwę zamiast adresu, np.
`DB_HOST=debian.mshome.net` - Hyper-V rejestruje maszyny pod tą końcówką i
nazwa działa niezależnie od tego, jaki adres akurat przydzielił DHCP.
Po zmianie `.env` zrestartuj panel, bo zmienne czyta raz przy starcie.

**Panel stoi w miejscu, w logach `Unknown column` albo `doesn't exist`**
Baza odpowiada, ale ma starszy schemat niż kod - najczęściej po aktualizacji
projektu, która dołożyła kolumnę. Worker gra dalej, tylko nie ma gdzie zapisać
statusu, więc panel zamarza na ostatniej migawce. Naprawa to jedno polecenie,
bezpieczne przy każdym powtórzeniu:

```bash
npm run db:init
```

Worker podniesie się sam w ciągu kilku minut, bez restartu.

**Muzyka nie startuje, w logach `Nie udalo sie uruchomic odtwarzania`**
Zajrzyj do linii zaraz po zalogowaniu. Program sam testuje DRM i wypisuje
`Widevine dziala (com.widevine.alpha)` albo błąd z powodem.

- Jest błąd Widevine → sprawdź, czy uruchamia się prawdziwy Chrome
  (`google-chrome-stable --version`), a nie Chromium, czy `HEADLESS=false`
  i czy w katalogu instalacyjnym Chrome istnieje podkatalog `WidevineCdm`.
- Widevine działa, a muzyka i tak stoi → to niemal na pewno konto bez Premium.

> Uwaga dla modyfikujących `browser.ts`: nie dodawaj własnej flagi
> `--disable-features`. Chrome honoruje wyłącznie **ostatnie** wystąpienie tego
> przełącznika, a nasze argumenty trafiają za domyślnymi Playwrighta, więc
> własna lista kasuje całą jego. Nie przywracaj też domyślnego
> `--disable-component-update`: to on blokuje rejestrację modułu Widevine
> i przez niego odtwarzanie nie rusza ani na sekundę.

**Okno Chrome wyskakuje na pulpicie (Windows)**
Domyślnie `HIDE_BROWSER_WINDOW=true` przesuwa je poza ekran i zdejmuje z paska
zadań, a pilnuje tego skrypt PowerShella (`data/ukryj-okno.ps1`, generowany
automatycznie). Jeśli okno mimo to widać, sprawdź w logu z `LOG_LEVEL=debug`
linie `[okno]` oraz to, czy PowerShell w ogóle wystartował - blokada polityk
albo brak dostępu do WMI kończy się ostrzeżeniem `Skrypt chowajacy okno`.
Ukrywanie omija świadomie `npm run login`, bo ręczne logowanie wymaga
widocznego okna.

**`Nie znalazlem pola na adres e-mail`**
Spotify zmienił formularz logowania albo pokazał captchę. Uruchom
`npm run login` z widocznym oknem (lokalnie albo przez VNC do Xvfb) i przejdź
logowanie ręcznie, sesja zapisze się w `data/auth-state.json`.

**Program przy każdym starcie prosi o kod z e-maila**
Nośnikiem sesji jest `data/auth-state.json`, a nie profil Chrome: Spotify
wydaje `sp_dc` i `sp_key` jako ciasteczka sesyjne, których przeglądarka
z zasady nie zapisuje na dysk. Program zamienia je na trwałe i zrzuca do tego
pliku przy logowaniu oraz przed każdym zamknięciem przeglądarki. Jeśli kod
wraca mimo to, sprawdź w logu linię `Wczytano zapisana sesje (N ciasteczek
Spotify)` i uprawnienia do zapisu w `DATA_DIR`.

**Worker startuje i od razu kończy z kodem 3**
Działa druga instancja. Sprawdź `pm2 list`; jeśli żadnej nie ma, skasuj
osierocony `data/worker.lock`.

**Panel pisze „Spotify nie zalicza tego, co gra przeglądarka"**
Kontrola przez Web API stwierdziła, że granie idzie w próżnię. Kolejność
sprawdzania: czy konto ma aktywne Premium (`npm run check` mówi to wprost),
czy nie gra równolegle na innym urządzeniu, czy w logu nie ma błędu Widevine.
Program sam próbuje postawić przeglądarkę od nowa, więc jeśli komunikat
znika po kilku minutach, to zadziałało tak, jak miało.

**`Spotify odrzucilo klucze API` w logu**
Aplikacja w panelu Spotify została skasowana albo secret został wymieniony.
Wydaj klucze od nowa (`npm run spotify:auth`) albo wyłącz kontrolę
(`SPOTIFY_API_ENABLED=false`) - odtwarzanie działa dalej bez niej, tylko bez
nadzoru.

**`npm run spotify:auth` kończy się `INVALID_CLIENT: Invalid redirect URI`**
Adres w ustawieniach aplikacji na developer.spotify.com musi być **znak w znak**
taki sam jak `SPOTIFY_REDIRECT_URI` w `.env`, razem ze ścieżką i portem.
Spotify nie przyjmuje już „localhost", tylko `127.0.0.1`.

**Panel pokazuje „Brak kontaktu"**
Worker nie zaktualizował statusu od 5 minut. `pm2 logs swb-worker`.

**Panel nie chce się zbudować, `EISDIR: readlink`**
Projekt leży na exFAT. Przenieś go na ext4 albo NTFS.

**Godziny w logach się nie zgadzają**
Ustaw `TZ` w `.env` (np. `Europe/Warsaw`), worker liczy ciszę nocną
i limit dobowy według czasu lokalnego.

## Struktura projektu

```
.
├── src/                      worker
│   ├── config/               walidacja .env i music.json
│   ├── core/
│   │   ├── browser.ts        uruchomienie Chrome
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
│   ├── db/                   schemat i zapis historii
│   ├── util/                 logger, losowość, czas, blokada, OTP, webhook,
│   │                          nadzór panelu (owner) i zatrzymanie (stop)
│   └── cli/                  check, stop, login, spotify:auth, db:init,
│                              panel:user, webhook:test
├── panel/                    panel Next.js
│   └── src/
│       ├── app/              strony i trasy API
│       ├── components/       pulpit, edytor playlist
│       └── lib/              auth, baza, statystyki, sterowanie
├── scripts/setup-vps.sh      przygotowanie serwera
├── ecosystem.config.cjs      PM2: Xvfb + worker + panel
├── music.json                playlisty i procenty
└── .env.example              wzorzec konfiguracji
```

## Licencja

MIT, patrz [LICENSE](LICENSE).

Licencja dotyczy kodu. Nie jest zgodą na łamanie regulaminu Spotify ani
obietnicą, że użycie tego programu pozostanie bez konsekwencji dla konta.
