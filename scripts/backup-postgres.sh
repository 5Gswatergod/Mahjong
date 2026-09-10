#!/usr/bin/env bash
# Run from the checkout on the Linux host. The archive contains application data.
set -euo pipefail
umask 077
compose_file="${COMPOSE_FILE:-docker-compose.oracle.yml}"
env_file="${MAHJONG_ENV_FILE:-.env}"
output_dir="${BACKUP_DIR:-backups}"
compose=(docker compose --env-file "$env_file" -f "$compose_file")
"${compose[@]}" config --quiet
mkdir -p -- "$output_dir"
archive="$output_dir/mahjong-$(date -u +%Y%m%dT%H%M%S)-$$.dump"
partial="$archive.partial"
trap 'rm -f -- "$partial"' EXIT
(set -o noclobber; "${compose[@]}" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner --no-acl' > "$partial")
test -s "$partial"
"${compose[@]}" exec -T postgres pg_restore --list < "$partial" > /dev/null
mv -n -- "$partial" "$archive"
test ! -e "$partial"
sha256sum "$archive" > "$archive.sha256"
printf 'Backup verified: %s\n' "$archive"
