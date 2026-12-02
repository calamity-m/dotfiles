---
name: java
description: Java language preferences and principles. Use when writing, editing, or reviewing Java code, including Java tests and Spring code.
---

# Java preferences

Assume Java 21+ and use modern features. If a project pins an older version, follow the project and don't use newer features than it supports. Existing project conventions override these preferences; where a preference doesn't apply, use judgment and say so briefly.

## Style and design

- **Records first.** Use records for data carriers, DTOs, value objects, and results. Reach for a class only when a record can't fit, such as mutable state or required inheritance.
- **Spring beans:** declare injected fields `final` and use constructor injection. Use Lombok where it removes real boilerplate (`@RequiredArgsConstructor`, `@Slf4j`, builders). Don't use it where a record already covers the case.
- **Nulls and `Optional`:** return `Optional` only when the API or framework supports it, such as repository lookups. Otherwise allow nullable values and validate at boundaries (`Objects.requireNonNull`, explicit checks). Don't use `Optional` for fields or parameters.
- **`var`:** avoid it in production code and spell out the type. It is fine in tests.
- **Composition over inheritance.** Open class hierarchies are acceptable when they are the natural fit. Don't force sealed types.
- **Interfaces only when needed:** when there are multiple implementations, or a real seam such as a framework boundary or a test double that can't be avoided. Don't add an interface for a single implementation "just in case".
- **Streams over loops** for collection transformations. Keep pipelines readable: extract a named method when a lambda grows past a line or two, and fall back to a loop when it is clearer, for example with complex control flow or checked exceptions.

## Error handling

- **Prefer checked exceptions** for recoverable failures that callers should handle.
- **Custom exception types** only when they are propagated and used by an SDK or API contract. Otherwise use standard exceptions.
- **Throw vs return a result:** decide from context. Follow the surrounding code's convention.
- Don't wrap exceptions by default. Wrap only when it adds meaning or crosses a boundary that needs a different type.

## Testing

- **JUnit 5 with AssertJ** assertions. Don't use JUnit's `assertEquals` family or Hamcrest.
- **One assertion per test** (one logical behavior). Exception: simple, side-effect-free functions may use `@ParameterizedTest` to cover many inputs.
- **Be wary of mocking repositories.** Prefer a real repository, such as an in-memory or containerized database, or a simple fake. Mocking a repository tends to test the mock rather than the behavior.
- `var` is fine in test code.
- Choose unit vs integration tests by context: unit tests for pure logic, integration tests where wiring or persistence is the risk.
