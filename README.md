# @marianmeres/rollcall

[![NPM](https://img.shields.io/npm/v/@marianmeres/rollcall)](https://www.npmjs.com/package/@marianmeres/rollcall)
[![License](https://img.shields.io/npm/l/@marianmeres/rollcall)](LICENSE)

A catalog of everything your team has deployed: APIs, web sites, apps, hosts, jobs. It knows where each
one runs, who owns it, how to deploy it, what it depends on and whether it is up, and tells people when
something is down and what the cause is. What must not be touched, for a demo for example, somebody can
freeze: every deploy script and AI agent that asks is then told to stop. It has a web UI, which shows what
depends on what as a tree and as a drawing, a JSON API, and a log of who changed what.

## Quick start

On your own machine nothing has to be configured. You need Node 24.20 or 26.6 and newer.

```sh
mkdir rollcall && cd rollcall
npm init -y
npm install @marianmeres/rollcall
node node_modules/@marianmeres/rollcall/dist/main.js
```

Open http://127.0.0.1:21480 and add your first endpoint. rollcall is now open to you alone, because it
listens on this machine only, and it forgets everything when you stop it. To keep the catalog, give it a
directory:

```sh
ROLLCALL_DATA_DIR=./data node node_modules/@marianmeres/rollcall/dist/main.js
```

### The same with Docker

Put a [version](https://github.com/marianmeres/rollcall/releases) in the place of `VERSION`. The catalog
is kept in the volume `rollcall-data`.

```sh
docker run --rm -p 127.0.0.1:21480:21489 -e ROLLCALL_AUTH=none \
	-v rollcall-data:/data ghcr.io/marianmeres/rollcall:VERSION
```

Then open http://127.0.0.1:21480. With `ROLLCALL_AUTH=none` everyone who reaches rollcall may do
everything, which is fine here: the port is open to this machine only.

### For a team

People sign in with a code that they get by mail, or with a password, and scripts with a token. A list of
your people in a file is enough for it. When your site has an [idgate](https://github.com/marianmeres/idgate)
already, rollcall uses that one. [Deploying rollcall](./docs/deploy.md) goes through it, from the first start
to the backups.

## Documents

| Document                                           | What is in it                                                                 |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| [Overview](./docs/diagrams/overview.png)           | One picture: who calls rollcall, what runs inside it, what goes out           |
| [Configuration](./docs/configuration.md)           | Every option and environment variable, people and groups, messages, themes    |
| [Deploying](./docs/deploy.md)                      | Docker Compose, the reverse proxy, backups and how to restore one, upgrades   |
| [Scripts and AI agents](./docs/agents.md)          | Ask before a deploy, report it, stop on a freeze, read the whole catalog      |
| [A skill to copy](./docs/skills/rollcall/SKILL.md) | With it your AI agent works in rollcall; the page above says how to set it up |
| [The contract](./docs/contract.md)                 | How a service takes part: its health endpoint, its reports, the kit for Node  |
| [The HTTP API](./docs/api.md)                      | Every route with an example, the errors, the rights, the actions of the log   |
| [Security](./docs/security.md)                     | The rules that rollcall keeps, and what they do not cover                     |

A running rollcall also has a page for agents about itself, at `/api/guide.md`.

## Security in short

- Without a sign-in configured, only the machine that rollcall runs on can reach it, unless you say
  otherwise.
- All people have the same rights. An agent has fewer: it cannot end a freeze or delete an endpoint.
- Everyone who signs in reads everything, and the log keeps every value. **Never put a secret into the
  catalog**: write where it is kept.
- A health check makes requests from inside your network, to any address that somebody with write access
  chooses. `ROLLCALL_PROBE_TARGETS=public` keeps it to public ones.
- rollcall never deploys, restarts or stops anything. A freeze is an answer to those who ask.

[The security notes](./docs/security.md) have the rest, with the known limits.

## Working on rollcall

[AGENTS.md](./AGENTS.md) is for people and for AI agents: the commands, the layout and the conventions.

## License

[MIT](LICENSE)
