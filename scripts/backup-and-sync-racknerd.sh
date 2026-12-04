#!/usr/bin/env bash
# Create one fresh AstraAuth backup on dmit and replicate that exact archive
# to the RackNerd standby. This wrapper intentionally never guesses a backup
# by directory ordering.
set -euo pipefail
umask 077

: "${RACKNERD_SYNC_ENV:?set RACKNERD_SYNC_ENV to the root-only sync env file}"

if [[ ! -f "$RACKNERD_SYNC_ENV" ]]; then
  printf 'sync environment file does not exist: %s\n' "$RACKNERD_SYNC_ENV" >&2
  exit 1
fi
# Export the transport settings to the child sync script. The env file stays
# root-only and contains no private key material, only paths and endpoints.
set -a
# shellcheck disable=SC1090
. "$RACKNERD_SYNC_ENV"
set +a

backup_script="/opt/astra-auth/tools/backup.sh"
sync_script="/opt/astra-auth/tools/racknerd-standby-sync.sh"
receipt_path="/var/lib/astra-auth/racknerd-last-sync.json"
log_path="$(mktemp)"
cleanup() {
  rm -f -- "$log_path"
}
trap cleanup EXIT

if ! output="$($backup_script 2>&1)"; then
  printf '%s\n' "$output" >&2
  exit 1
fi
printf '%s\n' "$output" > "$log_path"

archive_count="$(sed -n 's/^archive=//p' "$log_path" | wc -l | tr -d ' ')"
if [[ "$archive_count" != 1 ]]; then
  printf 'backup output did not contain exactly one archive path\n' >&2
  exit 1
fi
archive_path="$(sed -n 's/^archive=//p' "$log_path")"
archive_real="$(realpath -- "$archive_path" 2>/dev/null || true)"
archive_name="$(basename -- "$archive_real")"
if [[ -z "$archive_real" || "$(dirname -- "$archive_real")" != /var/backups/astra-auth || ! "$archive_name" =~ ^[A-Za-z0-9._-]+\.tgz$ || ! -f "$archive_real" ]]; then
  printf 'backup archive path is outside the expected directory\n' >&2
  exit 1
fi

checksum="$(sha256sum -- "$archive_real" | awk '{print $1}')"
if [[ ! "$checksum" =~ ^[0-9a-f]{64}$ ]]; then
  printf 'backup archive checksum is invalid\n' >&2
  exit 1
fi

AUTH_BACKUP_SOURCE="$archive_real" "$sync_script"

timestamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > "$receipt_path" <<EOF
{
  "completedAt": "$timestamp",
  "archive": "$archive_real",
  "sha256": "$checksum",
  "target": "$RACKNERD_SSH_TARGET",
  "remotePath": "$RACKNERD_SFTP_DIR/$(basename -- "$archive_real")",
  "transport": "internal-sftp-chroot",
  "hostKeyAlias": "$RACKNERD_HOST_KEY_ALIAS"
}
EOF
chmod 0600 "$receipt_path"
printf 'backup_and_sync archive=%s sha256=%s\n' "$archive_real" "$checksum"
