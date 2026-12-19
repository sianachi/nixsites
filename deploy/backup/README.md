# Local Nix backups to R2

Status, 5 September 2026: this helper is included in the repository. This document does
not establish that a backup schedule is installed or a remote backup/restore has succeeded.
Read repository recovery scope with
`node --experimental-strip-types scripts/nix-docs.mts read docs/operations.md` from the repository root.

A Compose install uses `deploy/compose/backup.sh`, `offsite.sh` and `nightly.sh` instead.
`backup-r2.py` is the dev-stack tool.

`scripts/backup-r2.py` backs up the local Docker deployment using restic. It includes
a Nix database dump, roles, files and configured recovery paths. The default development
gateway uses `"objects_volume": "nix-dev_versity-data"`. Adjust the volume name for a custom
Compose project. With filesystem storage, replace `objects_volume` with `objects_directory`
and point it to the entire `deploy/.dev-storage` directory, including the ID, provider,
private files and publications. The helper checks both volume identities. Specify exactly
one source. Add `zitadel_container` only if you use Zitadel.
Stop development writers during capture for a matched recovery point.

Copy `config.example.json` to a private directory outside the repository and set
absolute paths. Restrict configuration and credentials to mode 600. The R2
credentials file uses Docker env-file syntax:

```
AWS_ACCESS_KEY_ID=your-bucket-scoped-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
```

Use R2 Object Read & Write credentials scoped to `nix-backup`. The repository is
under `restic/nix-local` so unrelated objects in the bucket are untouched. Generate
a strong random restic password in a separate private file and save a copy in a
password manager before relying on these backups. Never regenerate that password
for an existing repository.

Run with Python 3 and Docker available:

```
python3 scripts/backup-r2.py --config /private/path/config.json init
python3 scripts/backup-r2.py --config /private/path/config.json backup
python3 scripts/backup-r2.py --config /private/path/config.json check
python3 scripts/backup-r2.py --config /private/path/config.json snapshots
python3 scripts/backup-r2.py --config /private/path/config.json restore --target /empty/restore-directory
```

Initialize only once. Backups fail if the repository is unavailable; they do not
initialize a replacement. Retention runs only after a successful backup and
repository check, keeping 7 daily and 4 weekly snapshots. Incomplete snapshots are
marked pending and excluded from the default restore and retention selection.
They may remain until inspected and explicitly removed. Each successful backup
writes `last-success.txt` in the state directory. Logs must be monitored for
failures. The full `check` command reads and validates all stored data.

On macOS, schedule the backup command with launchd at 02:00 local time. Docker
must be running and the user session available; a sleeping Mac runs a calendar job
after waking. A powered-off or logged-out Mac cannot provide an always-on backup
schedule. Validate an actual R2 backup before enabling the job.

Restoring extracts files without touching the running application. `backup/`
contains dumps, roles and recovery files. `objects/` contains the development storage tree
or the old Versity volume. Rebuild the matching PostgreSQL and optional Zitadel deployment in
isolation, restore each cluster's roles and database with `psql`/`pg_restore`, then
restore `objects/` in an empty `.dev-storage` directory or the matching Versity volume.
Restore the original configuration and keys before starting Nix.
Archive readability and restic file verification do not substitute for an
application-level disaster-recovery rehearsal.

These are independent database snapshots followed by a live object-volume read.
They are not an atomic cross-service snapshot: avoid attachment garbage collection
during capture. Use an application maintenance window when an exact coordinated
recovery point is required. PostgreSQL role dumps contain sensitive password
hashes; all staging is private, temporary and uploaded only through encryption.
