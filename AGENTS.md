# @marianmeres/rollcall — Agent Guide

## Quick Reference

- **Stack**: TypeScript (erasable-only), Node LTS (`.node-version`), pnpm, `node:test`, Biome.
  The web UI: Svelte 5, Vite, Tailwind 4, `@marianmeres/stuic`.
- **Install**: `pnpm install` | **Test**: `pnpm test` | **Check all**: `pnpm run ci` |
  **Build**: `pnpm run build`
- **What it is for**: [README.md](./README.md). This file is for whoever works on it.

## Commands

The source is erasable-only TypeScript that Node runs directly; `dist/` is built only for
publishing.

| Command                             | Does                                                                 |
| ----------------------------------- | -------------------------------------------------------------------- |
| `pnpm install`                      | installs the dev tooling, and the client's                           |
| `pnpm test` / `pnpm run test:watch` | `node --test` over `tests/**/*.test.ts`                              |
| `pnpm run typecheck`                | `tsc --noEmit` over `src`, `tests` and `scripts`                     |
| `pnpm run lint`                     | `biome check .` — format, lint and import order, read-only           |
| `pnpm run check:client`             | `svelte-check` over `client`, and the format of its `.svelte` files  |
| `pnpm run format`                   | fixes format, lint and import order, in `.svelte` files the format   |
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

### The web UI in development

The web UI in `client/` is a Svelte app, which the server serves from `dist/client/`. To work
on it, run its dev server next to the program:

```sh
PUBLIC_URL=http://localhost:21481 node src/main.ts
pnpm run dev:client   # in another terminal, then open http://localhost:21481
```

The dev server passes what it does not have on to port 21480, the program's default.
`PUBLIC_URL` has to be the dev server's address, because a change is refused from any other
origin. That is without a sign-in. With one, there are people in the fixtures of the tests, such as
`jana@example.com` with the password `correct horse`:

```sh
ROLLCALL_CONFIG_DIR=tests/fixtures/config SESSION_SECRET="$(openssl rand -hex 32)" \
	PUBLIC_URL=http://localhost:21481 node src/main.ts
```

A second dev server can run beside this one, for another instance. `ROLLCALL_DEV_PORT` is its port, which
is then the one in that instance's `PUBLIC_URL`, and `ROLLCALL_DEV_SERVER` is where that instance listens,
such as `http://127.0.0.1:3000`.

### The browser tests

The ones in `client/e2e/` need a browser, once per version of the test runner:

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

## Project Structure

```
src/index.ts     the package's entry point (package.json "exports"); re-exports the modules
src/kit.ts       the other one, `./kit`: what a service imports to take part, which is its health
                 answer and its reports. It imports nothing, and none of its reports may throw
                 or take longer than its time limit; `docs/contract.md` is the same in words
src/main.ts      the program: environment + config module → a running server; with
                 src/healthcheck.ts the only reader of `process.env`
src/routes/      the HTTP routes; one is added only through `register` (registry.ts)
src/client-assets.ts
                 the built client's page and files, with the content security policy: the only
                 routes outside the manifest, because anyone may have them. Tests use the
                 client in `tests/fixtures/client/`, never a build
src/theme.ts     `/theme.css`: the bundled theme that `ui.theme` names, then `ui.themeCss`; or the one of
                 `ui.themes` that the person chose, which a cookie tells, and without `ui.themeCss`
src/web-manifest.ts
                 `/manifest.json`, with which the web UI can be installed as an app: the instance's
                 name, and the icons in `client/public/`. There is no service worker, on purpose
src/auth/        how people sign in: sign-in.ts makes rollcall's own idgate, which is served at `/id`
                 beside the app, or the kit that asks the one of a site; guard.ts has what runs
                 before a route: who calls, from which site, and whether they may
src/people.ts    the names behind the ids, for whatever shows a person; from `people.csv` and from
                 the table `person`, which has everyone who was here (db/people.ts)
src/db/          the tables: every write checks its input and logs itself in one transaction
src/probe/       health checks: a request goes out only through `createProbe` (fetch.ts), which
                 applies the address rule (target-guard.ts), the time limit and the size limit.
                 What `fetch` cannot ask, which is the health of a gRPC server, is in grpc.ts,
                 under the same rule and limits and on a connection of its own;
                 an adapter (adapters.ts) decides what passes, and runs only through `runCheck`;
                 scheduler.ts runs what is due, and never holds a transaction open for a request
src/health.ts    what the checks found: each endpoint's own state, every result and every change
src/stats.ts     uptime and response times; pure, over the stored changes and results
src/alerts/      what people are told: engine.ts turns the present state into incidents, one per
                 root cause, freeze-watch.ts tells of the freezes and of what broke one, and
                 messages.ts holds all that a message may say; a message goes out only through
                 `ctx.dispatch`, which logs what became of it on each channel (notifiers.ts)
src/view.ts      the catalog as it is read, with effective health, flags and counts; every
                 route that shows endpoints builds on it
src/snapshot.ts  the whole catalog in one read, as JSON and as markdown; pure, over the view and
                 the freezes. In the markdown every text goes through `bullet` or `noteLines`,
                 so that nothing somebody wrote can pass for a section of the document
src/guide.ts     the page for agents: the rules, and every route of the manifest with a command
                 made from its sample
src/search.ts    the one search, for the UI and for agents: an index in memory, which is built again
                 when the log has a new row, and the log itself in SQL
src/transfer.ts  the catalog as one document, out and in; an import is ordinary writes in one
                 transaction, kept only when no part of the document is refused
src/upkeep.ts    now and then: old check results are removed, and a copy of the database is
                 written into `<dataDir>/backups/`
src/freeze-state.ts
                 what is frozen at a moment and through what; pure, over freezes and graph
src/script-events.ts
                 what a deploy script asks and reports: the guard, the events, and what a
                 freeze makes of them; also a restart that only a health check gave away
src/log-actions.ts
                 every action the log can hold; an `appendLog` call needs its entry here
src/quick-add.ts many endpoints at once, from pasted URLs and names
src/             library source, run by Node straight from `.ts`
client/          the web UI, a private workspace member; its dependencies are bundled, so they
                 are never the published package's
client/index.html, client/public/scheme.js
                 the order of the page: light or dark is decided before the first paint, and
                 the server's theme is linked in the body, because it has to come after the
                 bundled stylesheet
client/src/App.svelte
                 the frame of every screen, and which screen is in it
client/src/lib/version.svelte.ts
                 whether an open page is older than the client that the server has. It compares the
                 version it was built with to `version.json`, which the build writes next to the
                 page (`client/vite.config.ts`). The dev server has no such file, so nothing asks
client/src/lib/  what the screens share: the API, the session, the address, the polled catalog,
                 endpoint, freezes and agents, notices and questions, times, markdown. The logic that
                 needs no browser is in plain modules (`routes.ts`, `poll.ts`, `format.ts`, `filter.ts`,
                 `markdown.ts`, `entries.ts`, `endpoint-fields.ts`, `metadata-rows.ts`,
                 `check-fields.ts`, `freeze-fields.ts`, `log-details.ts`, `search-options.ts`,
                 `graph.ts`, `dependency-tree.ts`, `layout.ts`, `themes.ts`, `roll.ts`, `help.ts`),
                 which the suites in `tests/` run.
                 `graph.ts` is the server's `src/graph.ts`, so both say the same of what a freeze
                 protects. `dependency-tree.ts` makes the rows of the tree from it, and `layout.ts`
                 the places of the boxes and lines in the drawing. `log-details.ts`
                 finds the values before and after in the data of a log row: an action that keeps
                 them in a new way needs a case there. `help.ts` has every explanation of the UI,
                 each a topic, and `GUIDES`, the topics of each screen. The states of a lifecycle
                 and the kinds are the instance's own, so a text about them is made from its options
client/src/components/, client/src/screens/
                 what screens are made of, and one file per screen. A screen starts with a
                 `PageHead`, and its parts are `Section`s, which have no frame of their own: one
                 or more of them are in an element with the class `panel`, with
                 `divide-y divide-border` between them. `Backdrop` is behind the top of every
                 page, `Logo` is the mark in the header, and `Mark` the one of a tile; the three
                 are drawings that say nothing, so they are `aria-hidden`. What is over a page is a
                 `Dialog`, which is not closed by mistake while something would be lost with it, and
                 with a form in it a `FormDialog`; a form in the place of what it changes is an
                 `EditInPlace`, which moves the focus; a list of texts is typed into a `TagsInput`,
                 one or more of those in use, as a folder and tags, are picked in an `OptionsInput`,
                 and rows of a key and a value are typed into a `MapInput`. The settings of a check have no
                 form of their own: `SettingField` draws each from what `GET /api/adapters` says of
                 it, so a new adapter needs nothing in the client.
                 A topic of `help.ts` is shown by a `Help`, the "?" beside a title or a label, which
                 opens a popover (`help` of a `Section`, `withHelp` for a field of the library), by a
                 tooltip (`explain`, `explainTopic`, `columnHead`), and by the `Guide` beside the
                 title of a screen, a dialog with all of the screen's topics. There are no tooltips on
                 a touch screen, so what one says is in the screen's guide too, as a whole
                 A freeze is made and changed in a `FreezeForm`, on its screen or in a `FreezeDialog`
                 `SearchBox` is in the header of every screen. Its shortcut is the only key that the
                 app adds, and does nothing while a dialog is open. What else goes into the header
                 needs room there: `collapseThreshold` in `App.svelte`. The header and a `panel`
                 get no `backdrop-filter`, `filter`, `transform` or `container-type`: each holds
                 in place what is meant to be over the whole screen, as the header's menu on a
                 phone, so the header's blur is on a layer behind its content
                 What a person sets for themselves is a `Section` in `Settings.svelte`, which the
                 menu of the account leads to. It is kept in the browser: the server has no
                 settings of a person. The theme is in a cookie, because the server makes the
                 stylesheet, and all else goes into `localStorage`
client/e2e/      the browser tests (`*.spec.ts`): the built client on the real server. `server.ts`
                 is that instance, `seed.ts` what it holds, `helpers.ts` what every spec uses,
                 and `instance.ts` what they and `client/playwright.config.ts` agree on
tests/           `node:test` suites (`*.test.ts`), import from `../src/*.ts`, never from dist
scripts/         checks that are not a part of `ci`: `smoke-npm.ts` packs the package, installs it
                 into an empty project and uses it there; `smoke-image.sh` does the same for the
                 image, which `build-image.sh` builds. `deploy.sh` runs on a host, next to the
                 compose file, and never builds. All three `.sh` are POSIX `sh`
Dockerfile, docker-compose.yaml, .env.example
                 the image, made from a `dist/` that is built before, and one deployment of it.
                 The database is a file in `./data`, so there is no database service. A new
                 environment variable needs its line in `.env.example`
.github/workflows/
                 `ci.yml` runs `pnpm run ci` for every push, and `build-image.yml` pushes the image
                 of a version when its tag is pushed. Neither needs a secret to be set up.
                 `tests/workflows.test.ts` holds their steps, in order
examples/        `config/` as a deployment has one: the people, their passwords and a config module;
                 the image's smoke test runs with it
dist/            `tsc -p tsconfig.build.json` output, and the client's build in `dist/client/`;
                 gitignored; published
docs/            the documents for those who use it; published as well, so nothing of a plan or
                 of a single deployment belongs there
docs/skills/rollcall/
                 a skill to copy, for an AI agent that works in somebody's rollcall. It leaves the
                 routes to `/api/guide.md`, and `docs/agents.md` says how to set it up.
                 `tests/skill.test.ts` runs its script, a POSIX `sh`, against a real server
tmp/             scratch, gitignored
```

## Critical Conventions

1. **Runtime policy** — Node at the keyboard and in production, npm as the registry. No
   `Deno.*`, `Bun.*`, `bun:*`, `jsr:` or `npm:` specifiers. Web standards first; `node:*`
   where they don't reach. Nothing is built, tested or documented for Bun or Deno.
2. **Erasable TypeScript** — no `enum`, `namespace`, constructor parameter properties;
   `import type` for types; explicit `.ts` import extensions (rewritten to `.js` on emit).
   Node strips types and never checks them: `pnpm run typecheck` is the only type gate.
3. **Formatting** — tabs, 4 wide, 90 columns, double quotes (`biome.json`); JSON is tabs too,
   except manifests (`package.json`) at 2 spaces; YAML 2 spaces. `pnpm run format` before
   committing; `pnpm run lint` is the read-only check CI runs. Markdown is formatted too
   (tables aligned, front matter as YAML); Markdown that is data (prompts, LLM context,
   fixtures, golden files) must first be excluded in `files.includes` (`"!prompts"`).
   `.svelte` files are Prettier's instead (`client/.prettierrc`), checked by
   `pnpm run check:client`.
4. **Tests** — `node:test` + `node:assert/strict`; one `*.test.ts` per module under `tests/`.
   `.env` is loaded if present (`--env-file-if-exists`), see `.env.example`.
   What only a browser can show is a spec in `client/e2e/`, run by `pnpm run test:e2e`, which
   `ci` ends with (see [the browser tests](#the-browser-tests)). A spec imports `test` from
   `helpers.ts`, so that an error on the page fails it, and starts with `signIn(page)`. Each
   screen has one, which runs in the desktop and the phone project and calls
   `expectReadable`, `expectNoSidewaysScroll` and `shot`. All specs share one instance and
   nothing is put back between them: change an entry of your own, or undo the change. A
   spec that says where the focus is waits for a dialog with `expectOpen` before it types
   into it, because a dialog takes the focus when it opens. A field with a "?" is looked up with
   `getByLabel("Lifecycle", { exact: true })`, because the "?" is named `Help: Lifecycle`.
5. **Publishing** — `dist` and `docs` only (`files`), `exports` with `types` first, and
   `tests/package.test.ts` lists every name that the two entries export. After a change to any
   of these or to the dependencies run `pnpm run smoke:npm`, which needs the registry, and
   `pnpm run smoke:image`, which needs Docker. The client has the version of the package: a
   release writes it there (`pnpm run version:sync`, as `--before-commit`), and
   `pnpm run version:check` compares the two. Releasing is a human action:
   `pnpm run rp` / `rpm` (patch / minor), or
   `pnpm run release major --before-push "pnpm run publish:npm"`. `release`
   (`@marianmeres/release` via npx) runs `version:check` and `ci` before it writes anything
   (`--before-bump`), and the publish runs between the tag and the push (`--before-push`): a
   failing gate changes nothing, and a failed publish leaves the commit and tag local, with
   nothing pushed. `ci` runs once per release: the publish step is `publish:npm`, which
   builds and then publishes with `--ignore-scripts`, skipping `prepublishOnly`. That
   script has no gate of its own, so only a release calls it. A bare `pnpm publish` still
   runs `ci` then `build` via `prepublishOnly`.

6. **Web UI** — no text below 14 px and no colour of its own: colours are the theme's classes
   (`bg-surface-1`, `text-muted-foreground`), mapped in `client/src/app.css`;
   `tests/client-rules.test.ts` checks both. A colour that the theme has no class for is mixed
   from its variables with `color-mix`, as `--rollcall-wash` in `app.css`, which is over the
   ground of the page and under the head of a table. The ground of a `panel` is the theme's
   background as it is, and the body's `background-color` stays that too. A theme can have one
   grey for every intent, so a colour may add to what a mark and a word say, and never be the
   only difference. A state is a mark and a word, never a colour
   alone. Every screen works at 390 px without scrolling sideways. The server's types are
   imported as types only (`client/src/lib/types.ts`), and `src/graph.ts` is the only code of it
   that is bundled, so it and what it imports must run in a browser. Several components of the UI
   library take a text for HTML: give them `forceAsHtml={false}`, or a snippet where they have no
   such prop, as for the label of a field, and ask questions only through `confirm`
   (`client/src/lib/notices.ts`), which escapes. `{@html}` is only for the library's icons and
   for `renderMarkdown` (`client/src/lib/markdown.ts`), which keeps HTML in the source as text;
   `tests/markdown.test.ts` holds what it must stop. In development the server needs
   `PUBLIC_URL=http://localhost:21481`, see
   [the web UI in development](#the-web-ui-in-development).
7. **Public repository** — no committed file and no commit message names a private package or
   project. `tests/public-clean.test.ts` checks the scoped names, and its list grows only with a
   dependency that is public.
8. **Settings and output** — `process.env` is read only in `src/main.ts` and `src/healthcheck.ts`;
   everything else takes options. Output goes through `options.logger`, and `console` is only for
   those two files.
9. **Database** — a change and its log row are one transaction. No request is awaited inside a
   transaction, and an event goes on the bus after the commit. One process has the database, so
   what is in memory (the bus, the limits, the search index) needs no other place.
10. **Time and network** — code takes `now`, `timers`, `fetch` and `lookup` from the options. No
    test waits in real time, reaches the network, or binds a fixed port: a server that a test or a
    script starts asks the system for a free one. The program itself has 21480, the dev server
    21481 and the image 21489.
11. **Dependencies** — the ones of the ecosystem first (`@marianmeres/*`), after reading their own
    documents in `node_modules/`. A new one needs a reason, and in the client it is a
    `devDependency`, because it is bundled.

12. **People** — `@marianmeres/idgate` owns signing in: the page, the session, the codes, the
    passwords and the limits. Nothing of that is made here, and what is missing is added there.
    rollcall keeps the agents that are created in it, and decides who may do what. What is stored of
    a person is the id (`created_by`, `actor`), which nobody should have to read: show the name,
    with `session.nameOf` in the client and `namer` on the server. A route that anyone may call asks
    nobody who is calling, unless it says `tellsCaller`, so that it works while idgate does not.

## The Route Manifest

`register` (`src/routes/registry.ts`) adds a route to the app and to the manifest at once: method,
path, who may call it (`needs`), the size limit of its body, a summary and a sample request. These
tests walk the manifest, so a new route is covered by them without a change:

| Test                   | What it holds                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `tests/rights.test.ts` | Everyone who may not call the route is refused, and with the right code                               |
| `tests/logged.test.ts` | The sample of each route that is no `GET` leaves a log row in the caller's name, unless `logs: false` |
| `tests/guide.test.ts`  | The guide for agents has a command that sends the sample                                              |
| `tests/docs.test.ts`   | `docs/api.md` has the route, with its rights and with an example that works                           |

A sample has to work on the app that `tests/fixture.ts` fills. What it needs there goes into that file.

## How to Add

**A route** — `register(app, ctx, def, handler)` in a file of `src/routes/`, and a new file is called
in `src/rollcall.ts`. The handler returns an object, and throws the errors of `src/errors.ts`. Then a
section in `docs/api.md`: the heading `` #### `METHOD /path` ``, a line that begins with "Needs", an
`http` block with a request to the seeded app, and a `json` block with the answer.

**A migration** — a new `migrate.addVersion` at the end of `src/db/migrations.ts`, with a version
above the highest one. Never edit one that is there, and never add one below: the database stores only
the version it has, so it would not run. `tests/db-open.test.ts` has how it is opened.
Then change `docs/diagrams/schema.mmd` in the same commit: the tables, the lines between them, and the
version in its title. Render the picture again, and look at it. `PUPPETEER_EXECUTABLE_PATH` is an
installed Chrome, on a Mac this one:

```sh
PUPPETEER_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
	npx -y @mermaid-js/mermaid-cli@12.2.0 --size 4800 \
	-i docs/diagrams/schema.mmd -o docs/diagrams/schema.png
```

**A diagram** — the others in `docs/diagrams/` show how things flow, and each names in a comment the
files that it is drawn from. A change there that makes one of them wrong changes it in the same commit: a
new event, another gate before a route, an error code, a log action, a default number. Render it with the
command above, its own name and `--size 3000`, and look at it: a text that is too long for its line is
broken where nobody wanted it.

**An adapter** — a file or a constant in `src/probe/adapters.ts`, added to `BUILT_IN`, and its name to
`RESERVED_ADAPTER_NAMES` in `src/options.ts`. It makes requests only with what it is given, `probe` and
`grpcHealth`. Another protocol is another of those in `CheckContext`, made in `createProbe`.
`fields` is enough for its form in the UI. Tests go into `tests/adapters.test.ts`, and a row into the
table of `docs/api.md`.

**A log action** — an entry in `LOG_ACTIONS` (`src/log-actions.ts`) and an `appendLog` call with
`action:` as a literal and as the first key, in the transaction of the change.
`tests/log-actions.test.ts` compares the two. When it keeps the values before and after in a new way,
`client/src/lib/log-details.ts` needs a case. Then a row in `docs/api.md`.

**An icon** — `client/public/favicon.svg` is the drawing, and the PNGs beside it are made from it. A phone
cuts two of them into a shape of its own, so these have no round corners. The colour of the ground is also
in `src/web-manifest.ts`. After a change make all four again, and look at them:

```sh
cd client/public
rsvg-convert -w 192 favicon.svg -o icon-192.png
rsvg-convert -w 512 favicon.svg -o icon-512.png
sed 's/ rx="7"//' favicon.svg | rsvg-convert -w 512 -o icon-maskable-512.png
sed 's/ rx="7"//' favicon.svg | rsvg-convert -w 180 -o apple-touch-icon.png
```

**A screen** — its name in `Screen` and its address in the router, both in `client/src/lib/routes.ts`;
a file in `client/src/screens/`, with a `PageHead` and its parts as `Section`s in a `panel`; when it
has something to explain, its topics in `client/src/lib/help.ts` and its guide in `GUIDES` there; in
`client/src/App.svelte` its title, its branch and, when it belongs
into the header, its link, with a look at `collapseThreshold`. The address goes into
`tests/client-routes.test.ts`, and the screen gets a spec in `client/e2e/`.

**An option** — its type, its default and its check in `src/options.ts`, and a row in
`docs/configuration.md`. With an environment variable also its name in `ENV_VARS` and its reading in
`src/env.ts`, and a line in `.env.example`.

## Before Making Changes

- [ ] Check existing patterns in similar files
- [ ] Add or extend a test in `tests/`, then run `pnpm run ci`
- [ ] Keep this file and the documents in step with the code. `tests/docs.test.ts` finds a route, an
      option, a log action or an error code that is missing there, and a link that leads nowhere

## Documentation Index

- [README.md](./README.md) — what it is, the quick start
- [docs/configuration.md](./docs/configuration.md) — every option and environment variable, the
  config module, people and groups, messages, themes
- [docs/deploy.md](./docs/deploy.md) — the image, compose, the reverse proxy, backups, upgrades
- [docs/agents.md](./docs/agents.md) — for who wires a deploy script or an AI agent
- [docs/skills/rollcall/SKILL.md](./docs/skills/rollcall/SKILL.md) — a skill that people copy for their own
  AI agent, with the script that sends its requests; not instructions for working on this repository
- [docs/contract.md](./docs/contract.md) — how a service takes part: its health endpoint, the
  reports, a deploy script that stops on a freeze, the kit
- [docs/api.md](./docs/api.md) — every route, the errors, the rights, the log actions
- [docs/security.md](./docs/security.md) — the rules that must not regress, and the known limits

The diagrams in `docs/diagrams/`, each as a Mermaid file and as a picture made from it:

| Picture                                                    | Source                                       | What it shows                                                               |
| ---------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| [overview](./docs/diagrams/overview.png)                   | [mmd](./docs/diagrams/overview.mmd)          | Who calls rollcall, what runs inside, and what goes out. Start here         |
| [request](./docs/diagrams/request.png)                     | [mmd](./docs/diagrams/request.mmd)           | One request, through every gate, with what it is refused with at each       |
| [events](./docs/diagrams/events.png)                       | [mmd](./docs/diagrams/events.mmd)            | The event bus: who publishes what, who listens, and what people are told    |
| [check-to-alert](./docs/diagrams/check-to-alert.png)       | [mmd](./docs/diagrams/check-to-alert.mmd)    | From a failed check to a message, step by step, and to the end of the alert |
| [deploy-and-freeze](./docs/diagrams/deploy-and-freeze.png) | [mmd](./docs/diagrams/deploy-and-freeze.mmd) | What a deploy script is answered, and what a freeze makes of it             |
| [dependencies](./docs/diagrams/dependencies.png)           | [mmd](./docs/diagrams/dependencies.mmd)      | How far an outage reaches, and how far a freeze                             |
| [lifecycles](./docs/diagrams/lifecycles.png)               | [mmd](./docs/diagrams/lifecycles.mmd)        | The states of an endpoint, an alert and a freeze                            |
| [schema](./docs/diagrams/schema.png)                       | [mmd](./docs/diagrams/schema.mmd)            | The tables of the database and what refers to what                          |
