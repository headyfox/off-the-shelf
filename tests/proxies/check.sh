#!/bin/sh
# Checks that signing in works through nginx and Caddy over https, is refused over http, and that setup can't be done from outside.
set -eu
cd "$(dirname "$0")/../.."
mkdir -p tests/proxies/certs
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=movies.example.com -keyout tests/proxies/certs/key.pem -out tests/proxies/certs/cert.pem 2>/dev/null
docker compose -f docker-compose.yml -f tests/proxies/docker-compose.yml up -d

ask() { # scheme port path [body]: prints the status and the answer
  curl -sk --max-time 10 --resolve "movies.example.com:$2:127.0.0.1" -w '%{http_code}' ${4:+-H 'Content-Type: application/json' -d "$4"} "$1://movies.example.com:$2/api/$3"
}
expect() { # what it's for, the wanted text, the answer
  case "$3" in *"$2"*) echo "ok: $1" ;; *) echo "FAILED: $1. Wanted $2, got: $3"; docker compose -f docker-compose.yml -f tests/proxies/docker-compose.yml logs --tail 30; exit 1 ;; esac
}
for proxy in "nginx 9080 9443" "caddy 9180 9543"; do
  set -- $proxy
  for i in $(seq 30); do ask https "$3" health | grep -q 200 && break; sleep 1; done
  expect "$1: https is recognised" '"needsHttps":false' "$(ask https "$3" status)"
  expect "$1: http is recognised as unsafe" '"needsHttps":true' "$(ask http "$2" status)"
  expect "$1: passwords are refused over http" 403 "$(ask http "$2" login '{"user":"a","password":"b"}')"
  expect "$1: passwords are accepted over https" 409 "$(ask https "$3" login '{"user":"a","password":"b"}')"   # 409 because this one hasn't been set up
  expect "$1: setup is refused from outside" 403 "$(ask https "$3" setup/server '{"type":"jellyfin","server":"x"}')"
done
