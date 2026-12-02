---
name: Cargo helpers
description: Rust dependency management commands
tags: [rust, cargo, crates, dependencies, features]
---

## Add a Cargo crate with features

Run from a Rust project to add a dependency to `Cargo.toml` and update `Cargo.lock`
as needed. Enter a crate name (optionally with `@version`) and a comma-separated
list of features, for example `serde` and `derive,rc`. Default features remain enabled.

```sh
cargo add <@crate> --features "<@features>"
```
