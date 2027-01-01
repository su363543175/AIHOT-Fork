CREATE TABLE IF NOT EXISTS admin_console_login_failures (id bigserial PRIMARY KEY, username text NOT NULL, ip text NOT NULL, failed_at timestamptz NOT NULL DEFAULT now());
