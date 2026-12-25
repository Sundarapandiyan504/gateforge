# Contributing to GateForge

Thank you for contributing to GateForge!

## Architecture Rules

- Use **native JavaScript ES Modules** (`"type": "module"`, explicit `.js` import extensions).
- Document public contracts with **JSDoc** and pass strict `checkJs` (`pnpm typecheck`).
- Do not add `.ts` application source files, runtime transpilation, `@ts-ignore`, `@ts-nocheck`, or broad `any`.
- Validate all external inputs with Zod.

## Before Opening a Pull Request

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test:coverage
pnpm test:security
pnpm test:proxy
```

For database/Redis changes, also run:

```bash
pnpm test:integration
pnpm test:concurrency
```
