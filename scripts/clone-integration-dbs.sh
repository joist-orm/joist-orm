#!/usr/bin/env bash
set -euo pipefail

docker compose exec -T db psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres <<'SQL'
  DROP DATABASE IF EXISTS joist_stock WITH (FORCE);
  CREATE DATABASE joist_stock WITH TEMPLATE joist OWNER joist;
  DROP DATABASE IF EXISTS joist_classic WITH (FORCE);
  CREATE DATABASE joist_classic WITH TEMPLATE joist OWNER joist;
  DROP DATABASE IF EXISTS joist_postgrejs WITH (FORCE);
  CREATE DATABASE joist_postgrejs WITH TEMPLATE joist OWNER joist;
  DROP DATABASE IF EXISTS joist_postgres WITH (FORCE);
  CREATE DATABASE joist_postgres WITH TEMPLATE joist OWNER joist;
  DROP DATABASE IF EXISTS joist_preloading WITH (FORCE);
  CREATE DATABASE joist_preloading WITH TEMPLATE joist OWNER joist;
SQL
