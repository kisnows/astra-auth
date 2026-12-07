#!/usr/bin/env bash
# Load a published image and retain a verified Auth backup on RackNerd. This
# script deliberately does not start a container or bind the public issuer.
set -euo pipefail
umask 077

: "${IMAGE_ARCHIVE:?set IMAGE_ARCHIVE to a CI image tar.gz archive}"
: "${EXPECTED_REVISION:?set EXPECTED_REVISION to the published commit SHA}"
: "${EXPECTED_IMAGE_SHA256:?set EXPECTED_IMAGE_SHA256 to the CI image archive SHA-256}"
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
if [[ ! "$EXPECTED_IMAGE_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  printf 'EXPECTED_IMAGE_SHA256 must be a 64-character lowercase hex SHA-256\n' >&2
  exit 1
fi
if [[ "$RACKNERD_STANDBY_DIR" != /* || "$RACKNERD_STANDBY_DIR" == *$'\n'* ]]; then
  printf 'RACKNERD_STANDBY_DIR must be an absolute path\n' >&2
  exit 1
fi

# 只读取普通文件，将镜像复制到 staging 用户不可写的私有目录。
# 校验和 Docker load 均使用这份副本，不再读取上传路径。
image_scratch="$(mktemp -d /tmp/astra-auth-image.XXXXXXXX)"
trap 'rm -rf -- "$image_scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
private_image="$image_scratch/image.tar.gz"
python3 - "$IMAGE_ARCHIVE" "$private_image" <<'COPY_IMAGE'
import os
import shutil
import stat
import sys

fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
with os.fdopen(fd, "rb") as source:
    if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
        sys.exit("image archive must be a regular file")
    with open(sys.argv[2], "xb") as destination:
        shutil.copyfileobj(source, destination)
COPY_IMAGE
image_checksum="$(sha256sum -- "$private_image" | awk '{print $1}')"
if [[ "$image_checksum" != "$EXPECTED_IMAGE_SHA256" ]]; then
  printf 'image archive SHA-256 does not match EXPECTED_IMAGE_SHA256\n' >&2
  exit 1
fi
docker load --input "$private_image" >/dev/null
rm -f -- "$private_image"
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
standby_real="$(realpath -- "$RACKNERD_STANDBY_DIR")"
snapshot_dir="$standby_real/snapshots"
snapshot_dir_real="$(realpath -- "$snapshot_dir" 2>/dev/null || true)"
archive_real="$(realpath -- "$AUTH_BACKUP_ARCHIVE" 2>/dev/null || true)"
if [[ -z "$snapshot_dir_real" || "$snapshot_dir_real" != "$snapshot_dir" || -z "$archive_real" || -L "$AUTH_BACKUP_ARCHIVE" || ! -f "$AUTH_BACKUP_ARCHIVE" ]]; then
  printf 'backup archive must be a regular file and the standby snapshots directory must resolve safely\n' >&2
  exit 1
fi
verified_dir="$RACKNERD_STANDBY_DIR/verified-snapshots"
mkdir -p -- "$verified_dir"
chmod 0700 -- "$verified_dir"
snapshot_path="$verified_dir/$archive_name"
manifest_path="$verified_dir/$archive_name.sha256"
if [[ -e "$snapshot_path" || -L "$snapshot_path" || -e "$manifest_path" || -L "$manifest_path" ]]; then
  printf 'verified backup already exists for %s\n' "$archive_name" >&2
  exit 1
fi
install -m 0600 -- "$AUTH_BACKUP_ARCHIVE" "$snapshot_path"
printf '%s  %s\n' "$checksum" "$archive_name" > "$manifest_path"
chmod 0600 -- "$manifest_path"
printf '%s\n' "$EXPECTED_REVISION" > \
  "$RACKNERD_STANDBY_DIR/releases/$EXPECTED_REVISION.revision"
printf 'staged revision=%s backup=%s sha256=%s; container not started\n' \
  "$EXPECTED_REVISION" "$archive_name" "$checksum"
