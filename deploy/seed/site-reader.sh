#!/bin/sh
# Both installers run this inside the pinned bucket setup image. The gateway
# CLI requires a password argument. Sign the admin request using environment
# variables instead and send the escaped XML on stdin. Never print the response.
set -eu
: "${AWS_ACCESS_KEY_ID:?}" "${AWS_SECRET_ACCESS_KEY:?}" "${READ_ACCESS_KEY:?}" "${READ_SECRET_KEY:?}"
[ "$READ_ACCESS_KEY" != "$AWS_ACCESS_KEY_ID" ] && [ "$READ_SECRET_KEY" != "$AWS_SECRET_ACCESS_KEY" ] || exit 1

admin() {
  curl --silent --show-error --request PATCH --noproxy '*' --connect-timeout 5 --max-time 30 \
    --aws-sigv4 aws:amz:us-east-1:s3 --variable %AWS_ACCESS_KEY_ID --variable %AWS_SECRET_ACCESS_KEY \
    --expand-user '{{AWS_ACCESS_KEY_ID}}:{{AWS_SECRET_ACCESS_KEY}}' \
    --variable %READ_ACCESS_KEY --expand-url "http://nix-versitygw:7070/$1" \
    --header 'Content-Type: application/xml' --data-binary @- --output /dev/null --write-out '%{http_code}'
}

status=$(jq -nr '"<MutableProps><Role>user</Role><Secret>\(env.READ_SECRET_KEY|@html)</Secret></MutableProps>"' |
  admin 'update-user?access={{READ_ACCESS_KEY:url}}')
case "$status" in
  200) ;;
  404)
    status=$(jq -nr '"<Account><Access>\(env.READ_ACCESS_KEY|@html)</Access><Secret>\(env.READ_SECRET_KEY|@html)</Secret><Role>user</Role></Account>"' |
      admin create-user)
    [ "$status" = 201 ] || exit 1 ;;
  *) exit 1 ;;
esac
