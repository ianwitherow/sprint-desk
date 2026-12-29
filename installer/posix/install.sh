#!/bin/sh
# Installs or updates Sprint Desk on macOS or Linux:
#
#   curl -fsSL https://github.com/__REPO__/releases/latest/download/install.sh | sh
#
# Downloads the latest release and the Node.js it runs on (each checked against its SHA-256) into
#   macOS:  ~/Library/Application Support/Sprint Desk
#   Linux:  ~/.local/share/sprint-desk   ($XDG_DATA_HOME/sprint-desk)
# then asks how to run it (installer/posix/setup.mjs). Options go after "sh -s --", e.g. sh -s -- --yes --mode=login.
# SPRINT_DESK_FROM=<folder> installs from a folder holding sprint-desk.tar.gz and SHA256SUMS instead of GitHub, and
# SPRINT_DESK_ROOT=<folder> installs somewhere else (both for testing).
set -eu

REPO="__REPO__"
die() { printf 'Sprint Desk: %s\n' "$*" >&2; exit 1; }

case "$(uname -s)" in
  Darwin) plat=darwin; root="${SPRINT_DESK_ROOT:-$HOME/Library/Application Support/Sprint Desk}" ;;
  Linux) plat=linux; root="${SPRINT_DESK_ROOT:-${XDG_DATA_HOME:-$HOME/.local/share}/sprint-desk}" ;;
  *) die "this installer is for macOS and Linux. On Windows, download Sprint-Desk-Setup.exe from https://github.com/$REPO/releases/latest" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) cpu=x64 ;;
  arm64 | aarch64) cpu=arm64 ;;
  *) die "there's no Node.js build for this processor ($(uname -m))." ;;
esac

fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else die "needs curl or wget."
  fi
}
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if [ -n "${SPRINT_DESK_FROM:-}" ]; then
  cp "$SPRINT_DESK_FROM/sprint-desk.tar.gz" "$SPRINT_DESK_FROM/SHA256SUMS" "$tmp/"
else
  echo "Downloading Sprint Desk"
  base="https://github.com/$REPO/releases/latest/download"
  fetch "$base/sprint-desk.tar.gz" "$tmp/sprint-desk.tar.gz" || die "couldn't download the release from GitHub."
  fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || die "couldn't download the release's SHA256SUMS from GitHub."
fi
want=$(sed -n 's/^\([0-9a-f]\{64\}\)  *sprint-desk\.tar\.gz$/\1/p' "$tmp/SHA256SUMS")
[ -n "$want" ] && [ "$(sha256 "$tmp/sprint-desk.tar.gz")" = "$want" ] || die "the download doesn't match its SHA-256, so it wasn't used. Try again."
mkdir "$tmp/stage"
tar -xzf "$tmp/sprint-desk.tar.gz" -C "$tmp/stage"
[ -f "$tmp/stage/app/server.js" ] || die "the release is missing its app."

# The Node.js this release runs on, kept in its own folder so whatever Node the computer has stays as it is.
node_version=$(sed -n 's/.*"node": *"\([0-9.]*\)".*/\1/p' "$tmp/stage/app/release.json")
[ -n "$node_version" ] || die "the release doesn't say which Node.js it needs."
name="node-v$node_version-$plat-$cpu"
mkdir -p "$root/runtime"
if [ ! -x "$root/runtime/$name/bin/node" ]; then
  echo "Getting Node.js $node_version"
  fetch "https://nodejs.org/dist/v$node_version/SHASUMS256.txt" "$tmp/SHASUMS256.txt" || die "couldn't reach nodejs.org."
  want=$(sed -n "s/^\([0-9a-f]\{64\}\)  *$name\.tar\.gz\$/\1/p" "$tmp/SHASUMS256.txt")
  [ -n "$want" ] || die "nodejs.org has no $name build."
  fetch "https://nodejs.org/dist/v$node_version/$name.tar.gz" "$tmp/node.tar.gz" || die "couldn't download Node.js."
  [ "$(sha256 "$tmp/node.tar.gz")" = "$want" ] || die "the Node.js download doesn't match its SHA-256. Try again."
  rm -rf "$root/runtime/$name"
  tar -xzf "$tmp/node.tar.gz" -C "$root/runtime"
fi
"$root/runtime/$name/bin/node" --version >/dev/null 2>&1 || die "Node.js $node_version doesn't run on this system (Linux needs glibc 2.28 or newer)."
ln -sfn "runtime/$name" "$root/node"

# Staged beside any copy that's running; setup.mjs swaps it in.
rm -rf "$root/app.next"
mv "$tmp/stage/app" "$root/app.next"
rm -rf "$tmp"
trap - EXIT

# Questions need the terminal, also when this script arrived through a pipe.
if (: </dev/tty) 2>/dev/null; then
  exec "$root/node/bin/node" "$root/app.next/installer/posix/setup.mjs" "$@" </dev/tty
fi
exec "$root/node/bin/node" "$root/app.next/installer/posix/setup.mjs" --yes "$@"
