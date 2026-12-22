#!/bin/sh
# Installs Off the Shelf with Docker, or updates it. Run the same command for both:
#
#   curl -fsSL https://raw.githubusercontent.com/headyfox/off-the-shelf/main/install.sh | sh
#
# Options go at the end, after "sh -s --":
#   --port 8100      the port to open it on (8095 unless you say otherwise)
#   --dns 1.1.1.1    a DNS server for the container, if an ad blocker stops its notifications
#   --beta           the latest test version instead. Run it again without --beta to go back
#   --alpha          an even earlier one, with half-finished ideas in it
# An update keeps your settings, sign-ins, port, DNS server and Docker networks.
set -eu

NAME=off-the-shelf
OLD=off-the-shelf-old
IMAGE=${OTS_IMAGE:-ghcr.io/headyfox/off-the-shelf:latest}      # OTS_IMAGE is for the tests: an image that's already on this computer
BETA=ghcr.io/headyfox/off-the-shelf:beta
ALPHA=ghcr.io/headyfox/off-the-shelf:alpha

say() { printf '%s\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
exists() { docker container inspect "$1" >/dev/null 2>&1; }
about() { docker container inspect -f "$2" "$1"; }

# Waits for the app to answer. Stops early if the container has given up.
works() {
  tries=0
  while [ "$tries" -lt 30 ]; do
    docker exec "$NAME" wget -qO /dev/null http://127.0.0.1:8095/api/health 2>/dev/null && return 0
    [ "$(about "$NAME" '{{.RestartCount}}' 2>/dev/null || echo 9)" -lt 3 ] || return 1
    tries=$((tries + 1))
    sleep 1
  done
  return 1
}

# After something fails or is interrupted: puts the previous container back, or clears away a first install that didn't work.
restore() {
  trap - INT TERM HUP
  if exists "$OLD"; then
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    docker rename "$OLD" "$NAME"
  elif [ -z "$updating" ]; then
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    return 0
  fi                                          # otherwise the update hadn't got as far as replacing anything
  docker start "$NAME" >/dev/null && say "Your previous version is back and running."
}

address() {
  ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1) || true
  [ -n "$ip" ] || ip=$(ipconfig getifaddr en0 2>/dev/null) || true
  say "${ip:-THIS-COMPUTERS-ADDRESS}"
}

main() {
  port='' dns='' changed=''
  while [ $# -gt 0 ]; do
    case $1 in
      --port) port=${2:-}; changed=yes
        case $port in ''|*[!0-9]*|??????*) stop "--port needs a number, such as --port 8100." ;; esac ;;
      --dns) dns=${2:-}; changed=yes
        case $dns in ''|*[!0-9a-fA-F.:]*) stop "--dns needs an address, such as --dns 1.1.1.1." ;; esac ;;
      --beta) [ -n "${OTS_IMAGE:-}" ] || IMAGE=$BETA; changed=yes; shift; continue ;;
      --alpha) [ -n "${OTS_IMAGE:-}" ] || IMAGE=$ALPHA; changed=yes; shift; continue ;;
      *) stop "This script doesn't know the option $1. It has --port, --dns, --beta and --alpha." ;;
    esac
    shift 2
  done

  command -v docker >/dev/null 2>&1 || stop "Docker isn't installed on this computer. Install it from https://docs.docker.com/engine/install/ and run this again."
  if ! problem=$(docker info 2>&1 >/dev/null); then
    case $problem in
      *"ermission denied"*) stop "Your account isn't allowed to use Docker. Run this again with sudo: change \"| sh\" to \"| sudo sh\"." ;;
      *) stop "Docker isn't running. Start it, then run this again." ;;
    esac
  fi

  # left over if an earlier update was cut off
  if exists "$OLD"; then
    if exists "$NAME"; then docker rm -f "$OLD" >/dev/null; else docker rename "$OLD" "$NAME"; fi
  fi

  updating='' data=off-the-shelf publish='' networks='' mode='' http=''
  if exists "$NAME"; then
    updating=yes
    project=$(about "$NAME" '{{index .Config.Labels "com.docker.compose.project"}}')
    if [ -n "$project" ]; then
      folder=$(about "$NAME" '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')
      stop "Off the Shelf is already here, set up with Docker Compose. Nothing was changed. To update it, run:

  cd \"$folder\" && docker compose pull && docker compose up -d"
    fi
    data=$(about "$NAME" '{{range .Mounts}}{{if eq .Destination "/data"}}{{if .Name}}{{.Name}}{{else}}{{.Source}}{{end}}{{end}}{{end}}')
    [ -n "$data" ] || stop "The $NAME container has nowhere to keep its settings, so updating would lose them. Nothing was changed."
    publish=$(about "$NAME" '{{range index .HostConfig.PortBindings "8095/tcp"}}{{if .HostIp}}{{.HostIp}}:{{end}}{{.HostPort}} {{end}}')
    publish=${publish%% *}
    [ -n "$dns" ] || dns=$(about "$NAME" '{{range .HostConfig.Dns}}{{.}} {{end}}')
    mode=$(about "$NAME" '{{.HostConfig.NetworkMode}}')
    networks=$(about "$NAME" '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}')
    http=$(about "$NAME" '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^ALLOW_HTTP=//p')
  fi
  if [ -n "$port" ]; then publish=$port; fi
  if [ -z "$publish" ] && [ -z "$updating" ]; then publish=8095; fi

  if [ -z "${OTS_IMAGE:-}" ]; then
    say "Downloading Off the Shelf…"
    docker pull -q "$IMAGE" >/dev/null || stop "The download didn't finish. Check this computer's internet connection and run this again. Nothing was changed."
  fi
  if [ -n "$updating" ] && [ -z "$changed" ] && [ "$(about "$NAME" '{{.Image}} {{.State.Running}}')" = "$(docker image inspect -f '{{.Id}}' "$IMAGE") true" ]; then
    say "Off the Shelf is already up to date, and running."
    return 0
  fi

  set -- --name "$NAME" --restart unless-stopped -v "$data:/data" --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 100
  for server in $dns; do set -- "$@" --dns "$server"; done
  if [ -n "$http" ]; then set -- "$@" -e "ALLOW_HTTP=$http"; fi
  case $mode in ''|default|bridge) ;; *) set -- "$@" --network "$mode" ;; esac
  if [ -n "$publish" ] && [ "$mode" != host ]; then set -- "$@" -p "$publish:8095"; fi

  if [ -n "$updating" ]; then
    say "Updating…"
    trap 'restore; exit 1' INT TERM HUP
    { docker stop "$NAME" && docker rename "$NAME" "$OLD"; } >/dev/null || { restore; stop "Docker couldn't stop the version that's running, so it wasn't updated."; }
  else
    say "Starting…"
  fi
  if ! problem=$(docker run -d "$@" "$IMAGE" 2>&1 >/dev/null); then
    restore
    case $problem in
      *"already allocated"*|*"address already in use"*|*"ports are not available"*)
        stop "Something else is using port ${publish##*:}. Pick another one by adding it to the end of the command:

  curl -fsSL https://raw.githubusercontent.com/headyfox/off-the-shelf/main/install.sh | sh -s -- --port 8100" ;;
      *) stop "Docker couldn't start it: $problem" ;;
    esac
  fi
  for network in $networks; do
    case $network in "$mode"|bridge|host|none) ;; *) docker network connect "$network" "$NAME" || say "Couldn't join the Docker network $network." ;; esac
  done
  if ! works; then
    say "It didn't start properly. This is the end of its log:" >&2
    docker logs --tail 20 "$NAME" >&2 || true
    restore
    stop "If you can't tell what's wrong, open an issue with the lines above: https://github.com/headyfox/off-the-shelf/issues"
  fi
  trap - INT TERM HUP
  if [ -n "$updating" ]; then docker rm "$OLD" >/dev/null; fi

  version=$(docker exec "$NAME" node -p 'require("./package.json").version')
  say ""
  if [ -n "$updating" ]; then
    say "Off the Shelf is now version $version. Your settings and sign-ins are as you left them."
  else
    say "Off the Shelf $version is running. Open this from your home network to set it up:"
    say ""
    say "  http://$(address):${publish##*:}"
    say ""
    say "To update it later, run the same command again."
  fi
}

# Everything is inside main, so a download that's cut short does nothing.
main "$@"
