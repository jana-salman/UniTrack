import io
import hashlib
import json
import runpy
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path


audit = runpy.run_path(str(Path(__file__).with_name("audit-image.py")))
audit_archive = audit["audit_archive"]
AuditError = audit["AuditError"]
REFERENCE = "ghcr.io/jana-salman/unitrack-users:fixture"
REVISION = "a" * 40


def tar_bytes(files):
    result = io.BytesIO()
    with tarfile.open(fileobj=result, mode="w") as archive:
        for path, data in files:
            header = tarfile.TarInfo(path)
            header.size = len(data)
            archive.addfile(header, io.BytesIO(data))
    return result.getvalue()


class ImageAuditTest(unittest.TestCase):
    def check_archive(self, layers, env=None, reference=REFERENCE, revision=REVISION):
        config = {
            "os": "linux",
            "architecture": "amd64",
            "config": {"Env": env or [], "Labels": {
                "org.opencontainers.image.source": "https://github.com/jana-salman/UniTrack",
                "org.opencontainers.image.revision": revision,
                "org.opencontainers.image.title": "UniTrack users",
            }},
        }
        files = [(f"layer-{index}.tar", layer) for index, layer in enumerate(layers)]
        manifest = [{"RepoTags": [reference], "Config": "config.json", "Layers": [p for p, _ in files]}]
        files += [("config.json", json.dumps(config).encode()),
                  ("manifest.json", json.dumps(manifest).encode())]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "image.tar"
            path.write_bytes(tar_bytes(files))
            return audit_archive(path, REFERENCE, REVISION, "users")

    def test_clean_layers(self):
        self.assertEqual(self.check_archive([tar_bytes([("app.js", b"public code")])] * 2), 2)

    def test_secret_in_deleted_lower_layer(self):
        key = b"-----BEGIN PRIVATE KEY-----\n" + b"A" * 48
        with self.assertRaisesRegex(AuditError, "Potential private key"):
            self.check_archive([tar_bytes([("payload", key)]), tar_bytes([(".wh.payload", b"")])])

    def test_only_exact_public_fixture_skips_key_detection(self):
        sample = b"-----BEGIN PRIVATE KEY-----\n" + b"A" * 48
        path = audit["PUBLIC_TEST_FILE"]
        with patch.dict(audit_archive.__globals__, {
            "PUBLIC_TEST_FILE_SIZE": len(sample),
            "PUBLIC_TEST_FILE_SHA256": hashlib.sha256(sample).hexdigest(),
        }):
            self.assertEqual(self.check_archive([tar_bytes([(path, sample)])]), 1)
            with self.assertRaisesRegex(AuditError, "Potential private key"):
                self.check_archive([tar_bytes([(path, sample[:-1] + b"B")])])
            with self.assertRaisesRegex(AuditError, "Potential private key"):
                self.check_archive([tar_bytes([("app/other-file", sample)])])

    def test_other_credential_checks_still_run_on_pinned_file(self):
        sample = b"-----BEGIN PRIVATE KEY-----\n" + b"A" * 48 + b"\nghp_" + b"B" * 36
        with patch.dict(audit_archive.__globals__, {
            "PUBLIC_TEST_FILE_SIZE": len(sample),
            "PUBLIC_TEST_FILE_SHA256": hashlib.sha256(sample).hexdigest(),
        }):
            with self.assertRaisesRegex(AuditError, "Potential GitHub credential"):
                self.check_archive([tar_bytes([(audit["PUBLIC_TEST_FILE"], sample)])])

    def test_credential_path(self):
        with self.assertRaisesRegex(AuditError, "backup path"):
            self.check_archive([tar_bytes([("app/.env.local", b"")])])

    def test_only_empty_bundled_npm_config_is_allowed(self):
        path = "usr/local/lib/node_modules/npm/.npmrc"
        self.assertEqual(self.check_archive([tar_bytes([(path, b"")])]), 1)
        for candidate, content in [(path, b"registry=fixture"), ("app/.npmrc", b"")]:
            with self.subTest(path=candidate), self.assertRaisesRegex(AuditError, "credential or backup path"):
                self.check_archive([tar_bytes([(candidate, content)])])

    def test_runtime_credential_configuration(self):
        with self.assertRaisesRegex(AuditError, "runtime environment key"):
            self.check_archive([tar_bytes([])], ["DATABASE_URL=fixture"])

    def test_archive_and_revision_match(self):
        with self.assertRaisesRegex(AuditError, "exact image"):
            self.check_archive([tar_bytes([])], reference="another-image")
        with self.assertRaisesRegex(AuditError, "reviewed build"):
            self.check_archive([tar_bytes([])], revision="b" * 40)

    def test_corrupt_layer_blocks(self):
        with self.assertRaises(tarfile.TarError):
            self.check_archive([b"invalid layer"])


if __name__ == "__main__":
    unittest.main()
