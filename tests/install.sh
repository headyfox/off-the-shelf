#!/bin/sh
# Tries install.sh with real containers: installing, updating, and things going wrong. Removes any container named off-the-shelf.
set -eu
cd "$(dirname "$0")/.."
NAME=off-the-shelf

clean() { docker rm -f "$NAME" off-the-shelf-old blocker >/dev/null 2>&1 || true; docker volume rm off-the-shelf ots-mine >/dev/null 2>&1 || true; docker network rm ots-net ots-two >/dev/null 2>&1 || true; }
fail() { echo "FAILED: $1"; cat /tmp/out; docker ps -a; exit 1; }
ok() { echo "ok: $1"; }
install() { image=$1; shift; OTS_IMAGE=$image sh -s -- "$@" < install.sh > /tmp/out 2>&1; }      # through a pipe, as in the README
says() { grep -qF -- "$1" /tmp/out || fail "should say: $1"; }
answers() { curl -fsS "http://localhost:$1/api/health" >/dev/null || fail "should answer on port $1"; }
id() { docker container inspect -f '{{.Id}}' "$NAME"; }
setting() { docker container inspect -f "$1" "$NAME"; }

docker build -q -t ots:one . >/dev/null
printf 'FROM ots:one\nLABEL version=two\n' | docker build -q -t ots:two - >/dev/null
printf 'FROM ots:one\nCMD ["node", "-e", "console.error(1234567); process.exit(1)"]\n' | docker build -q -t ots:broken - >/dev/null
printf 'FROM ots:one\nCMD ["node", "-e", "setInterval(() => {}, 1000)"]\n' | docker build -q -t ots:silent - >/dev/null
clean

install ots:one || fail "first install"
says "is running. Open this"; says ":8095"; answers 8095
[ "$(setting '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.RestartPolicy.Name}}')" = "true [ALL] unless-stopped" ] || fail "should be locked down"
ok "a first install runs, locked down"

docker exec "$NAME" node server.js sign-out-all >/dev/null; docker exec "$NAME" sh -c 'echo mine > /data/keep'
before=$(id); install ots:one || fail "same version"; says "already up to date"; [ "$before" = "$(id)" ] || fail "should leave it alone"
ok "running it again with nothing new changes nothing"

install ots:two || fail "update"
says "Your settings and sign-ins are as you left them"; answers 8095; [ "$(docker exec "$NAME" cat /data/keep)" = mine ] || fail "should keep the data"
[ "$(setting '{{.Config.Labels.version}}')" = two ] || fail "should be the new one"; docker container inspect off-the-shelf-old >/dev/null 2>&1 && fail "should tidy up"
ok "an update keeps the data"

install ots:two --port 8100 --beta --dns 1.1.1.1 || fail "options"; answers 8100
install ots:one || fail "update after options"; answers 8100; [ "$(setting '{{.HostConfig.Dns}}')" = "[1.1.1.1]" ] || fail "should keep the DNS server"
ok "a port and DNS server can be chosen, and are kept"

for broken in broken silent; do
  before=$(id); if install ots:$broken; then fail "should report that $broken didn't start"; fi
  says "Your previous version is back and running"; [ "$before" = "$(id)" ] || fail "should be the same container"
  sleep 2; answers 8100; [ "$(docker exec "$NAME" cat /data/keep)" = mine ] || fail "should keep the data"
done
ok "an update that doesn't start is undone"

before=$(id); OTS_IMAGE=ots:silent sh install.sh > /tmp/out 2>&1 & job=$!
sleep 6; kill -TERM $job; wait $job && fail "should stop"; [ "$before" = "$(id)" ] || fail "should be the same container"; sleep 2; answers 8100
ok "an interrupted update is undone"

docker stop "$NAME" >/dev/null; docker rename "$NAME" off-the-shelf-old; install ots:two || fail "after being cut off"; answers 8100; [ "$(docker exec "$NAME" cat /data/keep)" = mine ] || fail "should keep the data"
ok "carries on after an update that was cut off"
clean

docker network create ots-net >/dev/null; docker network create ots-two >/dev/null
docker run -d --name "$NAME" --network ots-net -e ALLOW_HTTP=1 -v ots-mine:/data -p 127.0.0.1:8111:8095 ots:one >/dev/null; docker network connect ots-two "$NAME"
install ots:two || fail "someone's own container"; answers 8111
[ "$(setting '{{range .Mounts}}{{.Name}}{{end}} {{(index (index .HostConfig.PortBindings "8095/tcp") 0).HostIp}}')" = "ots-mine 127.0.0.1" ] || fail "should keep the volume and address"
[ "$(setting '{{range $k, $_ := .NetworkSettings.Networks}}{{$k}} {{end}}')" = "ots-net ots-two " ] || fail "should keep the networks"
setting '{{.Config.Env}}' | grep -q ALLOW_HTTP=1 || fail "should keep ALLOW_HTTP"
ok "a container started by hand keeps its volume, port, networks and settings"
clean

docker run -d --name blocker -p 8095:8095 ots:one >/dev/null
if install ots:one; then fail "should report the port"; fi; says "Something else is using port 8095"; says "--port 8100"; docker container inspect "$NAME" >/dev/null 2>&1 && fail "should leave nothing behind"
install ots:one --port 8100 || fail "another port"; answers 8100
ok "a port that's taken is explained"
clean

docker compose up -d --build >/dev/null 2>&1; before=$(id); if install ots:two; then fail "should leave Compose alone"; fi
says "docker compose pull"; says "$PWD"; [ "$before" = "$(id)" ] || fail "should leave it alone"; docker compose down -v >/dev/null 2>&1
ok "one set up with Compose is left alone"

# the real thing, as anyone would run it
sh < install.sh > /tmp/out 2>&1 || fail "installing the latest release"; says "is running"; answers 8095
ok "the latest release can be downloaded by anyone, and runs"
clean
