#!/bin/bash
# A stranger on Linux, from the README alone: run in a bare Debian 13 (linux.sh readme) as a user
# with sudo, as a desktop has. Each README line is read from /repo/README.md, never retyped, and
# pasted as it renders; where one stops, the step after it is what its own words asked for. It
# prints each step's exit code, seconds and last line, then the minutes and the programs installed.
# Reaches bun.com, claude.ai, github.com and proton.me; signs in nowhere.
set -u
readme=/repo/README.md
started=$(date +%s)
installed=()

# A line as GitHub renders it: a table cell's \| is a pipe.
line() { grep -o -- "$1" "$readme" | head -1 | sed 's/\\|/|/g'; }

step() {
  local name=$1 cmd=$2 t out code
  t=$(date +%s)
  # pipefail: a pasted `curl … | bash` whose curl fails ends nonzero, as a reader would see it.
  out=$(bash -ic "set -o pipefail; $cmd" 2>&1 </dev/null)
  code=$?
  out=$(printf '%s\n' "$out" | grep -v 'no job control\|cannot set terminal')
  printf '%-34s exit %s, %3s s: %s\n' "$name" "$code" "$(($(date +%s) - t))" "$(printf '%s' "$out" | grep -v '^\s*$' | tail -1 | cut -c1-140)"
}

apt() {
  sudo apt-get install -y -qq "$@" >/dev/null 2>&1
  installed+=("$@")
  echo "  (apt: $*)"
}

bun_line=$(line 'curl -fsSL https://bun.com/install \\| bash')
step "README: bun" "$bun_line"
apt curl
step "README: bun, again" "$bun_line"
apt unzip
step "README: bun, again" "$bun_line"
installed+=(bun)

# Claude Code is the README's first harness; its own installer is not the README's line.
step "Claude Code's installer" "curl -fsSL https://claude.ai/install.sh | bash"
installed+=(claude)
echo 'export PATH=$HOME/.local/bin:$PATH' >>~/.bashrc
echo '  (~/.bashrc: ~/.local/bin put on PATH, which Claude Code'\''s and Proton'\''s installers ask for)'
market=$(line 'claude plugin marketplace add gati3478/amanati')
plugin=$(line 'claude plugin install amanati@gati3478')
step "README: $market" "$market"
apt git
step "README: marketplace add, again" "$market"
step "README: $plugin" "$plugin"
step "the hook, before any profile" "sh ~/.claude/plugins/cache/gati3478/amanati/*/hooks/session-start.sh"

# setup.ts and doctor.ts are given against a clone: the README's clone line is opencode's.
clone=$(line 'git clone https://github.com/gati3478/amanati ~/amanati')
step "README: $clone" "$clone"
setup=$(line 'bun <your clone>/plugin/skills/amanati/scripts/setup.ts install' | sed 's|<your clone>|~/amanati|')
doctor=$(line 'bun <your clone>/plugin/skills/amanati/scripts/doctor.ts' | sed 's|<your clone>|~/amanati|')
step "README: setup.ts install" "$setup"
proton=$(bash -ic "$setup" 2>&1 | grep -o 'curl -fsSL https://proton.me/download/pass-cli/install.sh | bash')
step "setup's line: Proton's installer" "$proton"
apt jq
step "Proton's installer, again" "$proton"
installed+=(pass-cli)
step "README: setup.ts install, again" "$setup"
step "README: doctor.ts" "$doctor"

echo "minutes: $((($(date +%s) - started + 59) / 60)); installed: ${installed[*]}"
