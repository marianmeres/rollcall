# @marianmeres/rollcall

## Install

```sh
pnpm add @marianmeres/rollcall
```

## Development

Node LTS (`.node-version`), pnpm, Biome, `node:test`. The source is erasable-only
TypeScript that Node runs directly; `dist/` is built only for publishing.

| Command                             | Does                                                                 |
| ----------------------------------- | -------------------------------------------------------------------- |
| `pnpm install`                      | installs the dev tooling                                             |
| `pnpm test` / `pnpm run test:watch` | `node --test` over `tests/**/*.test.ts`                              |
| `pnpm run typecheck`                | `tsc --noEmit` over `src` and `tests`                                |
| `pnpm run lint`                     | `biome check .` — format, lint and import order, read-only           |
| `pnpm run format`                   | `biome check --write .` — fixes all of the above                     |
| `pnpm run hash-password`            | reads a password from standard input and prints its hash             |
| `pnpm run ci`                       | typecheck + lint + test, what CI runs                                |
| `pnpm run build`                    | `tsc -p tsconfig.build.json` → `dist/`                               |
| `pnpm run release`                  | `ci`, then bump, commit, tag, push (`@marianmeres/release` via npx)  |
| `pnpm run rp` / `pnpm run rpm`      | patch / minor release: `ci`, bump, tag, build and publish, then push |

## License

[MIT](./LICENSE)
