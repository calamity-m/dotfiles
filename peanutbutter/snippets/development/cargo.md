---
name: Cargo helpers
description: Rust dependency management commands
tags: [rust, cargo, crates, dependencies, features]
---

## View available features for a Cargo crate

Show crate metadata and the full list of available features, including what each
feature enables. Enter a crate name, optionally with `@version` (for example
`serde@1.0.228`). Cargo may access the registry and download the crate.

```sh
cargo info --verbose <@crate>
```

## Add a Cargo crate with features

Run from a Rust project to add a dependency to `Cargo.toml` and update `Cargo.lock`
as needed. Enter a crate name (optionally with `@version`) and a comma-separated
list of features, for example `serde` and `derive,rc`. Default features remain enabled.

```sh
cargo add <@crate> --features "<@features>"
```
