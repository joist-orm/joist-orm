#!/usr/bin/env bash
# Runs a command with this working copy's environment, which today is PGPORT set to this working copy's db port.
#
# The packages' `test`, `migrate`, and `codegen` scripts run their commands through it, i.e.
# `../../../run.sh jest --runInBand`. Run any other command that connects to the db the same way,
# i.e. `../../../run.sh node --import tsx benchmark.ts` from `packages/tests/integration`.
set -euo pipefail

# Use the docker-compose.yml next to this script, so run.sh finds the same db container from any directory
root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Docker picks each working copy's db port (see docker-compose.yml), so config files can't hardcode it.
# Instead, the packages' database urls leave out the port, and pg, postgres.js, postgrejs, and Bun's SQL fall back
# to PGPORT. A port in a url would override PGPORT, so keep ports out of the urls.
#
# `docker compose port` prints the host address and port, i.e. `0.0.0.0:32768`.
# An IPv6 address has colons of its own, so keep only what follows the last colon.
# If the db isn't running, it prints an error instead, and `set -e` stops the script.
port="$(docker compose -f "$root/docker-compose.yml" port db 5432)"
export PGPORT="${port##*:}"

exec "$@"
