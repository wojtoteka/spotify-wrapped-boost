-- ---------------------------------------------------------------------------
--  spotify-wrapped-boost, schemat bazy (MySQL 8 / MariaDB 10.5+)
--
--  Baza jest wspolna dla dwoch procesow:
--    * worker, zapisuje historie odtwarzania i swoj stan (heartbeat),
--    * panel , czyta statystyki i zapisuje polecenia sterujace.
--  Komunikacja miedzy nimi idzie wylacznie przez tabele `control`:
--    panel zapisuje zadany tryb, worker odpytuje go co kilkanascie sekund.
--
--  Uruchomienie:  npm run db:init
-- ---------------------------------------------------------------------------

-- --- Konta do panelu -------------------------------------------------------
CREATE TABLE IF NOT EXISTS panel_users (
  id            INT UNSIGNED    NOT NULL AUTO_INCREMENT,
  email         VARCHAR(190)    NOT NULL,
  password_hash VARCHAR(255)    NOT NULL,
  created_at    DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at DATETIME        NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_panel_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --- Sesje sluchania -------------------------------------------------------
CREATE TABLE IF NOT EXISTS listening_sessions (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  playlist_id    VARCHAR(64)     NOT NULL,
  playlist_name  VARCHAR(190)    NOT NULL,
  -- persona urzadzenia wylosowana na te sesje (JBL Flip 6, Galaxy Buds2 Pro...)
  device_name    VARCHAR(120)    NOT NULL DEFAULT '',
  device_kind    VARCHAR(32)     NOT NULL DEFAULT '',
  started_at     DATETIME        NOT NULL,
  ended_at       DATETIME        NULL,
  -- sekundy faktycznego odtwarzania, bez mikro-przerw
  played_seconds INT UNSIGNED    NOT NULL DEFAULT 0,
  skips          SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  seeks          SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  micro_pauses   SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  recoveries     SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  end_reason     VARCHAR(32)     NOT NULL DEFAULT 'completed',
  PRIMARY KEY (id),
  KEY idx_sessions_started (started_at),
  KEY idx_sessions_playlist (playlist_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --- Pojedyncze utwory -----------------------------------------------------
CREATE TABLE IF NOT EXISTS track_plays (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_id   BIGINT UNSIGNED NULL,
  playlist_id  VARCHAR(64)     NOT NULL DEFAULT '',
  title        VARCHAR(255)    NOT NULL,
  artist       VARCHAR(255)    NOT NULL DEFAULT '',
  started_at   DATETIME        NOT NULL,
  -- ile sekund utwor byl faktycznie grany zanim program zauwazyl zmiane
  played_seconds INT UNSIGNED  NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_plays_started (started_at),
  KEY idx_plays_title (title, artist),
  KEY idx_plays_session (session_id),
  CONSTRAINT fk_plays_session FOREIGN KEY (session_id)
    REFERENCES listening_sessions (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --- Sterowanie z panelu ---------------------------------------------------
-- Zawsze dokladnie jeden wiersz o id = 1.
CREATE TABLE IF NOT EXISTS control (
  id           TINYINT UNSIGNED NOT NULL DEFAULT 1,
  -- 'run'  = pracuj normalnie
  -- 'pause'= wstrzymaj (do paused_until albo bezterminowo, gdy NULL)
  mode         VARCHAR(16)      NOT NULL DEFAULT 'run',
  paused_until DATETIME         NULL,
  reason       VARCHAR(190)     NOT NULL DEFAULT '',
  updated_by   VARCHAR(190)     NOT NULL DEFAULT '',
  updated_at   DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP
                                ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO control (id, mode) VALUES (1, 'run')
  ON DUPLICATE KEY UPDATE id = id;

-- --- Stan workera (heartbeat) ----------------------------------------------
-- Rowniez dokladnie jeden wiersz o id = 1. Panel czyta stad wszystko,
-- co pokazuje na zywo: co gra, kiedy konczy sie sesja, dlaczego stoi.
CREATE TABLE IF NOT EXISTS worker_status (
  id                TINYINT UNSIGNED NOT NULL DEFAULT 1,
  state             VARCHAR(32)      NOT NULL DEFAULT 'stopped',
  detail            VARCHAR(255)     NOT NULL DEFAULT '',
  playlist_name     VARCHAR(190)     NOT NULL DEFAULT '',
  device_name       VARCHAR(120)     NOT NULL DEFAULT '',
  track_title       VARCHAR(255)     NOT NULL DEFAULT '',
  track_artist      VARCHAR(255)     NOT NULL DEFAULT '',
  -- kiedy skonczy sie biezaca faza (sesja, przerwa, cisza noca)
  phase_ends_at     DATETIME         NULL,
  listened_today_minutes INT UNSIGNED NOT NULL DEFAULT 0,
  daily_limit_minutes    INT UNSIGNED NOT NULL DEFAULT 0,
  sessions_today    SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  pid               INT UNSIGNED     NOT NULL DEFAULT 0,
  -- werdykt kontroli przez Web API Spotify: czy Spotify potwierdza to, co
  -- program widzi w przegladarce. 'off' = kontrola wylaczona w .env
  health_state      VARCHAR(16)      NOT NULL DEFAULT 'off',
  health_detail     VARCHAR(255)     NOT NULL DEFAULT '',
  health_checked_at DATETIME         NULL,
  updated_at        DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP
                                     ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO worker_status (id, state) VALUES (1, 'stopped')
  ON DUPLICATE KEY UPDATE id = id;

-- --- Dziennik zdarzen ------------------------------------------------------
CREATE TABLE IF NOT EXISTS events (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  level      VARCHAR(16)     NOT NULL DEFAULT 'info',
  kind       VARCHAR(48)     NOT NULL,
  message    VARCHAR(500)    NOT NULL,
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_events_created (created_at),
  KEY idx_events_kind (kind)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
