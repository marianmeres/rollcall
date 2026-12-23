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
| `pnpm install`                      | installs the dev tooling, and the client's                           |
| `pnpm test` / `pnpm run test:watch` | `node --test` over `tests/**/*.test.ts`                              |
| `pnpm run typecheck`                | `tsc --noEmit` over `src`, `tests` and `scripts`                     |
| `pnpm run lint`                     | `biome check .` — format, lint and import order, read-only           |
| `pnpm run check:client`             | `svelte-check` over `client`, and the format of its `.svelte` files  |
| `pnpm run format`                   | fixes format, lint and import order, in `.svelte` files the format   |
| `pnpm run hash-password`            | reads a password from standard input and prints its hash             |
| `pnpm run dev:client`               | the web UI's dev server, see below                                   |
| `pnpm run test:e2e`                 | builds the client and tests it in a browser, see below               |
| `pnpm run ci`                       | typecheck + lint + test + `check:client` + `test:e2e`, what CI runs  |
| `pnpm run build`                    | `tsc -p tsconfig.build.json` → `dist/`, then `build:client`          |
| `pnpm run build:client`             | Vite: `client/` → `dist/client/`                                     |
| `pnpm run smoke:npm`                | packs the package, installs it elsewhere and uses it; needs npm      |
| `pnpm run smoke:image`              | builds the image and uses a container of it; needs Docker            |
| `sh scripts/build-image.sh [tag]`   | builds `dist/` and the image `rollcall:<tag>`, by default `dev`      |
| `pnpm run version:check`            | whether the client has the package's version                         |
| `pnpm run version:sync`             | gives it to the client; a release does this by itself                |
| `pnpm run release`                  | `ci`, then bump, commit, tag, push (`@marianmeres/release` via npx)  |
| `pnpm run rp` / `pnpm run rpm`      | patch / minor release: `ci`, bump, tag, build and publish, then push |

The web UI in `client/` is a Svelte app, which the server serves from `dist/client/`. To work
on it, run its dev server next to the program:

```sh
PUBLIC_URL=http://localhost:21481 node src/main.ts
pnpm run dev:client   # in another terminal, then open http://localhost:21481
```

The dev server passes what it does not have on to port 21480, the program's default.
`PUBLIC_URL` has to be the dev server's address, because signing in is refused from any other
origin.

The browser tests in `client/e2e/` need a browser, once per version of the test runner:

```sh
pnpm --filter ./client exec playwright install chromium
```

They start a server of their own, filled with examples, on a free port, and look at every screen
in a desktop and a phone size. The pictures they take are in `tmp/screens/`. To run one file, or
the tests with some words in their name:

```sh
pnpm run test:e2e sign-in
pnpm run test:e2e -g "six links" --project phone
```

## License

[MIT](./LICENSE)
