# The Linux machine the live checks run on (tests/live/linux.sh builds and starts it): bun, and each
# program the scripts run, installed as scripts/setup/machine.ts tells a Linux user to install it, so a
# package it names wrongly fails this build. Debian, since the bun image is. No account of anyone's.
#   himalaya            its maker's release binary (distributions carry an older one or none)
#   chromium, poppler-utils, libsecret-tools   machine.ts's apt names
#   op                  1Password's own binary, from its image
#   bw                  Bitwarden's own release binary (its open-source build)
# Beside them, what a desktop has and a container lacks: a session bus and a keyring for
# secret-tool (dbus, gnome-keyring), and a display for a Chromium started with its window (xvfb).
FROM oven/bun:1
ARG HIMALAYA=v3.0.0
ARG BITWARDEN=2026.11.2
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git procps openssl unzip \
      chromium poppler-utils libsecret-tools \
      dbus gnome-keyring xvfb xauth \
    && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL "https://github.com/pimalaya/himalaya/releases/download/${HIMALAYA}/himalaya.$(uname -m)-linux.tgz" \
    | tar -xz -C /usr/local/bin himalaya
COPY --from=1password/op:2 /usr/local/bin/op /usr/local/bin/op
RUN arch="$(uname -m | sed -e s/aarch64/-arm64/ -e s/x86_64//)" \
    && curl -fsSL -o /tmp/bw.zip "https://github.com/bitwarden/clients/releases/download/cli-v${BITWARDEN}/bw-oss-linux${arch}-${BITWARDEN}.zip" \
    && unzip -q /tmp/bw.zip -d /usr/local/bin && chmod 755 /usr/local/bin/bw && rm /tmp/bw.zip
# The check fails as root (root writes through a read-only file): everything runs as this user.
USER bun
WORKDIR /repo/skills/amanati
