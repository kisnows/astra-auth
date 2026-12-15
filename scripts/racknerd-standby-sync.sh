#!/usr/bin/env bash
# Copy one verified AstraAuth backup to the RackNerd standby through the
# restricted internal-sftp account. The destination is staging only and must
# stay stopped. The account cannot execute remote shell commands.
set -euo pipefail
umask 077

: "${AUTH_BACKUP_SOURCE:?set AUTH_BACKUP_SOURCE to a local backup archive}"
: "${RACKNERD_SSH_TARGET:?set RACKNERD_SSH_TARGET to user@host}"
: "${RACKNERD_KNOWN_HOSTS:?set RACKNERD_KNOWN_HOSTS to a pinned known_hosts file}"
: "${RACKNERD_SSH_IDENTITY:?set RACKNERD_SSH_IDENTITY to the dedicated private key}"
: "${RACKNERD_HOST_KEY_ALIAS:?set RACKNERD_HOST_KEY_ALIAS to the pinned host-key alias}"

RACKNERD_SSH_PORT="${RACKNERD_SSH_PORT:-22}"
# This is the path visible inside the astra-auth-sync SFTP chroot. The real
# host path is /opt/astra-auth-standby/snapshots.
RACKNERD_SFTP_DIR="${RACKNERD_SFTP_DIR:-/snapshots}"

if [[ "$RACKNERD_SFTP_DIR" != /* || "$RACKNERD_SFTP_DIR" == *".."* || "$RACKNERD_SFTP_DIR" == *" "* || "$RACKNERD_SFTP_DIR" == *$'\n'* ]]; then
  printf 'RACKNERD_SFTP_DIR must be an absolute SFTP path without traversal or whitespace\n' >&2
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
if [[ ! -f "$RACKNERD_SSH_IDENTITY" ]]; then
  printf 'SSH identity does not exist: %s\n' "$RACKNERD_SSH_IDENTITY" >&2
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

sftp_args=(
  -F /dev/null
  -P "$RACKNERD_SSH_PORT"
  -i "$RACKNERD_SSH_IDENTITY"
  -o BatchMode=yes
  -o IdentitiesOnly=yes
  -o StrictHostKeyChecking=yes
  -o UserKnownHostsFile="$RACKNERD_KNOWN_HOSTS"
  -o HostKeyAlias="$RACKNERD_HOST_KEY_ALIAS"
)
scratch="$(mktemp -d)"
transfer_id="${scratch##*/}"
remote_tmp="$RACKNERD_SFTP_DIR/$archive_name.$transfer_id.partial"
remote_manifest_tmp="$RACKNERD_SFTP_DIR/$archive_name.sha256.$transfer_id.partial"
remote_archive="$RACKNERD_SFTP_DIR/$archive_name"
remote_manifest="$RACKNERD_SFTP_DIR/$archive_name.sha256"

sync_succeeded=0
transfer_started=0
published_archive=0
published_manifest=0
make_batch() {
  mktemp "$scratch/batch.XXXXXXXX"
}
run_batch() {
  local batch="$1"
  sftp "${sftp_args[@]}" -b "$batch" "$RACKNERD_SSH_TARGET"
}
cleanup() {
  local batch status=$?
  trap - EXIT
  if [[ "$sync_succeeded" == 0 && "$transfer_started" == 1 ]]; then
    batch="$scratch/cleanup"
    # SFTP 的 - 前缀使单条删除失败后仍继续；先撤掉完成标记。
    {
      if [[ "$published_manifest" == 1 ]]; then
        printf '%s\n' "-rm $remote_manifest"
      fi
      if [[ "$published_archive" == 1 ]]; then
        printf '%s\n' "-rm $remote_archive"
      fi
      printf '%s\n' "-rm $remote_tmp" "-rm $remote_manifest_tmp"
    } > "$batch"
    if ! run_batch "$batch" >/dev/null; then
      printf 'SFTP cleanup connection failed; inspect snapshot %s\n' "$archive_name" >&2
    fi
  fi
  rm -rf -- "$scratch" || true
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Refuse to overwrite a snapshot or any in-progress transfer. This check is
# deliberately separate from upload because the restricted account has no
# remote shell for mkdir/test commands.
remote_exists() {
  local path="$1"
  local batch
  batch="$(make_batch)"
  printf 'ls %s\n' "$path" > "$batch"
  run_batch "$batch" >/dev/null 2>&1
}

for remote_path in "$RACKNERD_SFTP_DIR/$archive_name.partial" \
  "$RACKNERD_SFTP_DIR/$archive_name.sha256.partial" "$remote_archive" "$remote_manifest"; do
  if remote_exists "$remote_path"; then
    printf 'remote snapshot or transfer marker already exists for %s\n' "$archive_name" >&2
    exit 1
  fi
done

upload_batch="$(make_batch)"
{
  printf 'put -p %s %s\n' "$AUTH_BACKUP_SOURCE" "$remote_tmp"
  printf 'chmod 600 %s\n' "$remote_tmp"
} > "$upload_batch"
transfer_started=1
run_batch "$upload_batch" >/dev/null

# Read the uploaded .partial file back through SFTP before publishing it.
verify_path="$scratch/verify_path"
verify_batch="$(make_batch)"
printf 'get %s %s\n' "$remote_tmp" "$verify_path" > "$verify_batch"
run_batch "$verify_batch" >/dev/null
remote_checksum="$(sha256sum -- "$verify_path" | awk '{print $1}')"
if [[ "$remote_checksum" != "$checksum" ]]; then
  printf 'SFTP read-back checksum mismatch: expected=%s actual=%s\n' "$checksum" "$remote_checksum" >&2
  exit 1
fi

manifest_path="$scratch/manifest_path"
printf '%s  %s\n' "$checksum" "$archive_name" > "$manifest_path"
manifest_upload_batch="$(make_batch)"
{
  printf 'put -p %s %s\n' "$manifest_path" "$remote_manifest_tmp"
  printf 'chmod 600 %s\n' "$remote_manifest_tmp"
} > "$manifest_upload_batch"
run_batch "$manifest_upload_batch" >/dev/null

# Publish the archive first and the manifest second. A reader must require
# both final files. If a publish or permission step fails, cleanup removes
# only paths this invocation successfully published and all temporary markers.
publish_batch="$(make_batch)"
printf 'rename %s %s\n' "$remote_tmp" "$remote_archive" > "$publish_batch"
run_batch "$publish_batch" >/dev/null
published_archive=1

archive_mode_batch="$(make_batch)"
printf 'chmod 600 %s\n' "$remote_archive" > "$archive_mode_batch"
run_batch "$archive_mode_batch" >/dev/null

publish_manifest_batch="$(make_batch)"
printf 'rename %s %s\n' "$remote_manifest_tmp" "$remote_manifest" > "$publish_manifest_batch"
run_batch "$publish_manifest_batch" >/dev/null
published_manifest=1

manifest_mode_batch="$(make_batch)"
printf 'chmod 600 %s\n' "$remote_manifest" > "$manifest_mode_batch"
run_batch "$manifest_mode_batch" >/dev/null

final_verify="$scratch/final_verify"
final_verify_batch="$(make_batch)"
printf 'get %s %s\n' "$remote_archive" "$final_verify" > "$final_verify_batch"
run_batch "$final_verify_batch" >/dev/null
final_checksum="$(sha256sum -- "$final_verify" | awk '{print $1}')"
if [[ "$final_checksum" != "$checksum" ]]; then
  printf 'published snapshot checksum mismatch: expected=%s actual=%s\n' "$checksum" "$final_checksum" >&2
  exit 1
fi

sync_succeeded=1
printf 'synced archive=%s sha256=%s target=%s:%s\n' \
  "$archive_name" "$checksum" "$RACKNERD_SSH_TARGET" "$remote_archive"
