#!/usr/bin/env bash
# Copy one verified AstraAuth backup to the RackNerd standby without replacing
# the last good snapshot. The destination is staging only and must stay stopped.
set -euo pipefail
umask 077

: "${AUTH_BACKUP_SOURCE:?set AUTH_BACKUP_SOURCE to a local backup archive}"
: "${RACKNERD_SSH_TARGET:?set RACKNERD_SSH_TARGET to user@host}"
: "${RACKNERD_STANDBY_DIR:?set RACKNERD_STANDBY_DIR to the remote standby directory}"
: "${RACKNERD_KNOWN_HOSTS:?set RACKNERD_KNOWN_HOSTS to a pinned known_hosts file}"

RACKNERD_SSH_PORT="${RACKNERD_SSH_PORT:-22}"

if [[ "$RACKNERD_STANDBY_DIR" != /* || "$RACKNERD_STANDBY_DIR" == *"'"* || "$RACKNERD_STANDBY_DIR" == *$'\n'* ]]; then
  printf 'RACKNERD_STANDBY_DIR must be an absolute path without shell quoting characters\n' >&2
  exit 1
fi

if [[ ! -f "$AUTH_BACKUP_SOURCE" ]]; then
  printf 'backup archive does not exist: %s\n' "$AUTH_BACKUP_SOURCE" >&2
  exit 1
fi
if [[ ! -f "$RACKNERD_KNOWN_HOSTS" ]]; then
  printf 'known_hosts file does not exist: %s\n' "$RACKNERD_KNOWN_HOSTS" >&2
  exit 1
fi

archive_name="$(basename -- "$AUTH_BACKUP_SOURCE")"
if [[ ! "$archive_name" =~ ^[A-Za-z0-9._-]+\.tgz$ ]]; then
  printf 'backup filename must be a simple .tgz name: %s\n' "$archive_name" >&2
  exit 1
fi

checksum="$(sha256sum -- "$AUTH_BACKUP_SOURCE" | awk '{print $1}')"
if [[ ! "$checksum" =~ ^[0-9a-f]{64}$ ]]; then
  printf 'could not calculate a SHA-256 checksum\n' >&2
  exit 1
fi

ssh_args=(
  -p "$RACKNERD_SSH_PORT"
  -o BatchMode=yes
  -o IdentitiesOnly=yes
  -o StrictHostKeyChecking=yes
  -o UserKnownHostsFile="$RACKNERD_KNOWN_HOSTS"
)
remote_dir="$RACKNERD_STANDBY_DIR/snapshots"
remote_tmp="$remote_dir/$archive_name.partial"
remote_archive="$remote_dir/$archive_name"
remote_manifest="$remote_dir/$archive_name.sha256"

ssh "${ssh_args[@]}" "$RACKNERD_SSH_TARGET" \
  "umask 077; mkdir -p -- '$remote_dir'; test ! -e '$remote_tmp'; test ! -e '$remote_archive'; test ! -e '$remote_manifest'"

cleanup() {
  ssh "${ssh_args[@]}" "$RACKNERD_SSH_TARGET" \
    "rm -f -- '$remote_tmp' '$remote_manifest'" >/dev/null 2>&1 || true
}
trap cleanup ERR

scp "${ssh_args[@]}" -- "$AUTH_BACKUP_SOURCE" \
  "$RACKNERD_SSH_TARGET:$remote_tmp"

ssh "${ssh_args[@]}" "$RACKNERD_SSH_TARGET" \
  "expected='$checksum'; actual=\$(sha256sum -- '$remote_tmp' | awk '{print \$1}'); \\
   test \"\$actual\" = \"\$expected\"; \\
   mv -- '$remote_tmp' '$remote_archive'; \\
   printf '%s  %s\\n' \"\$expected\" '$archive_name' > '$remote_manifest'; \\
   chmod 0600 '$remote_archive' '$remote_manifest'"

trap - ERR
printf 'synced archive=%s sha256=%s target=%s:%s\n' \
  "$archive_name" "$checksum" "$RACKNERD_SSH_TARGET" "$remote_archive"
