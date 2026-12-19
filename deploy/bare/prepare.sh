#!/usr/bin/env bash
# Loaded by the matching bare installer before stopping any running service.
# shellcheck source=deploy/compose/certificate.sh
source "$release/deploy/compose/certificate.sh"

storage=/etc/nix/storage.env
requested=${NIX_STORAGE_PROVIDER:-}
if [[ ! -f $storage ]]; then
  if [[ -n ${object_access_key:-} && -n ${object_secret_key:-} ]]; then
    [[ -d /var/lib/nix/objects/nix-worker-jobs && -f /etc/nix/objects.env ]] ||
      die 'restore the original Versity bucket and settings before upgrading'
    cat > "$storage.next" <<EOF
NIX_STORAGE_PROVIDER=s3
NIX_BUNDLED_VERSITY=true
NIX_OBJECT_STORE_ENDPOINT=http://127.0.0.1:7070
NIX_OBJECT_STORE_PUBLIC_ORIGIN=$origin
NIX_OBJECT_STORE_REGION=us-east-1
NIX_OBJECT_STORE_BUCKET=nix-worker-jobs
NIX_OBJECT_STORE_ACCESS_KEY=$object_access_key
NIX_OBJECT_STORE_SECRET_KEY=$object_secret_key
EOF
  elif [[ -e /opt/nix/current || -z ${initial_storage:-} ]]; then
    die 'cannot identify the existing provider, restore /etc/nix/storage.env'
  elif [[ $initial_storage = s3 ]]; then
    # Resume an interrupted first install using the original provider choice.
    if [[ $new_install = false ]]; then
      NIX_STORAGE_PROVIDER=s3
      NIX_BUNDLED_VERSITY=${initial_bundled:-false}
      nix_new_storage "$origin"
    fi
    if [[ $NIX_BUNDLED_VERSITY = true ]]; then
      NIX_OBJECT_STORE_ENDPOINT=http://127.0.0.1:7070
      NIX_OBJECT_STORE_PUBLIC_ORIGIN=$origin
    else
      [[ $NIX_OBJECT_STORE_PUBLIC_ORIGIN != "$origin" ]] || die 'use a separate S3 origin'
    fi
    cat > "$storage.next" <<EOF
NIX_STORAGE_PROVIDER=s3
NIX_BUNDLED_VERSITY=$NIX_BUNDLED_VERSITY
NIX_STORAGE_PENDING=$NIX_BUNDLED_VERSITY
NIX_OBJECT_STORE_ENDPOINT=$NIX_OBJECT_STORE_ENDPOINT
NIX_OBJECT_STORE_PUBLIC_ORIGIN=$NIX_OBJECT_STORE_PUBLIC_ORIGIN
NIX_OBJECT_STORE_REGION=${NIX_OBJECT_STORE_REGION:-us-east-1}
NIX_OBJECT_STORE_BUCKET=$NIX_OBJECT_STORE_BUCKET
NIX_OBJECT_STORE_ACCESS_KEY=$NIX_OBJECT_STORE_ACCESS_KEY
NIX_OBJECT_STORE_SECRET_KEY=$NIX_OBJECT_STORE_SECRET_KEY
EOF
  else
    printf 'NIX_STORAGE_PROVIDER=local\nNIX_STORAGE_ID=%s\nNIX_STORAGE_PENDING=true\n' "$(secret 16)" > "$storage.next"
  fi
  printf 'NIX_PUBLIC_ORIGIN=%s\n' "$origin" >> "$storage.next"
  mv "$storage.next" "$storage"
fi
nix_deployment_state "$storage" bare
[[ -z $requested || $requested = "$NIX_STORAGE_PROVIDER" ]] || die 'migrate and verify storage offline before changing providers'
[[ $(nix_read_setting "$storage" NIX_PUBLIC_ORIGIN) = "$origin" ]] || die 'restore storage.env for this origin'
loopback=false
if [[ $host = *.localhost ]]; then loopback=true; fi
if [[ $NIX_STORAGE_PROVIDER = local ]]; then
  initialize=$(nix_read_setting "$storage" NIX_STORAGE_PENDING)
  if [[ $initialize = true && ! -e /opt/nix/current ]]; then
    install -d -o nix -g nix -m 700 /var/lib/nix/storage /var/lib/nix/publication
  else
    initialize=false
  fi
  runuser -u nix -- env NIX_VOLUMES_ONLY=true NIX_STORAGE_OWNER=nix:nix NIX_STORAGE_PROVIDER=local \
    NIX_INITIALIZE_STORAGE="$initialize" NIX_STORAGE_ID="$NIX_STORAGE_ID" sh "$release/deploy/compose/init.sh"
  sed -i 's/^NIX_STORAGE_PENDING=true$/NIX_STORAGE_PENDING=false/' "$storage"
elif [[ $NIX_BUNDLED_VERSITY = true ]]; then
  bucket=$(nix_read_setting "$storage" NIX_OBJECT_STORE_BUCKET)
  if [[ $(nix_read_setting "$storage" NIX_STORAGE_PENDING) = true && ! -e /opt/nix/current ]]; then
    install -d -o nix -g nix -m 700 /var/lib/nix/objects "/var/lib/nix/objects/$bucket"
    cat > /etc/nix/objects.env.next <<EOF
ROOT_ACCESS_KEY=$(nix_read_setting "$storage" NIX_OBJECT_STORE_ACCESS_KEY)
ROOT_SECRET_KEY=$(nix_read_setting "$storage" NIX_OBJECT_STORE_SECRET_KEY)
EOF
    mv /etc/nix/objects.env.next /etc/nix/objects.env
    sed -i 's/^NIX_STORAGE_PENDING=true$/NIX_STORAGE_PENDING=false/' "$storage"
  fi
  [[ -d /var/lib/nix/objects/$bucket && -f /etc/nix/objects.env ]] ||
    die 'restore the original Versity service and bucket first'
  if [[ ! -x /opt/nix/bin/versitygw ]]; then
    say 'fetching the object store'
    gw_file=versitygw_v${versitygw_version}_Linux_$gw_arch.tar.gz
    gw_url=https://github.com/versity/versitygw/releases/download/v$versitygw_version
    curl -fsSL -o "$work/$gw_file" "$gw_url/$gw_file"
    (cd "$work" && curl -fsSL "$gw_url/checksums.txt" | grep " $gw_file\$" | sha256sum -c --quiet -) || die "checksum mismatch for $gw_file"
    tar -xzf "$work/$gw_file" -C /opt/nix/bin --strip-components=1 --wildcards '*/versitygw'
    chmod 755 /opt/nix/bin/versitygw
  fi
fi

certificate= tls_check= NIX_TLS_MODE=off
if [[ ! -s /etc/nix/tls-password ]]; then secret 32 > /etc/nix/tls-password; fi
NIX_TLS_PASSWORD=$(cat /etc/nix/tls-password)
export NIX_TLS_PASSWORD
if [[ $scheme = https ]]; then
  nix_certificate /etc/nix "$host" "$tls_cert" "$tls_key" ''
  if [[ $NIX_TLS_MODE = manual ]]; then
    for ext in key crt pfx; do
      install -o root -g nix -m 640 "/etc/nix/tls/origin.$ext" "/etc/nix/origin.$ext"
    done
    certificate=/etc/nix/origin.pfx
    tls_check=/etc/nix/origin.crt
  fi
fi
