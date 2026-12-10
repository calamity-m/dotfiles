#!/usr/bin/env bash
# Toggle kitty's quick access terminal, sized to half the focused output's height.
# kitty only accepts cells or px for its size, so compute px from niri. The size
# applies when the instance is first created; later calls just show/hide it.

if height=$(niri msg -j focused-output 2>/dev/null | jq -er '.logical.height'); then
  exec kitten quick-access-terminal -o "lines=$((height / 2))px" "$@"
fi
exec kitten quick-access-terminal "$@"
