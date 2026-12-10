---
name: pacman
description: Arch/CachyOS package management from the official repos
tags:
  - pacman
  - arch
  - cachyos
  - packages
  - linux
---

# Pacman

## full system upgrade

Refresh the package databases and upgrade every installed package. Run this
when installs fail with 404s from mirrors, which means the local databases are
stale.

```bash
sudo pacman -Syu
```

## upgrade and install a package

Refresh, upgrade the system, then install a package in one transaction. Never
use `-Sy <package>` alone: that is a partial upgrade, which Arch does not
support.

```bash
sudo pacman -Syu <@package>
```

## re-rank cachyos mirrors

Re-rank the CachyOS mirrors by speed. Use when downloads are slow or a mirror
keeps returning errors.

```bash
sudo cachyos-rate-mirrors
```
