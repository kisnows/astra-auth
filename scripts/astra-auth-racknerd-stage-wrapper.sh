#!/usr/bin/env bash
# Root-owned RackNerd wrapper for the restricted AstraAuth staging account.
# It accepts only the fixed staging paths and delegates to the checked-in
# staging script. It never starts a public Auth container.
set -euo pipefail
umask 077

readonly standby_root='/opt/astra-auth-standby'
readonly incoming_root="$standby_root/incoming"
readonly stage_script="$standby_root/tools/racknerd-standby-stage.sh"

if (( $# != 5 )); then
  printf 'usage: %s IMAGE_ARCHIVE EXPECTED_REVISION EXPECTED_IMAGE_SHA256 AUTH_BACKUP_ARCHIVE STANDBY_ROOT\n' "$0" >&2
  exit 64
fi

image_archive=$1
expected_revision=$2
expected_image_sha256=$3
auth_backup_archive=$4
requested_root=$5

if [[ "$requested_root" != "$standby_root" ]]; then
  printf 'standby root is fixed to %s\n' "$standby_root" >&2
  exit 1
fi
if [[ ! "$expected_revision" =~ ^[0-9a-f]{40}$ ]]; then
  printf 'expected revision must be a 40-character commit SHA\n' >&2
  exit 1
fi
if [[ ! "$expected_image_sha256" =~ ^[0-9a-f]{64}$ ]]; then
  printf 'expected image SHA-256 must be a 64-character lowercase hex value\n' >&2
  exit 1
fi

for archive in "$image_archive" "$auth_backup_archive"; do
  if [[ "$archive" != "$incoming_root/"* || "$archive" == *$'\n'* ]]; then
    printf 'archive must be under the fixed staging incoming directory\n' >&2
    exit 1
  fi
  archive_name=${archive##*/}
  archive_relative=${archive#"$incoming_root/"}
  if [[ "$archive_relative" == */* ]]; then
    printf 'archive must be directly inside the staging incoming directory\n' >&2
    exit 1
  fi
  if [[ -z "$archive_name" || ! "$archive_name" =~ ^[A-Za-z0-9._-]+$ || "$archive_name" == .* ]]; then
    printf 'archive filename contains unsupported characters\n' >&2
    exit 1
  fi
  if [[ -L "$archive" || ! -f "$archive" ]]; then
    printf 'archive must be a regular non-symlink file\n' >&2
    exit 1
  fi
done

if [[ ! "$image_archive" =~ \.tar\.gz$ || ! "$auth_backup_archive" =~ \.tgz$ ]]; then
  printf 'unexpected archive extension\n' >&2
  exit 1
fi
if [[ ! -x "$stage_script" ]]; then
  printf 'staging script is missing or not executable\n' >&2
  exit 1
fi

# Use a minimal environment so caller-controlled variables cannot alter the
# staging script when sudo invokes this wrapper.
exec /usr/bin/env -i \
  PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  IMAGE_ARCHIVE="$image_archive" \
  EXPECTED_REVISION="$expected_revision" \
  EXPECTED_IMAGE_SHA256="$expected_image_sha256" \
  AUTH_BACKUP_ARCHIVE="$auth_backup_archive" \
  RACKNERD_STANDBY_DIR="$standby_root" \
  "$stage_script"
