#!/bin/sh
# Nightly logical backup (custom format, compressed) with simple retention.
# For point-in-time recovery use WAL archiving (pgBackRest / WAL-G) — see docs/DEPLOYMENT.md.
set -eu
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FILE="/backups/wholehealth-${STAMP}.dump"
echo "[backup] writing ${FILE}"
pg_dump --format=custom --compress=6 --no-owner --file="${FILE}.partial"
mv "${FILE}.partial" "${FILE}"
find /backups -name 'wholehealth-*.dump' -mtime +"${BACKUP_RETENTION_DAYS:-14}" -delete
echo "[backup] done"
