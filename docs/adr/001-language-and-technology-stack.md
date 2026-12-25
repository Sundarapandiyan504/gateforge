# ADR 001: Native ES Module JavaScript, JSDoc, and Strict `checkJs`

- **Status**: Accepted
- **Date**: 2026-12-25

## Context

`GateForge_Project_Specification.docx` originally referenced strict TypeScript. The project requirements explicitly override that choice in favor of **native JavaScript (ES Modules)**, **JSDoc** annotations, and strict **`checkJs`** static checking via TypeScript (`tsc --noEmit`).

## Decision

1. All application, package, example, migration, and test source files use `.js` with `"type": "module"` and explicit relative `.js` import extensions.
2. Run directly on **Node.js 24 LTS** with zero runtime transpilation (`ts-node`, `tsx`, Babel, or bundling are prohibited).
3. Install `typescript` **solely as a dev dependency** to run `tsc --noEmit` against `jsconfig.json` with:
   - `allowJs: true`
   - `checkJs: true`
   - `strict: true`
   - `noEmit: true`
   - `module: "NodeNext"`
   - `moduleResolution: "NodeNext"`
   - `target: "ES2024"`
   - `noImplicitReturns: true`
   - `noFallthroughCasesInSwitch: true`
4. Use Zod for runtime input validation and derive JSDoc types from Zod schemas where practical to prevent drift between runtime checks and static contracts.
5. Use frozen objects (`Object.freeze(...)`) instead of TypeScript `enum`s and native `Error` subclasses for centralized error handling.

## Consequences

### Positive

- Zero build step: source files executed in production match the exact files authored, tested, and debugged.
- Full static type safety on parameters, return values, Kysely database contracts, policy structures, and Zod-inferred DTOs via `checkJs`.
- Faster startup and simpler Docker images (no compilation stage or emitted `dist/` artifacts).

### Negative

- JSDoc syntax is slightly more verbose than native `.ts` annotations for complex generics and discriminated unions.
- Requires ESLint + CI enforcement to prevent unjustified `@ts-ignore`, `@ts-nocheck`, or broad `any` usage.
