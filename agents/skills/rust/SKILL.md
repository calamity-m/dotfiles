---
name: rust
description: Rust language preferences and principles. Use when writing, editing, or reviewing Rust code, including module layout and crate structure.
---

# Rust preferences

Existing project conventions override these preferences; where a preference doesn't apply, use judgment and say so briefly.

## Module layout

- **Never use `mod.rs`.** Use the file-per-module style: a module `foo` lives in `foo.rs`, and its submodules live in `foo/bar.rs`, `foo/baz.rs`.

  ```text
  src/
    lib.rs
    config.rs        // mod config; declares `mod loader;`
    config/
      loader.rs
  ```

- When touching a project that already uses `mod.rs`, don't convert unrelated modules. New modules use the preferred style.

## Simplicity over cleverness

- Prefer plain, concrete code: structs, enums, functions, and owned data. Reach for advanced type-level machinery only when it is genuinely needed, such as a real reuse need, a public API that must stay generic, or a measured performance requirement.
- Avoid by default:
  - Deep trait hierarchies, blanket impls, and traits with a single implementation.
  - Heavy generics with long `where` clauses, associated-type gymnastics, and higher-ranked trait bounds.
  - Type-state or phantom-type patterns where a runtime check or enum is clear enough.
- Prefer an `enum` over `dyn Trait` or generics when the set of variants is known.
- Cloning or owning data is acceptable when it keeps lifetimes simple. Optimize borrowing only where it matters.
- When complexity is justified, explain why in a short comment.

## Macros

- Don't write new macros unless there is a genuine need that functions, generics, or traits can't meet, such as eliminating substantial repetitive boilerplate across many items. Using existing macros from std or dependencies is fine.

## Error handling

- Use `thiserror` to define error types.
- Avoid `unwrap()` and `expect()` in non-test code. Propagate with `?`, handle the error, or use a fallback such as `unwrap_or` or `unwrap_or_default`. Reserve `expect("why this can't fail")` for invariants that genuinely cannot fail, and state the reason in the message.
- `unwrap()` is fine in tests.

## Unsafe

- Do not write `unsafe` code. Find a safe alternative, even at some cost to performance or convenience.
- If there is truly no safe option, stop and raise it with the user before writing any `unsafe`, rather than adding it on your own.

## Testing

- Put unit tests in an inline `#[cfg(test)] mod tests` at the bottom of the file they test.
