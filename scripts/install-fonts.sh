#!/usr/bin/env bash
# Install the Nerd Fonts the terminal configs use into ~/.local/share/fonts.
# Skips any font fontconfig can already find, e.g. from a distro package.
set -euo pipefail

log() {
  printf '%s\n' "$*"
}

fonts_dir="$HOME/.local/share/fonts"

# install <nerd-fonts release asset> <fontconfig family to check>
install() {
  local asset="$1" family="$2"
  if [[ -n "$(fc-list ":family=$family")" ]]; then
    log "ok $family already installed"
    return
  fi

  local tmp
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/$asset.tar.xz" \
    "https://github.com/ryanoasis/nerd-fonts/releases/latest/download/$asset.tar.xz"
  mkdir -p "$fonts_dir/$asset"
  tar -xJf "$tmp/$asset.tar.xz" -C "$fonts_dir/$asset"
  rm -rf "$tmp"
  fc-cache -f "$fonts_dir/$asset"
  log "installed $family into $fonts_dir/$asset"
}

install ZedMono "ZedMono NFM"
