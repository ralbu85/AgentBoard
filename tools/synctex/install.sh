#!/bin/sh
# Makes every LaTeX compile on this machine write a SyncTeX map (see latex-synctex).
#   tools/synctex/install.sh            install (needs root)
#   tools/synctex/install.sh --remove   take it out again
#   tools/synctex/install.sh --check    whether new sessions compile through it:
#                                       exit 0 yes, 1 no (no maps), 2 an older copy
set -eu
here=$(cd "$(dirname "$0")" && pwd)
lib=/usr/local/lib/agentboard
bin=/usr/local/bin
engines="pdflatex xelatex lualatex latex"

if [ "${1:-}" = "--check" ]; then
  # A session runs what its PATH finds first, and it starts with the tmux server's PATH.
  path=$(tmux show-environment -g PATH 2>/dev/null | sed -n 's/^PATH=//p') || true
  [ -n "$path" ] || path=$PATH
  status=0
  for e in $engines; do
    found=$(PATH=$path; command -v "$e" 2>/dev/null) || found=
    if [ -z "$found" ] || [ ! -f "$lib/latex-synctex" ] || [ ! "$found" -ef "$lib/latex-synctex" ]; then
      echo "not wrapped: $e (sessions run ${found:-nothing})"
      status=1
    fi
  done
  if [ $status = 0 ] && ! cmp -s "$here/latex-synctex" "$lib/latex-synctex"; then
    echo "outdated: $lib/latex-synctex is not the repo's; run $here/install.sh"
    status=2
  fi
  [ $status != 0 ] || echo "ok: $engines run through $lib/latex-synctex"
  exit $status
fi

if [ "${1:-}" = "--remove" ]; then
  for e in $engines; do
    if [ -L "$bin/$e" ] && [ "$(readlink "$bin/$e")" = "$lib/latex-synctex" ]; then rm "$bin/$e"; fi
  done
  rm -f "$lib/latex-synctex"
  echo "removed"
  exit 0
fi

mkdir -p "$lib"
install -m 0755 "$here/latex-synctex" "$lib/latex-synctex"
for e in $engines; do
  if [ -e "$bin/$e" ] && ! { [ -L "$bin/$e" ] && [ "$(readlink "$bin/$e")" = "$lib/latex-synctex" ]; }; then
    echo "skipped $bin/$e: something else is there" >&2
    continue
  fi
  ln -sfn "$lib/latex-synctex" "$bin/$e"
done
echo "installed: $(for e in $engines; do printf '%s ' "$bin/$e"; done)"
