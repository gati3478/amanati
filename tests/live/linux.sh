#!/bin/sh
# Builds the Linux machine of tests/live/Dockerfile and runs a live check in it, the repository
# read-only at /repo. Needs a container runtime that answers `docker`; nothing is installed on
# this machine and no account is met.
#
#   tests/live/linux.sh           tests/live/linux.ts: first contact, the keyring, doctor, a dry
#                                 run and Chromium, on the suite's stand-ins
#   tests/live/linux.sh check     the whole check, on a copy of the working tree
#   tests/live/linux.sh shell     a shell there, for a check driven by hand
#   tests/live/linux.sh onepassword [--limit | --move]
#                                 tests/live/onepassword.ts: the real `op` in a 1Password account
#                                 that holds nothing real, signed in at op's prompts or from a JSON
#                                 line on standard input (the script's header); its report is
#                                 written to $OUT, a folder of this machine (a new one if unset)
#   tests/live/linux.sh readme    tests/live/readme-linux.sh: the README's lines pasted into a bare
#                                 Debian 13 by a user with sudo, as a stranger would; reaches the
#                                 installers' sites and GitHub, signs in nowhere
#   tests/live/linux.sh bitwarden tests/live/bitwarden.ts: the real `bw` against a throwaway
#                                 Bitwarden-compatible server (Vaultwarden) started beside it,
#                                 with a made-up account; server, certificate and network are
#                                 removed when it ends
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
docker build -q -t amanati-linux "$here" >/dev/null

# A desktop's session, which a container lacks: a session bus, a keyring unlocked with a made-up
# password (secret-tool's), a display (a Chromium with its window), and HOME a temp folder, which
# the suite's helpers ask for before they touch a file.
session='export HOME="$(mktemp -d)"; cd /repo
exec dbus-run-session -- sh -c "printf made-up | gnome-keyring-daemon --unlock --components=secrets >/dev/null && exec xvfb-run -a $*"'

# Chromium's own sandbox needs user namespaces, which the runtime's default seccomp profile
# withholds from a container; a desktop has them.
VAULTWARDEN=1.37.5 # the server the Bitwarden check was seen against

run="docker run --rm --security-opt seccomp=unconfined -v $repo:/repo:ro"

case "${1:-live}" in
  live) exec $run amanati-linux sh -c "$session" sh bun tests/live/linux.ts ;;
  readme)
    exec docker run --rm -v "$repo:/repo:ro" debian:13 bash -c 'apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends sudo ca-certificates >/dev/null 2>&1 && useradd -m -s /bin/bash -G sudo stranger && echo "stranger ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/stranger && chmod 0440 /etc/sudoers.d/stranger && exec su - stranger -c "bash /repo/tests/live/readme-linux.sh"' ;;
  shell) exec $run -it amanati-linux sh -c "$session" sh bash ;;
  onepassword)
    shift
    out="${OUT:-$(mktemp -d)}"
    echo "report: $out/onepassword.txt" >&2
    # A terminal for op's own prompts where there is one; else the account comes on standard input.
    if [ -t 0 ]; then interactive=-it; else interactive=-i; fi
    exec $run $interactive -v "$out:/out" amanati-linux sh -c "$session" sh bun tests/live/onepassword.ts --report /out/onepassword.txt "$@" ;;
  check)
    exec $run amanati-linux sh -c 'mkdir /tmp/work && tar -C /repo --exclude=./node_modules -cf - . | tar -C /tmp/work -xf - && cd /tmp/work && bun install --frozen-lockfile >/dev/null && bun run check' ;;
  bitwarden)
    # `bw` talks to no server that is not HTTPS: the throwaway one gets a certificate of its own
    # making, which bw is told to trust (NODE_EXTRA_CA_CERTS).
    server=amanati-bw-server
    gone() {
      docker rm -f "$server" >/dev/null 2>&1 || true
      docker volume rm amanati-bw-tls >/dev/null 2>&1 || true
      docker network rm amanati-bw >/dev/null 2>&1 || true
    }
    gone
    trap gone EXIT
    docker network create amanati-bw >/dev/null
    docker run --rm --user 0 -v amanati-bw-tls:/tls amanati-linux sh -c \
      "openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=$server -addext subjectAltName=DNS:$server -keyout /tls/key.pem -out /tls/cert.pem 2>/dev/null && chmod 644 /tls/key.pem /tls/cert.pem"
    docker run -d --name "$server" --network amanati-bw -v amanati-bw-tls:/tls:ro \
      -e SIGNUPS_ALLOWED=true -e I_REALLY_WANT_VOLATILE_STORAGE=true -e ROCKET_PORT=443 \
      -e 'ROCKET_TLS={certs="/tls/cert.pem",key="/tls/key.pem"}' "vaultwarden/server:$VAULTWARDEN" >/dev/null
    $run --network amanati-bw -v amanati-bw-tls:/tls:ro -e NODE_EXTRA_CA_CERTS=/tls/cert.pem -e "BITWARDEN_SERVER=https://$server" \
      amanati-linux sh -c "$session" sh bun tests/live/bitwarden.ts ;;
  *) echo "usage: linux.sh [live|check|shell|onepassword|bitwarden|readme]" >&2; exit 2 ;;
esac
