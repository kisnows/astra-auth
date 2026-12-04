#!/usr/bin/env bash
# Load a published image and retain a verified Auth backup on RackNerd. This
# script deliberately does not start a container or bind the public issuer.
set -euo pipefail
umask 077

: "${IMAGE_ARCHIVE:?set IMAGE_ARCHIVE to a CI image tar.gz archive}"
: "${EXPECTED_REVISION:?set EXPECTED_REVISION to the published commit SHA}"
: "${EXPECTED_SOURCE:=https://github.com/kisnows/astra-auth}"
: "${AUTH_BACKUP_ARCHIVE:?set AUTH_BACKUP_ARCHIVE to a verified .tgz backup}"
: "${RACKNERD_STANDBY_DIR:?set RACKNERD_STANDBY_DIR to the staging directory}"

if [[ ! -f "$IMAGE_ARCHIVE" || ! -f "$AUTH_BACKUP_ARCHIVE" ]]; then
  printf 'image archive and Auth backup archive must both exist\n' >&2
  exit 1
fi
if [[ ! "$EXPECTED_REVISION" =~ ^[0-9a-f]{40}$ ]]; then
  printf 'EXPECTED_REVISION must be a 40-character commit SHA\n' >&2
  exit 1
fi
if [[ "$RACKNERD_STANDBY_DIR" != /* || "$RACKNERD_STANDBY_DIR" == *$'\n'* ]]; then
  printf 'RACKNERD_STANDBY_DIR must be an absolute path\n' >&2
  exit 1
fi

docker load --input "$IMAGE_ARCHIVE" >/dev/null
image="astra-auth:$EXPECTED_REVISION"
metadata="$(docker image inspect "$image" --format '{{json .Config.Labels}}|{{.Os}}|{{.Architecture}}')"
if [[ "$metadata" != *"org.opencontainers.image.revision\":\"$EXPECTED_REVISION\""* ]]; then
  printf 'loaded image revision does not match EXPECTED_REVISION\n' >&2
  exit 1
fi
if [[ "$metadata" != *"org.opencontainers.image.source\":\"$EXPECTED_SOURCE\""* ]]; then
  printf 'loaded image source label does not match EXPECTED_SOURCE\n' >&2
  exit 1
fi
if [[ "$metadata" != *"|linux|amd64" ]]; then
  printf 'loaded image is not linux/amd64\n' >&2
  exit 1
fi

mkdir -p -- "$RACKNERD_STANDBY_DIR/releases" "$RACKNERD_STANDBY_DIR/snapshots"
archive_name="$(basename -- "$AUTH_BACKUP_ARCHIVE")"
if [[ ! "$archive_name" =~ ^[A-Za-z0-9._-]+\.tgz$ ]]; then
  printf 'backup filename must be a simple .tgz name\n' >&2
  exit 1
fi
checksum="$(sha256sum -- "$AUTH_BACKUP_ARCHIVE" | awk '{print $1}')"
snapshot_path="$RACKNERD_STANDBY_DIR/snapshots/$archive_name"
if [[ "$(realpath -- "$AUTH_BACKUP_ARCHIVE")" != "$(realpath -- "$snapshot_path" 2>/dev/null || true)" ]]; then
  install -m 0600 -- "$AUTH_BACKUP_ARCHIVE" "$snapshot_path"
else
  chmod 0600 -- "$snapshot_path"
fi
printf '%s  %s\n' "$checksum" "$archive_name" > \
  "$RACKNERD_STANDBY_DIR/snapshots/$archive_name.sha256"
chmod 0600 -- "$RACKNERD_STANDBY_DIR/snapshots/$archive_name.sha256"
printf '%s\n' "$EXPECTED_REVISION" > \
  "$RACKNERD_STANDBY_DIR/releases/$EXPECTED_REVISION.revision"
printf 'staged revision=%s backup=%s sha256=%s; container not started\n' \
  "$EXPECTED_REVISION" "$archive_name" "$checksum"
