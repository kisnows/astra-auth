#!/usr/bin/env bash
# Deploy one verified AstraAuth image on dmit, then stage the same release on
# RackNerd. The script never changes DNS or starts a public standby service.
set -euo pipefail
umask 077

: "${RELEASE_REVISION:?set RELEASE_REVISION to the 40-character commit SHA}"
: "${IMAGE_ARCHIVE:?set IMAGE_ARCHIVE to the CI image archive}"
: "${IMAGE_ARCHIVE_SHA256:?set IMAGE_ARCHIVE_SHA256 to the expected archive SHA-256}"
: "${EXPECTED_SOURCE:=https://github.com/kisnows/astra-auth}"
: "${RACKNERD_STAGE_TARGET:?set RACKNERD_STAGE_TARGET to the restricted staging SSH target}"
: "${RACKNERD_STAGE_PORT:?set RACKNERD_STAGE_PORT to the staging SSH port}"
: "${RACKNERD_STAGE_IDENTITY:?set RACKNERD_STAGE_IDENTITY to the restricted staging key}"
: "${RACKNERD_STAGE_KNOWN_HOSTS:?set RACKNERD_STAGE_KNOWN_HOSTS to the pinned known_hosts file}"
: "${RACKNERD_STAGE_HOST_KEY_ALIAS:?set RACKNERD_STAGE_HOST_KEY_ALIAS to the pinned host-key alias}"
: "${RACKNERD_STAGE_DIR:=/opt/astra-auth-standby/incoming}"
: "${RACKNERD_STAGE_COMMAND:=/usr/local/sbin/astra-auth-racknerd-stage}"

if [[ ! "$RELEASE_REVISION" =~ ^[0-9a-f]{40}$ ]]; then
  printf 'RELEASE_REVISION must be a 40-character commit SHA\n' >&2
  exit 1
fi
if [[ ! "$IMAGE_ARCHIVE_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  printf 'IMAGE_ARCHIVE_SHA256 must be a 64-character SHA-256\n' >&2
  exit 1
fi
if [[ ! -f "$IMAGE_ARCHIVE" ]]; then
  printf 'image archive does not exist: %s\n' "$IMAGE_ARCHIVE" >&2
  exit 1
fi
if [[ "$RACKNERD_STAGE_DIR" != /opt/astra-auth-standby/incoming || "$RACKNERD_STAGE_DIR" == *$'\n'* ]]; then
  printf 'RACKNERD_STAGE_DIR must be the fixed RackNerd incoming path\n' >&2
  exit 1
fi
if [[ ! "$RACKNERD_STAGE_TARGET" =~ ^astra-auth-stage@[A-Za-z0-9._:-]+$ ]]; then
  printf 'RACKNERD_STAGE_TARGET must use the astra-auth-stage account\n' >&2
  exit 1
fi
if [[ "$RACKNERD_STAGE_COMMAND" != /usr/local/sbin/astra-auth-racknerd-stage ]]; then
  printf 'RACKNERD_STAGE_COMMAND must be /usr/local/sbin/astra-auth-racknerd-stage\n' >&2
  exit 1
fi

archive_sha256="$(sha256sum -- "$IMAGE_ARCHIVE" | awk '{print $1}')"
if [[ "$archive_sha256" != "$IMAGE_ARCHIVE_SHA256" ]]; then
  printf 'image archive SHA-256 does not match the expected release value\n' >&2
  exit 1
fi

# The existing production tools own backup, Compose and deployment metadata.
# Keep those paths explicit so this wrapper cannot silently target another app.
backup_script="/opt/astra-auth/tools/backup.sh"
verify_script="/opt/astra-auth/tools/verify-deployment.py"
compose_file="/opt/astra-auth/compose.yml"
if [[ ! -x "$backup_script" || ! -f "$verify_script" || ! -f "$compose_file" ]]; then
  printf 'AstraAuth production tools are missing on dmit\n' >&2
  exit 1
fi

# 锁住整个发布过程，避免另一次发布覆盖本次 Compose 备份。
exec {deploy_lock}>"${compose_file}.deploy.lock"
flock -n "$deploy_lock"

compose_backup="${compose_file}.before-${RELEASE_REVISION}"
compose_pending="${compose_file}.pending"
release_phase=preparing
compose_backup_tmp=

finish_release() {
  local status=$?
  trap - EXIT
  if (( status != 0 )); then
    case "$release_phase" in
      production)
        if cp -- "$compose_backup" "$compose_pending" &&
          mv -- "$compose_pending" "$compose_file" &&
          docker compose -f "$compose_file" up -d --no-build >/dev/null; then
          printf 'dmit deployment failed; previous Compose reapplied (health not verified)\n' >&2
        else
          printf 'dmit deployment failed and rollback failed; backup=%s\n' "$compose_backup" >&2
        fi
        ;;
      staging)
        printf 'release=%s dmit=healthy racknerd=failed; production not rolled back\n' "$RELEASE_REVISION" >&2
        ;;
    esac
  fi
  rm -f -- "$compose_pending" || true
  if [[ -n "$compose_backup_tmp" ]]; then
    rm -f -- "$compose_backup_tmp" || true
  fi
  exit "$status"
}
trap finish_release EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

sed -E "s#(image:[[:space:]]*astra-auth:)[^[:space:]]+#\\1$RELEASE_REVISION-prod#" \
  "$compose_file" > "$compose_pending"

# A full release must not replace its rollback target. A retry from the
# identical original Compose is allowed; an already switched or otherwise
# changed Compose requires an explicit operator recovery path.
if [[ -e "$compose_backup" || -L "$compose_backup" ]]; then
  if [[ -L "$compose_backup" || ! -f "$compose_backup" ]] ||
    ! cmp -s -- "$compose_backup" "$compose_file"; then
    printf 'refusing full retry: current Compose differs from original rollback copy; use standby-only recovery if dmit passed verification\n' >&2
    exit 1
  fi
fi
compare_status=0
cmp -s -- "$compose_pending" "$compose_file" || compare_status=$?
if (( compare_status == 0 )); then
  printf 'refusing full retry: no Compose image change; use standby-only recovery if dmit passed verification\n' >&2
  exit 1
elif (( compare_status != 1 )); then
  printf 'could not compare current and pending Compose\n' >&2
  exit 1
fi

docker load --input "$IMAGE_ARCHIVE" >/dev/null
image="astra-auth:$RELEASE_REVISION"
metadata="$(docker image inspect "$image" --format '{{json .Config.Labels}}|{{.Os}}|{{.Architecture}}')"
if [[ "$metadata" != *"org.opencontainers.image.revision\":\"$RELEASE_REVISION\""* ]]; then
  printf 'loaded image revision does not match RELEASE_REVISION\n' >&2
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


backup_output="$($backup_script 2>&1)"
printf '%s\n' "$backup_output"

docker tag "$image" "astra-auth:$RELEASE_REVISION-prod"
if [[ ! -e "$compose_backup" ]]; then
  compose_backup_tmp="$(mktemp -- "${compose_backup}.tmp.XXXXXXXX")"
  cp -- "$compose_file" "$compose_backup_tmp"
  # Publish complete bytes atomically, without replacing any existing copy.
  ln -T -- "$compose_backup_tmp" "$compose_backup"
  rm -- "$compose_backup_tmp"
  compose_backup_tmp=
fi
release_phase=production
mv -- "$compose_pending" "$compose_file"

docker compose -f "$compose_file" up -d --no-build
for _ in $(seq 1 60); do
  health="$(docker inspect --format '{{.State.Health.Status}}' astra-auth 2>/dev/null || true)"
  [[ "$health" == healthy ]] && break
  sleep 2
done
if [[ "${health:-}" != healthy ]]; then
  printf 'dmit AstraAuth did not become healthy\n' >&2
  exit 1
fi
python3 "$verify_script"
# 生产验收已通过，后续 RackNerd 故障只影响温备。
release_phase=staging

# The backup wrapper creates a fresh archive and atomically synchronizes it to
# RackNerd. Its output is retained so staging uses the exact same archive.
sync_output="$(RACKNERD_SYNC_ENV=/etc/astra-auth/racknerd-sync.env \
  /opt/astra-auth/tools/backup-and-sync-racknerd.sh 2>&1)"
printf '%s\n' "$sync_output"
archive_path="$(printf '%s\n' "$sync_output" | sed -n 's/^backup_and_sync archive=\([^ ]*\) sha256=.*/\1/p')"
if [[ -z "$archive_path" || ! -f "$archive_path" ]]; then
  printf 'backup-and-sync did not return a usable archive path\n' >&2
  exit 1
fi
image_name="$(basename -- "$IMAGE_ARCHIVE")"
backup_name="$(basename -- "$archive_path")"
if [[ ! "$image_name" =~ ^[A-Za-z0-9._-]+\.tar\.gz$ || ! "$backup_name" =~ ^[A-Za-z0-9._-]+\.tgz$ ]]; then
  printf 'archive filenames must be simple .tar.gz and .tgz names\n' >&2
  exit 1
fi

scp -q -i "$RACKNERD_STAGE_IDENTITY" -P "$RACKNERD_STAGE_PORT" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$RACKNERD_STAGE_KNOWN_HOSTS" \
  -o HostKeyAlias="$RACKNERD_STAGE_HOST_KEY_ALIAS" \
  "$IMAGE_ARCHIVE" "$RACKNERD_STAGE_TARGET:$RACKNERD_STAGE_DIR/$image_name"
scp -q -i "$RACKNERD_STAGE_IDENTITY" -P "$RACKNERD_STAGE_PORT" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$RACKNERD_STAGE_KNOWN_HOSTS" \
  -o HostKeyAlias="$RACKNERD_STAGE_HOST_KEY_ALIAS" \
  "$archive_path" "$RACKNERD_STAGE_TARGET:$RACKNERD_STAGE_DIR/$backup_name"

ssh -i "$RACKNERD_STAGE_IDENTITY" -p "$RACKNERD_STAGE_PORT" \
  -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$RACKNERD_STAGE_KNOWN_HOSTS" \
  -o HostKeyAlias="$RACKNERD_STAGE_HOST_KEY_ALIAS" \
  "$RACKNERD_STAGE_TARGET" \
  "sudo -- '$RACKNERD_STAGE_COMMAND' '$RACKNERD_STAGE_DIR/$image_name' '$RELEASE_REVISION' '$IMAGE_ARCHIVE_SHA256' '$RACKNERD_STAGE_DIR/$backup_name' '/opt/astra-auth-standby'"

release_phase=done
printf 'release=%s dmit=healthy racknerd=staged\n' "$RELEASE_REVISION"
