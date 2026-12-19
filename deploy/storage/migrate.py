#!/usr/bin/env python3
"""Offline, create-only copy between one Nix volume and one dedicated S3 bucket.

All application versions are immutable keys, including files/versions/*. The bucket's
own noncurrent versions and delete markers remain in the original backup. This tool
never changes provider settings, deletes a source, or replaces different data.
"""

import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    hash_ = hashlib.sha256()
    length = 0
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            length += len(block)
            hash_.update(block)
    return length, hash_.hexdigest()


def validate_key(key, scope):
    require(0 < len(key) <= 1024 and all(
        re.fullmatch(r"[A-Za-z0-9_.~-]{1,255}", part) and part not in (".", "..")
        for part in key.split("/")), "Unsafe object key")
    require(key.startswith("sites/") == (scope == "published"), "Object in the wrong storage scope")


class Bucket:
    def __init__(self, args):
        self.name = args.bucket
        self.endpoint = args.endpoint_url

    def call(self, operation, *arguments):
        result = subprocess.run(
            ["aws", "--endpoint-url", self.endpoint, "--output", "json", "--no-cli-pager",
             "s3api", operation, "--bucket", self.name, *arguments],
            capture_output=True, text=True, check=False)
        # Do not log request URLs or credentials on failure.
        require(result.returncode == 0, f"S3 {operation} failed. Check the bucket, permission and connection.")
        return json.loads(result.stdout or "{}")

    def inventory(self):
        items = self.call("list-objects-v2").get("Contents") or []
        current = {item["Key"]: item["Size"] for item in items}
        require(len(current) == len(items), "Duplicate bucket key")
        return current

    def versions(self):
        records = self.call("list-object-versions")
        return {name: [{field: item.get(field) for field in ("Key", "VersionId", "IsLatest", "Size")}
                       for item in records.get(name) or []]
                for name in ("Versions", "DeleteMarkers")}

    def download(self, key, path):
        self.call("get-object", "--key", key, str(path))

    def upload(self, key, path):
        self.call("put-object", "--key", key, "--body", str(path), "--if-none-match", "*")


def volume(args):
    root = args.volume
    require(root.is_absolute() and root.resolve() == root and root.is_dir(),
            "Specify a real, mounted, absolute volume root without symlinks")
    require(re.fullmatch(r"[a-f0-9]{32}", args.store_id) and int(args.store_id, 16), "Invalid storage ID")
    marker = root / ".nix-store"
    expected = f"{args.store_id}:{args.scope}"
    if args.initialize and not marker.exists():
        require(args.direction == "to-local" and not any(root.iterdir()), "Initialize only an empty destination")
        with marker.open("x") as stream:
            stream.write(expected + "\n")
    require(not marker.is_symlink() and marker.is_file() and marker.stat().st_size < 100
            and marker.read_text().strip() == expected, "Missing or mismatched volume identity")
    data = root / "objects"
    if args.direction == "to-local":
        data.mkdir(mode=0o700, exist_ok=True)
    require(data.is_dir() and not data.is_symlink(), "Invalid objects directory")
    return data


def inventory(data):
    contents = {}
    def fail(error):
        raise error

    for path, dirs, files in os.walk(data, onerror=fail):
        for name in dirs + files:
            target = Path(path) / name
            require(not target.is_symlink(), "Symbolic link in volume")
        for name in files:
            target = Path(path) / name
            require(target.is_file(), "Unexpected volume entry")
            contents[target.relative_to(data).as_posix()] = target.stat().st_size
    return contents


@contextmanager
def staging_file(root):
    if root is None:
        with tempfile.TemporaryDirectory() as work:
            yield Path(work) / "object"
        return
    staging = root / ".staging"
    require(not staging.is_symlink(), "Invalid staging directory")
    staging.mkdir(mode=0o700, exist_ok=True)
    # An interrupted copy leaves only a normal, scavengable staging object.
    path = staging / (uuid.uuid4().hex + ".part")
    try:
        yield path
    finally:
        path.unlink(missing_ok=True)


def place(source, target):
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Publish only a complete file, on the volume itself. Hard linking is create-only.
    with source.open("rb") as stream:
        os.fsync(stream.fileno())
    os.link(source, target)


def migrate(args, bucket):
    require(time.time() - args.stopped_at >= 45 * 60 and args.stopped_at > 0,
            "Block writes and drain for 45 minutes (15 minutes for grants and 30 for active uploads)")
    require(args.backup_manifest.is_file() and args.backup_manifest.stat().st_size > 0,
            "Provide the matching verified backup manifest")
    backup = digest(args.backup_manifest)[1]
    require(not args.report.exists() and not args.report.is_symlink(), "Use a new report path")
    require(args.volume.resolve() not in args.report.resolve().parents, "Write the report outside the volume")
    data = volume(args)
    lock = args.volume / ".nix-writer"
    require(not lock.is_symlink(), "Invalid writer lock")
    with lock.open("a") as lease:
        fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        incoming = args.direction == "to-local"
        local, remote = inventory(data), bucket.inventory()
        source, destination = (remote, local) if incoming else (local, remote)
        for key in set(local) | set(remote):
            validate_key(key, args.scope)
        require(destination.keys() <= source.keys(), "Destination contains unexpected objects")
        require(source or args.allow_empty, "Empty source. Check the scope, provider and bucket.")
        versions = bucket.versions()
        report = {"direction": args.direction, "scope": args.scope, "storeId": args.store_id,
                  "bucket": args.bucket, "backupManifestSha256": backup,
                  "bucketBefore": versions, "objects": []}
        copied = 0
        # Re-read both sides on every retry, even for keys copied on a previous run.
        for key, length in sorted(source.items()):
            target = data / key
            with staging_file(args.volume if incoming else None) as downloaded:
                if not incoming and key not in remote:
                    bucket.upload(key, target)
                bucket.download(key, downloaded)
                check = digest(downloaded)
                require(check[0] == length, f"Length mismatch for {key}")
                if incoming and key not in local:
                    place(downloaded, target)
                require(digest(target) == check, f"Content mismatch for {key}")
                copied += int(key not in destination)
                report["objects"].append({"key": key, "length": length, "sha256": check[1]})
        require(inventory(data) == bucket.inventory() == source, "Inventories changed during copy")
        report["bucketAfter"] = bucket.versions()
        require(not incoming or versions == report["bucketAfter"], "Bucket versions changed during copy")
        report["verified"] = len(source)
        report["copied"] = copied
        report["bytes"] = sum(source.values())
        with tempfile.TemporaryDirectory(dir=args.report.parent) as work:
            result = Path(work) / "report"
            with result.open("x") as stream:
                json.dump(report, stream, sort_keys=True, indent=2)
                stream.write("\n")
            place(result, args.report)
        print(f"Verified {len(source)} objects ({sum(source.values())} bytes), copied {copied}. Provider unchanged.")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("direction", choices=("to-local", "to-s3"))
    parser.add_argument("--scope", choices=("private", "published"), required=True)
    parser.add_argument("--volume", type=Path, required=True)
    parser.add_argument("--store-id", required=True)
    parser.add_argument("--bucket", required=True)
    parser.add_argument("--endpoint-url", required=True)
    parser.add_argument("--stopped-at", type=int, required=True, help="Unix timestamp when all writers stopped")
    parser.add_argument("--backup-manifest", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--initialize", action="store_true", help="Mark an empty new local volume")
    parser.add_argument("--allow-empty", action="store_true", help="Permit a known-empty source")
    args = parser.parse_args()
    try:
        migrate(args, Bucket(args))
    except (OSError, ValueError) as error:
        sys.exit(f"Migration stopped. Keep the original provider. {error}")


if __name__ == "__main__":
    main()
