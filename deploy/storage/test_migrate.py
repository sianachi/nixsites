import argparse
import fcntl
import json
from pathlib import Path
import tempfile
import time
import unittest

import migrate


class FakeBucket:
    def __init__(self):
        self.objects = {"files/versions/1": b"old", "files/versions/2": b"new"}
        self.fail_on = None

    def inventory(self):
        return {key: len(value) for key, value in self.objects.items()}

    def versions(self):
        return {"Versions": [{"Key": "files/versions/1", "VersionId": "previous", "IsLatest": False}]}

    def download(self, key, path):
        if key == self.fail_on:
            raise OSError("network disconnected")
        path.write_bytes(self.objects[key])

    def upload(self, key, path):
        if key in self.objects:
            raise AssertionError("must never overwrite")
        self.objects[key] = path.read_bytes()


class OfflineCopyTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name).resolve()
        self.args = argparse.Namespace(
            bucket="test", scope="private", store_id="f" * 32, direction="to-local",
            volume=root / "volume", initialize=True, allow_empty=False,
            backup_manifest=root / "backup", report=root / "report", stopped_at=1)
        self.args.backup_manifest.write_text("backup reference")
        self.args.volume.mkdir()
        self.bucket = FakeBucket()

    def test_resume_roundtrip_and_report(self):
        original = self.bucket.objects.copy()
        self.bucket.fail_on = "files/versions/2"
        with self.assertRaises(OSError):
            migrate.migrate(self.args, self.bucket)
        self.assertFalse(self.args.report.exists())
        self.assertFalse(any((self.args.volume / ".staging").iterdir()))
        self.bucket.fail_on = None
        migrate.migrate(self.args, self.bucket)
        report = json.loads(self.args.report.read_text())
        self.assertEqual((report["copied"], report["verified"], report["bytes"]), (1, 2, 6))
        self.assertEqual(report["bucketBefore"], self.bucket.versions())
        self.assertEqual(self.bucket.objects, original)
        self.args.direction = "to-s3"
        self.args.report = self.args.report.with_name("return")
        self.bucket.objects.clear()
        migrate.migrate(self.args, self.bucket)
        self.assertEqual(original, self.bucket.objects)

    def test_conflict_is_preserved_even_when_lengths_match(self):
        migrate.migrate(self.args, self.bucket)
        self.args.report = self.args.report.with_name("retry")
        self.bucket.objects["files/versions/2"] = b"bad"
        for direction in ("to-local", "to-s3"):
            self.args.direction = direction
            with self.assertRaisesRegex(ValueError, "Content mismatch"):
                migrate.migrate(self.args, self.bucket)
            self.assertFalse(self.args.report.exists())
            self.assertEqual((self.args.volume / "objects/files/versions/2").read_bytes(), b"new")

    def test_refuses_unknown_volume_concurrent_writer_and_symlinks(self):
        migrate.volume(self.args)
        with (self.args.volume / ".nix-writer").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                migrate.migrate(self.args, self.bucket)
        (self.args.volume / "objects/files").symlink_to(self.args.volume.parent)
        with self.assertRaisesRegex(ValueError, "Symbolic link"):
            migrate.migrate(self.args, self.bucket)
        self.args.store_id = "b" * 32
        with self.assertRaisesRegex(ValueError, "identity"):
            migrate.migrate(self.args, self.bucket)

    def test_requires_drain_and_backup_before_creating_any_files(self):
        self.args.stopped_at = int(time.time())
        with self.assertRaisesRegex(ValueError, "drain"):
            migrate.migrate(self.args, self.bucket)
        self.args.stopped_at = 1
        self.args.backup_manifest.unlink()
        with self.assertRaisesRegex(ValueError, "backup"):
            migrate.migrate(self.args, self.bucket)
        self.assertFalse(any(self.args.volume.iterdir()))

    def test_rejects_traversal_scope_mismatch_and_unexpected_keys(self):
        for key in ("a/../b", "/absolute", "a/./b", "a//b", "files\\key", "sites/published"):
            with self.assertRaises(ValueError):
                migrate.validate_key(key, "private")
        migrate.migrate(self.args, self.bucket)
        self.args.report = self.args.report.with_name("retry")
        self.bucket.objects.pop("files/versions/1")
        with self.assertRaisesRegex(ValueError, "unexpected"):
            migrate.migrate(self.args, self.bucket)


if __name__ == "__main__":
    unittest.main()
