#!/usr/bin/env bash
# Prepare a private or operator-supplied certificate for the standalone public listener.
nix_certificate() {
  local dir=$1 host=$2 tls_cert=$3 tls_key=$4 rp=$5
  NIX_TLS_MODE=acme
  if [[ -n $tls_cert || -n $tls_key || -d $dir/tls || $host = *.localhost || $host = *.local || $host = *.lan ||
        $host = *.internal || $host != *.* || $host =~ ^[0-9.]+$ ]]; then
    mkdir -p "$dir/tls"
    nix_stage_certificate "$dir/tls" "$host" "$tls_cert" "$tls_key" "$rp"
    NIX_TLS_MODE=manual
  fi
}

# Keep the working pair and PFX intact if the replacement fails validation.
nix_stage_certificate() (
  set -euo pipefail
  umask 077
  local dir=$1 host=$2 cert=$3 key=$4 rp=$5 pending sans
  pending=$(mktemp -d "$dir/.replacement.XXXXXXXX")
  trap 'rm -rf "$pending"' EXIT
  if [[ -n $cert || -n $key ]]; then
    [[ -f $cert && -f $key ]] || die 'Supply both --tls-cert and --tls-key.'
  elif [[ -f $dir/origin.crt || -f $dir/origin.key ]]; then
    cert=$dir/origin.crt
    key=$dir/origin.key
  else
    sans="DNS:$host"
    if [[ $host =~ ^[0-9.]+$ ]]; then sans="IP:$host"; fi
    [[ -z $rp ]] || sans="$sans,DNS:$rp"
    cert=$pending/generated.crt
    key=$pending/generated.key
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
      -keyout "$key" -out "$cert" -days 365 \
      -subj "/CN=$host" -addext "subjectAltName=$sans" 2>/dev/null
    warn "Private hostname. Trust $dir/origin.crt on your devices or supply a trusted certificate."
  fi
  cp "$key" "$pending/origin.key"
  openssl pkcs12 -export -in "$cert" -inkey "$pending/origin.key" \
    -out "$pending/origin.pfx" -passout env:NIX_TLS_PASSWORD
  # A combined operator PEM may include a private key. Extract only the
  # certificates from the validated bundle for client trust and routing.
  openssl pkcs12 -in "$pending/origin.pfx" -passin env:NIX_TLS_PASSWORD -nokeys |
    sed -n '/^-----BEGIN CERTIFICATE-----/,/^-----END CERTIFICATE-----/p' > "$pending/origin.crt"
  test -s "$pending/origin.crt"
  mv -f "$pending"/origin.{crt,key,pfx} "$dir/"
)
