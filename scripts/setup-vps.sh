#!/usr/bin/env bash
#
# Przygotowanie swiezego VPS-a (Debian 12 / Ubuntu 22.04+) do uruchomienia
# spotify-wrapped-boost.
#
# Instaluje: Node.js 22, Google Chrome (z Widevine), Xvfb, PM2 i - opcjonalnie -
# MariaDB. Skrypt jest idempotentny: mozna go uruchomic ponownie.
#
#   sudo bash scripts/setup-vps.sh
#
set -euo pipefail

BLUE=$'\033[36m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RESET=$'\033[0m'
step() { echo; echo "${BLUE}==>${RESET} $1"; }
ok()   { echo "${GREEN}  ok${RESET} $1"; }
warn() { echo "${YELLOW}  !!${RESET} $1"; }

if [[ $EUID -ne 0 ]]; then
  echo "Uruchom przez sudo: sudo bash scripts/setup-vps.sh" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

step "Aktualizacja listy pakietow"
apt-get update -qq
ok "gotowe"

step "Pakiety podstawowe"
apt-get install -y -qq curl ca-certificates gnupg wget xvfb fonts-liberation \
  libnss3 libatk-bridge2.0-0 libgtk-3-0 libasound2 >/dev/null
ok "narzedzia i biblioteki graficzne zainstalowane"

step "Node.js 22"
if ! command -v node >/dev/null || [[ "$(node -v | cut -c2-3)" -lt 20 ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
ok "$(node -v) / npm $(npm -v)"

step "Google Chrome"
# Chromium z repozytorium NIE wystarczy - nie ma modulu Widevine, bez ktorego
# Spotify nie odtworzy ani jednego utworu.
if ! command -v google-chrome-stable >/dev/null; then
  wget -q -O /tmp/chrome.deb \
    https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  apt-get install -y -qq /tmp/chrome.deb >/dev/null
  rm -f /tmp/chrome.deb
fi
ok "$(google-chrome-stable --version)"

step "PM2"
if ! command -v pm2 >/dev/null; then
  npm install -g pm2 >/dev/null 2>&1
fi
ok "PM2 $(pm2 -v)"

step "MariaDB (potrzebna tylko przy PANEL=true)"
read -r -p "  Zainstalowac MariaDB na tym serwerze? [t/N] " answer
if [[ "${answer,,}" == "t" ]]; then
  apt-get install -y -qq mariadb-server >/dev/null
  systemctl enable --now mariadb >/dev/null

  DB_PASS="$(openssl rand -base64 18)"
  mysql <<SQL
CREATE DATABASE IF NOT EXISTS spotify_wrapped_boost
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'spotify'@'localhost' IDENTIFIED BY '${DB_PASS}';
GRANT ALL PRIVILEGES ON spotify_wrapped_boost.* TO 'spotify'@'localhost';
FLUSH PRIVILEGES;
SQL

  ok "baza spotify_wrapped_boost utworzona"
  echo
  echo "  Wpisz do .env:"
  echo "    DB_ENABLED=true"
  echo "    DB_HOST=127.0.0.1"
  echo "    DB_USER=spotify"
  echo "    DB_PASSWORD=${DB_PASS}"
  echo "    DB_NAME=spotify_wrapped_boost"
  echo
else
  warn "pominieto - przy PANEL=true baza jest wymagana"
fi

step "Sekret sesji panelu"
echo "  AUTH_SECRET=$(openssl rand -base64 32)"
echo "  (wklej do .env, jesli pole jest jeszcze puste)"

cat <<'NEXT'

Instalacja systemowa zakonczona. Dalej, juz jako zwykly uzytkownik,
w katalogu projektu:

  1. cp .env.example .env && nano .env      # e-mail, baza, AUTH_SECRET
  2. npm ci && npm run build
  3. npm run check                          # kontrola konfiguracji
  4. npm run login                          # jednorazowy kod z e-maila
  5. przy PANEL=true:
       npm run db:init
       npm run panel:user -- ty@example.com twoje-haslo
       npm --prefix panel ci && npm --prefix panel run build
  6. pm2 start ecosystem.config.cjs
     pm2 save && pm2 startup

Podglad panelu przy PANEL_HOST=127.0.0.1 (bez wystawiania go na swiat):
  ssh -L 3000:127.0.0.1:3000 uzytkownik@adres-serwera
  potem otworz http://127.0.0.1:3000 na swoim komputerze

NEXT
