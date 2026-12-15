"""Isolated release-script checks: all Docker/SSH/SFTP calls are test doubles."""

import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parent
REVISION = "a" * 40
IMAGE = b"test image bytes"


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="astra-auth-release-")
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.tools = self.root / "tools"
        self.tools.mkdir()
        self.log = self.root / "calls"
        self.log.touch()
        self.image = self.root / "release.tar.gz"
        self.image.write_bytes(IMAGE)
        self.backup = self.root / "snapshot.tgz"
        self.backup.write_text("fixture")
        self.compose = self.root / "compose.yml"
        self.old = "image: astra-auth:old-prod\n"
        self.compose.write_text(self.old)
        self.env = {
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "HOME": str(self.root),
            "TMPDIR": str(self.root),
            "LC_ALL": "C",
            "LOG": str(self.log),
            "RELEASE_REVISION": REVISION,
            "EXPECTED_REVISION": REVISION,
            "IMAGE_ARCHIVE": str(self.image),
            "IMAGE_ARCHIVE_SHA256": hashlib.sha256(IMAGE).hexdigest(),
            "EXPECTED_IMAGE_SHA256": hashlib.sha256(IMAGE).hexdigest(),
            "AUTH_BACKUP_ARCHIVE": str(self.backup),
            "AUTH_BACKUP_SOURCE": str(self.backup),
            "RACKNERD_STANDBY_DIR": str(self.root / "standby"),
            "RACKNERD_STAGE_TARGET": "astra-auth-stage@test.invalid",
            "RACKNERD_STAGE_PORT": "22",
            "RACKNERD_STAGE_IDENTITY": str(self.image),
            "RACKNERD_STAGE_KNOWN_HOSTS": str(self.image),
            "RACKNERD_STAGE_HOST_KEY_ALIAS": "fixture",
            "RACKNERD_SSH_TARGET": "sync@test.invalid",
            "RACKNERD_KNOWN_HOSTS": str(self.image),
            "RACKNERD_SSH_IDENTITY": str(self.image),
            "RACKNERD_HOST_KEY_ALIAS": "fixture",
            "FIXTURE_BACKUP": str(self.backup),
        }
        self.mock(self.bin / "docker", r"""case "$1/$2" in
    image/inspect)
        echo "{\"org.opencontainers.image.revision\":\"$RELEASE_REVISION\",\"org.opencontainers.image.source\":\"https://github.com/kisnows/astra-auth\"}|linux|amd64"
        ;;
    load/--input)
        echo "load $3" >> "$LOG"
        cmp -- "$3" "$IMAGE_ARCHIVE"
        ;;
    inspect/--format) echo "${HEALTH:-healthy}" ;;
    compose/-f) printf 'compose %s\n' "$(cat "$3")" >> "$LOG" ;;
esac""")
        self.mock(self.bin / "sleep", ":")
        self.mock(self.bin / "scp", 'echo scp >> "$LOG"; exit "${SCP_STATUS:-0}"')
        self.mock(self.bin / "ssh", 'echo ssh >> "$LOG"; exit "${SSH_STATUS:-0}"')
        self.mock(self.tools / "backup.sh", "echo backed-up")
        self.mock(self.tools / "backup-and-sync-racknerd.sh",
                  'echo sync >> "$LOG"; if [[ ${SYNC_STATUS:-0} != 0 ]]; then exit "$SYNC_STATUS"; fi; '
                  'echo "backup_and_sync archive=$FIXTURE_BACKUP sha256=fixture"')
        (self.tools / "verify-deployment.py").write_text(
            'import os, sys\nsys.exit(int(os.getenv("VERIFY_STATUS", "0")))\n'
        )

    def mock(self, path, script):
        path.write_text("#!/usr/bin/env bash\nset -eu\n" + script + "\n")
        path.chmod(0o700)

    def run_script(self, filename, **env):
        original = SCRIPTS / filename
        if filename == "deploy-and-stage.sh":
            fixture = self.root / filename
            fixture.write_text(original.read_text()
                               .replace("/opt/astra-auth/tools/", f"{self.tools}/")
                               .replace("/opt/astra-auth/compose.yml", str(self.compose)))
            original = fixture
        return subprocess.run(["bash", original], env=self.env | env,
                              capture_output=True, text=True, timeout=20)

    def check_rollback(self, **env):
        result = self.run_script("deploy-and-stage.sh", **env)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertEqual(self.compose.read_text(), self.old)
        self.assertIn("previous Compose reapplied", result.stderr)
        self.assertIn("compose image: astra-auth:old-prod", self.log.read_text())
        self.assertNotIn("sync", self.log.read_text())

    def test_health_timeout_restores_old_compose(self):
        self.check_rollback(HEALTH="unhealthy")

    def test_production_verification_failure_restores_old_compose(self):
        self.check_rollback(VERIFY_STATUS="12")

    def check_staging_failure(self, expected, **env):
        result = self.run_script("deploy-and-stage.sh", **env)
        self.assertEqual(result.returncode, expected, result.stderr)
        self.assertIn("dmit=healthy racknerd=failed", result.stderr)
        self.assertEqual(self.compose.read_text(), f"image: astra-auth:{REVISION}-prod\n")
        self.assertNotIn("old-prod", self.log.read_text())

    def test_backup_sync_failure_keeps_healthy_production(self):
        self.check_staging_failure(13, SYNC_STATUS="13")

    def test_remote_stage_failure_keeps_healthy_production(self):
        self.check_staging_failure(14, SSH_STATUS="14")

    def test_full_retry_after_stage_failure_preserves_original_rollback(self):
        self.check_staging_failure(14, SSH_STATUS="14")
        receipt = self.compose.with_name(f"compose.yml.before-{REVISION}")
        self.assertEqual(receipt.read_bytes(), self.old.encode())
        previous_calls = self.log.read_bytes()
        retry = self.run_script("deploy-and-stage.sh", VERIFY_STATUS="12")
        self.assertNotEqual(retry.returncode, 0)
        self.assertIn("refusing full retry", retry.stderr)
        self.assertNotIn("previous Compose reapplied", retry.stderr)
        self.assertEqual(receipt.read_bytes(), self.old.encode())
        self.assertEqual(self.compose.read_text(), f"image: astra-auth:{REVISION}-prod\n")
        self.assertEqual(self.log.read_bytes(), previous_calls)

    def test_full_retry_after_successful_production_rollback_is_allowed(self):
        self.check_rollback(VERIFY_STATUS="12")
        receipt = self.compose.with_name(f"compose.yml.before-{REVISION}")
        original_inode = receipt.stat().st_ino
        retry = self.run_script("deploy-and-stage.sh")
        self.assertEqual(retry.returncode, 0, retry.stderr)
        self.assertEqual(receipt.read_bytes(), self.old.encode())
        self.assertEqual(receipt.stat().st_ino, original_inode)

    def test_active_revision_without_rollback_copy_is_not_redeployed(self):
        self.compose.write_text(f"image: astra-auth:{REVISION}-prod\n")
        retry = self.run_script("deploy-and-stage.sh")
        self.assertNotEqual(retry.returncode, 0)
        self.assertIn("no Compose image change", retry.stderr)
        self.assertFalse(self.compose.with_name(f"compose.yml.before-{REVISION}").exists())
        self.assertEqual(self.log.read_text(), "")

    def test_deploy_and_stage_success(self):
        result = self.run_script("deploy-and-stage.sh")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("dmit=healthy racknerd=staged", result.stdout)

    def test_stage_load_uses_private_copy_and_cleans_it(self):
        result = self.run_script("racknerd-standby-stage.sh")
        self.assertEqual(result.returncode, 0, result.stderr)
        path = Path(self.log.read_text().strip().removeprefix("load "))
        self.assertNotEqual(path, self.image)
        self.assertFalse(path.parent.exists())
        self.assertTrue((self.root / "standby/releases" / f"{REVISION}.revision").exists())

    def test_stage_rejects_wrong_digest_before_docker_load(self):
        result = self.run_script("racknerd-standby-stage.sh", EXPECTED_IMAGE_SHA256="0" * 64)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SHA-256 does not match", result.stderr)
        self.assertEqual(self.log.read_text(), "")

    def sftp_fixture(self):
        remote = self.root / "remote"
        remote.mkdir()
        mock = self.bin / "sftp"
        mock.write_text('''#!/usr/bin/env python3
import os, shlex, shutil, sys
from pathlib import Path
remote = Path(os.environ["TMPDIR"]) / "remote"
batch = Path(sys.argv[sys.argv.index("-b") + 1])
for line in batch.read_text().splitlines():
    cmd, *args = shlex.split(line)
    path = lambda name: remote / Path(name).name
    try:
        if cmd == "ls" and not path(args[0]).exists():
            sys.exit(1)
        if cmd == "put":
            shutil.copyfile(args[1], path(args[2]))
        if cmd == "get":
            if os.getenv("FAIL_STEP") == "verify" and not args[0].endswith(".partial"):
                sys.exit(15)
            shutil.copyfile(path(args[0]), args[1])
        if cmd == "rename":
            path(args[0]).rename(path(args[1]))
        if cmd == "chmod" and os.getenv("FAIL_STEP") == "chmod" and args[1].endswith(".tgz"):
            sys.exit(16)
        if cmd in ("rm", "-rm"):
            path(args[0]).unlink(missing_ok=cmd == "-rm")
    except OSError:
        if not cmd.startswith("-"):
            sys.exit(1)
''')
        mock.chmod(0o700)
        return remote

    def test_sftp_final_permission_failure_cleans_partial_release(self):
        remote = self.sftp_fixture()
        result = self.run_script("racknerd-standby-sync.sh", FAIL_STEP="chmod")
        self.assertEqual(result.returncode, 16, result.stderr)
        self.assertEqual(list(remote.iterdir()), [])

    def test_sftp_final_readback_failure_cleans_both_published_files(self):
        remote = self.sftp_fixture()
        result = self.run_script("racknerd-standby-sync.sh", FAIL_STEP="verify")
        self.assertEqual(result.returncode, 15, result.stderr)
        self.assertEqual(list(remote.iterdir()), [])

    def test_sftp_preflight_preserves_existing_files(self):
        remote = self.sftp_fixture()
        existing = remote / "snapshot.tgz.partial"
        existing.write_text("another transfer")
        result = self.run_script("racknerd-standby-sync.sh")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(existing.read_text(), "another transfer")

    def test_sftp_success_preserves_published_pair(self):
        remote = self.sftp_fixture()
        result = self.run_script("racknerd-standby-sync.sh")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(sorted(p.name for p in remote.iterdir()),
                         ["snapshot.tgz", "snapshot.tgz.sha256"])


if __name__ == "__main__":
    unittest.main()
