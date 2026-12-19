#!/bin/sh
# A one-shot job. Only an explicit first install may create a volume identity.
set -eu
umask 077
owner=${NIX_STORAGE_OWNER:-1654:1654}
volume() {
  path=$1 kind=$2
  [ -d "$path" ] && [ ! -L "$path" ] || { echo "Invalid $kind root" >&2; exit 1; }
  marker=$path/.nix-store
  if [ ! -e "$marker" ] && [ "${NIX_INITIALIZE_STORAGE:-}" = true ]; then
    [ -z "$(find "$path" -mindepth 1 ! -name lost+found ! -path "$path/objects" | head -n 1)" ] || {
      echo "Refusing to adopt a nonempty $kind volume" >&2
      exit 1
    }
    (set -C; printf '%s:%s\n' "$NIX_STORAGE_ID" "$kind" > "$marker")
  fi
  [ -f "$marker" ] && [ ! -L "$marker" ] && [ "$(cat "$marker")" = "$NIX_STORAGE_ID:$kind" ] || {
    echo "Missing or mismatched $kind volume. Restore the original store before upgrading." >&2
    exit 1
  }
  chown "$owner" "$path" "$marker"
  chmod 700 "$path"
}
case "$NIX_STORAGE_PROVIDER" in
  local)
    echo "$NIX_STORAGE_ID" | grep -Eq '^[a-f0-9]{32}$' || { echo 'Invalid NIX_STORAGE_ID' >&2; exit 1; }
    volume /var/lib/nix/storage private
    volume /var/lib/nix/publication published ;;
  s3) ;;
  *) echo 'Unknown storage provider' >&2; exit 1 ;;
esac
if [ -L /var/lib/nix/publication/objects ]; then echo 'Invalid publication root' >&2; exit 1; fi
mkdir -p /var/lib/nix/publication/objects
chown "$owner" /var/lib/nix/publication/objects
if [ "${NIX_VOLUMES_ONLY:-}" = true ]; then exit 0; fi
chown 1654:1654 /var/lib/nix/data-protection /var/lib/nix/tls /var/lib/nix/spool
chmod 700 /var/lib/nix/spool
chown 65532:65532 /var/lib/nix-companion
# Owner-only host key files remain private even when the host UID differs from APP_UID.
copy_secret() {
  [ -f "$1" ] && [ ! -L "$2.next" ] && [ ! -L "$2" ] || exit 1
  cp "$1" "$2.next"
  chmod 600 "$2.next"
  chown 1654:1654 "$2.next"
  mv -f "$2.next" "$2"
}
copy_secret /bootstrap/core-access-token.pem /var/lib/nix/data-protection/core-access-token.pem
# The legacy Node host gets only the extracted public chain, read-only.
trust=/var/lib/nix/tls/public
[ ! -L "$trust" ] || exit 1
mkdir -p "$trust"
chmod 755 "$trust"
if [ -f /bootstrap/tls/origin.pfx ]; then
  for file in origin.pfx origin.crt origin.key; do copy_secret "/bootstrap/tls/$file" "/var/lib/nix/tls/$file"; done
  if grep -q 'PRIVATE KEY' /bootstrap/tls/origin.crt; then exit 1; fi
  copy_secret /bootstrap/tls/origin.crt "$trust/origin.crt"
  chmod 644 "$trust/origin.crt"
fi
