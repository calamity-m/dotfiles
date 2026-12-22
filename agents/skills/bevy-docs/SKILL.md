---
name: bevy-docs
description: Look up the Bevy API for the exact version a project uses, from local crate sources. Use before writing, editing, or reviewing code that uses Bevy or a Bevy plugin crate, and whenever Bevy code fails to compile.
---

# Bevy docs

Bevy makes breaking changes in every release, and your training data predates the version this project uses. Treat what you remember about Bevy as a guess: types, methods, system parameters, plugins, and whole patterns may have been renamed, moved, or removed.

Don't write Bevy code from memory. Before using a type, trait, method, or system parameter, confirm it exists in this project's version. If you can't confirm something, say so rather than guess.

## Find the sources

Cargo has already downloaded the exact sources the project builds against. From the project root:

```sh
cargo metadata --format-version 1 --offline \
    --filter-platform "$(rustc -vV | sed -n 's/^host: //p')" \
  | jq -r '.packages[]
      | select(.source != null)
      | select(any(.dependencies[]; .name | test("^bevy($|_)")))
      | "\(.name) \(.version) \(.manifest_path | rtrimstr("/Cargo.toml"))"'
```

This prints each Bevy sub-crate and each third-party crate built on Bevy (physics, networking, UI plugins), with its version and source directory. Plugin crates go stale in your memory just like Bevy does, so look them up the same way. If the command fails because a crate isn't downloaded, run `cargo fetch` and retry.

To start a new project, run `cargo add bevy` (it picks the latest release) and then `cargo fetch`, so the sources are local before you write any code.

## What to read

In the `bevy-<version>` directory:

- `examples/`: hundreds of runnable examples grouped by topic (`ecs/`, `3d/`, `ui/`, `input/`, `state/`, ...). `examples/README.md` describes each one. Start here to learn how something is meant to be done.
- `_release-content/migration-guides/`: one file per breaking change in this release, with before and after code.
- `_release-content/release-notes/`: what this release added.

In each `bevy_<area>-<version>/src/` directory: definitions and their doc comments. `bevy_internal-<version>/src/prelude.rs` shows what `use bevy::prelude::*` brings in.

Plugin crates often ship an `examples/` directory too.

## Lookup order

1. **Usage:** search `examples/` for the type or topic, and prefer the patterns you find there over the ones you remember.
2. **Signatures:** search the sub-crate sources, for example `grep -rnE 'pub (struct|enum|trait|type|fn) Name\b' <dirs>`. Read the doc comment and the `impl` blocks, not just the definition.
3. **A remembered name is missing or doesn't compile:** search the migration guides for the old name. They say what replaced it.
4. **Compile early:** run `cargo check` after each change and read the whole error. rustc often suggests the new name for something that was renamed.

The bundled migration guides cover only the latest release. If a name you remember is missing from both the source and the guides, it changed in an earlier release: read the guide for each release between the one you remember and the one in use.

## Network fallback

Use these only when the local sources can't answer. Fetch with `curl -sL --compressed`: some of these sites send gzip whether or not you ask for it.

- `https://bevy.org/learn/migration-guides/0-19-to-0-20/`: the migration guide for one release. Change the version numbers in the path.
- `https://docs.rs/<crate>/<version>/<crate_name>/all.html`: every public item in a crate. Pages are large HTML, so fetch the specific item page once you know its path.
- `https://taintedcoders.com/`: third-party guides that explain Bevy concepts and patterns (ECS, queries, states, relationships, scenes, physics plugins), for when examples and doc comments show what to write but not why. The homepage links to every article. Each article states the Bevy version it was written for near the top: if that version is older than the project's, read the migration guides in between before following it. Confirm any API it uses against the local source.
