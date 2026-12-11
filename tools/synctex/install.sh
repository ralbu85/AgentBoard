#!/bin/sh
# Makes every LaTeX compile on this machine write a SyncTeX map (see latex-synctex).
#   tools/synctex/install.sh            install (needs root)
#   tools/synctex/install.sh --remove   take it out again
set -eu
here=$(cd "$(dirname "$0")" && pwd)
lib=/usr/local/lib/agentboard
bin=/usr/local/bin
engines="pdflatex xelatex lualatex latex"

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
