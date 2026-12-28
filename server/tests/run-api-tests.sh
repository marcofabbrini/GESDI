#!/usr/bin/env bash
# Esegue i test end-to-end dell'API su un database MySQL di prova (usato anche dalla CI).
# Variabili: GD_DB_HOST (127.0.0.1), GD_DB_PORT (3306), GD_DB_NAME (gesdi_test), GD_DB_USER (gesdi), GD_DB_PASS (gesdi)
# ATTENZIONE: il seed svuota le tabelle del database indicato. Non puntarlo MAI al database di produzione.
set -euo pipefail
cd "$(dirname "$0")/.."

DB_NAME="${GD_DB_NAME:-gesdi_test}"
case "$DB_NAME" in Sql837388*) echo "Rifiuto di usare il database di produzione ($DB_NAME)" >&2; exit 2;; esac

CFG="$(mktemp -d)/config.php"
cat > "$CFG" <<PHP
<?php
return [
    'db' => [
        'host' => '${GD_DB_HOST:-127.0.0.1}',
        'port' => ${GD_DB_PORT:-3306},
        'name' => '${DB_NAME}',
        'user' => '${GD_DB_USER:-gesdi}',
        'pass' => '${GD_DB_PASS:-gesdi}',
    ],
    'default_tenant' => 'montepulciano',
    'login_max_per_ip' => 100000,
    'session_days' => 30,
    'allow_passwordless' => true,
    'passwordless_max_level' => 1,
    'gemini_api_key' => '',
    'reset_token' => '',
    'mail_disabled' => true,
    'debug' => true,
];
PHP
export GESTIONALE_CONFIG="$CFG"

php tests/seed.php

PORT="${GD_TEST_PORT:-8099}"
# Più processi: serve per provare davvero le richieste contemporanee.
PHP_CLI_SERVER_WORKERS=4 php -S "127.0.0.1:$PORT" -t . >/tmp/gesdi-php-server.log 2>&1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/index.php" && break
  sleep 0.3
done

GD_TEST_URL="http://127.0.0.1:$PORT/index.php" node tests/api.test.mjs || { echo "--- log del server PHP ---"; tail -50 /tmp/gesdi-php-server.log; exit 1; }
