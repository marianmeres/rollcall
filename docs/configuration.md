# Configuration

rollcall starts without any configuration: on the loopback address, open to whoever sits at that
machine, with the catalog in memory. Everything else is an option.

- [Where the settings come from](#where-the-settings-come-from)
- [Options](#options)
- [The other environment variables](#the-other-environment-variables)
- [The config module](#the-config-module)
- [People and password hashes](#people-and-password-hashes)
- [Without people](#without-people)
- [Messages through ntfy and by mail](#messages-through-ntfy-and-by-mail)
- [A check of your own](#a-check-of-your-own)
- [Themes, light and dark](#themes-light-and-dark)
- [From your own code](#from-your-own-code)

## Where the settings come from

The program is `dist/main.js`, which the Docker image runs too. It puts the options together from
two places:

1. **the environment**, for the secrets and for what differs from one host to another;
2. **[a config module](#the-config-module)**, for what a variable has no room for, such as the
   people. What is set there wins over the environment.

What neither of them sets has the default below. All of it is read once, when rollcall starts, so
a change needs a restart. A setting that cannot be used ends the start, with a message that begins
with its name.

A variable that is empty counts as not set. A yes or no is `true` or `false`; `yes`, `no`, `on`,
`off`, `1` and `0` work too, and any other word is refused.

The program does not read a `.env` file by itself. Docker Compose does, and so does Node when it
is asked to: `node --env-file=.env …/dist/main.js`.

## Options

| Option                 | Variable                                  | Default                       | What it is                                                                                                                             |
| ---------------------- | ----------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `dataDir`              | `ROLLCALL_DATA_DIR`                       | none: in memory               | The directory of the database and its backups. It is created when it is missing. The image sets `/data`                                |
| `db`                   |                                           | none                          | In place of `dataDir`, a SQLite driver of `@marianmeres/sqlkit` that your code has opened                                              |
| `instanceName`         | `ROLLCALL_NAME`                           | `rollcall`                    | What this instance is called, in the UI and in the documents for agents                                                                |
| `publicUrl`            | `PUBLIC_URL`                              | none                          | The address that people open, `http` or `https`. Signing in works only from there, and the links in messages lead there                |
| `mountPath`            | `MOUNT_PATH`                              | none                          | The path that rollcall is served below, such as `/rollcall`, without a slash at the end                                                |
| `trustProxy`           | `TRUST_PROXY`                             | `false`                       | Whether to believe the headers of a reverse proxy about the caller: [what the proxy has to send](./deploy.md#the-reverse-proxy)        |
| `users`                |                                           | none                          | [The people](#people-and-password-hashes): `{ login, passwordHash, name }`                                                             |
| `auth`                 | `ROLLCALL_AUTH`                           | `users`                       | `none` runs [without people](#without-people) on any address                                                                           |
| `sessionSecret`        | `SESSION_SECRET`                          | none                          | Signs the session cookies, at least 32 characters. Needed when there are people. A new one signs everyone out                          |
| `sessionTtlHours`      |                                           | `720`                         | How long a person stays signed in after the last visit: 30 days. The time is renewed once a day                                        |
| `kinds`                |                                           | `api`, `ui`, `app`, `host`    | The kinds that are suggested for an endpoint. Any other is accepted too                                                                |
| `lifecycleStates`      |                                           | `live`, `retiring`, `retired` | The list of `{ name, label, alertWhenDown, zombieWhenUp }`. It replaces the default one, which is in the [example](#the-config-module) |
| `notesTemplate`        |                                           | five headings                 | The headings that the notes of a new endpoint start from                                                                               |
| `adapters`             |                                           | none                          | [Checks of your own](#a-check-of-your-own), by name                                                                                    |
| `probe.intervalSec`    |                                           | `60`                          | How often an endpoint is checked, unless its check says otherwise, as for the next two                                                 |
| `probe.timeoutSec`     |                                           | `10`                          | How long a check may take                                                                                                              |
| `probe.downAfter`      |                                           | `3`                           | How many failures in a row mean that an endpoint is down                                                                               |
| `probe.concurrency`    |                                           | `8`                           | How many checks may run at once                                                                                                        |
| `probe.targets`        | `ROLLCALL_PROBE_TARGETS`                  | `any`                         | `public` refuses checks of loopback and private addresses: [which ones](./security.md#4-a-check-reaches-only-what-it-may)              |
| `probe.maxBodyBytes`   |                                           | `1048576`                     | How much of an answer a check reads. A longer one fails                                                                                |
| `probe.userAgent`      |                                           | `rollcall/<version>`          | The `User-Agent` that a check sends                                                                                                    |
| `alerts.settleSec`     |                                           | `60`                          | How long an endpoint has to be down before people are told, so that what fails together is told together                               |
| `alerts.ntfy`          | `NTFY_TOPIC`, `NTFY_SERVER`, `NTFY_TOKEN` | none                          | `{ topic, server, token }`: [messages through ntfy](#messages-through-ntfy-and-by-mail)                                                |
| `alerts.email`         | `MAIL_FROM`, `MAIL_TO` and `SMTP_…` below | none                          | `{ transport, from, to }`: [messages by mail](#messages-through-ntfy-and-by-mail)                                                      |
| `freeze.graceSec`      |                                           | `900`                         | How long after an announced deploy a boot, or a new version, of a frozen endpoint is no surprise                                       |
| `retention.sampleDays` |                                           | `30`                          | How long each result of a check is kept. The changes of state and the log are kept for good                                            |
| `backup`               |                                           | `{ everyHours: 24, keep: 7 }` | [Copies of the database](./deploy.md#backups) in `dataDir`, or `false` for none                                                        |
| `ui.refreshSec`        |                                           | `15`                          | How often an open page asks for news                                                                                                   |
| `ui.theme`             | `ROLLCALL_THEME`                          | `zinc`                        | [The colours of the web UI](#themes-light-and-dark), by name                                                                           |
| `ui.themeCss`          |                                           | none                          | CSS of your own after the theme                                                                                                        |
| `clientDir`            |                                           | the client in the package     | The directory of another build of the web UI                                                                                           |
| `logger`               |                                           | the console                   | An object with `debug`, `log`, `warn` and `error`                                                                                      |

## The other environment variables

These are read by the program only, and have no option.

| Variable                       | Default              | What it is                                                                           |
| ------------------------------ | -------------------- | ------------------------------------------------------------------------------------ |
| `HOST`                         | `127.0.0.1`          | The address to listen on. The image sets `0.0.0.0`                                   |
| `PORT`                         | `21480`              | The port. The image sets `21489`                                                     |
| `ROLLCALL_CONFIG`              | none                 | The path of [the config module](#the-config-module). A file that is named must exist |
| `SMTP_HOST`                    | none                 | The mail server, which turns mail on                                                 |
| `SMTP_PORT`                    | `587`                | Its port                                                                             |
| `SMTP_SECURE`                  | `true` on port 465   | Whether the connection starts with TLS                                               |
| `SMTP_USER`                    | none                 | The user, when the server wants one                                                  |
| `SMTP_PASS`                    | none                 | The password                                                                         |
| `SMTP_REPLY_TO`                | none                 | Where an answer to a message goes                                                    |
| `SMTP_EHLO_NAME`               | the name of the host | The name to greet the server with                                                    |
| `SMTP_SERVERNAME`              | `SMTP_HOST`          | The name to expect in the server's certificate                                       |
| `SMTP_TLS_REJECT_UNAUTHORIZED` | `true`               | `false` accepts any certificate. A last resort, it is not safe                       |
| `SMTP_CONNECTION_TIMEOUT_MS`   | the mail library's   | How long to wait for a connection                                                    |
| `SMTP_SOCKET_TIMEOUT_MS`       | the mail library's   | How long to wait for an answer                                                       |

A deployment with Docker Compose has four more, which only the compose file reads:

| Variable               | What it is                                                                       |
| ---------------------- | -------------------------------------------------------------------------------- |
| `APP_IMAGE`            | Where the image comes from, without a tag                                        |
| `APP_IMAGE_TAG`        | The version to run                                                               |
| `APP_PORT`             | The port on the host, `21489` by default, on `127.0.0.1` only                    |
| `COMPOSE_PROJECT_NAME` | The name of the compose project. A second instance on one host needs another one |

[`.env.example`](https://github.com/marianmeres/rollcall/blob/main/.env.example) has all of them
with a comment each.

## The config module

A JavaScript file whose default export is the options. `ROLLCALL_CONFIG` is its path, and a
relative one starts from the working directory. The repository has a longer
[example](https://github.com/marianmeres/rollcall/blob/main/examples/rollcall.config.js).

```js
/** @type {import("@marianmeres/rollcall").RollcallOptions} */
export default {
	users: [{ login: "jana@example.com", name: "Jana Nová", passwordHash: "scrypt$…" }],
	// the default ones
	lifecycleStates: [
		{ name: "live", label: "Live", alertWhenDown: true, zombieWhenUp: false },
		{
			name: "retiring",
			label: "Retiring",
			alertWhenDown: false,
			zombieWhenUp: false,
		},
		{ name: "retired", label: "Retired", alertWhenDown: false, zombieWhenUp: true },
	],
	probe: { targets: "public" },
};
```

It wins over the environment, one option at a time: `probe`, `alerts`, `freeze`, `retention` and
`ui` are merged with what the environment sets in them, and any other option replaces it.

The export may also be a function. It gets the options that the environment sets, and returns its
own. This one names the test instance after its address:

```js
export default (env) => ({
	instanceName: env.publicUrl?.includes("staging") ? "rollcall (staging)" : "rollcall",
});
```

Keep the secrets in the environment. The config module is code that runs with all the rights of
rollcall, so only those who may do that should be able to change the file.

## People and password hashes

The people are the list `users` in the config module. There is no screen to manage them.

| Field          | What it is                                                                         |
| -------------- | ---------------------------------------------------------------------------------- |
| `login`        | A username or an email address, without spaces. Upper and lower case do not matter |
| `passwordHash` | The hash that the command below prints. Never the password                         |
| `name`         | The name that is shown. Optional                                                   |

The command asks for a password, which it does not show, and prints the hash. Where it is depends
on how rollcall is installed:

```sh
# with Docker Compose, in the directory of the deployment
docker compose run --rm app node dist/cli/hash-password.js

# as an npm package
node node_modules/@marianmeres/rollcall/dist/cli/hash-password.js
```

It takes the password from standard input too, but not as an argument, where the history of the
shell would keep it. `SESSION_SECRET` is needed as soon as there are people;
`openssl rand -hex 32` makes one.

What follows from the list:

- All people have the same rights. For a program, create [an agent](./agents.md).
- An owner of an endpoint that is written like a login is shown by the person's name.
- Mail about an endpoint goes to those of its deploy owners that are email addresses. Somebody who
  signs in with a username gets it only when their address is written there as well.
- Who is taken out of the list is signed out with the restart. A new password alone signs nobody
  out: see [the limits](./security.md#known-limits).

## Without people

When there are no `users`, everyone who reaches rollcall is the person `local` and may do
everything. So it then starts only on a loopback address, and refuses any other `HOST` and a
`PUBLIC_URL` that is not on the same machine.

`ROLLCALL_AUTH=none` lifts that. Whoever reaches rollcall can then read and change everything, and
rollcall says so in a warning when it starts. Agents and their tokens work here too, so that the
log tells who did what.

## Messages through ntfy and by mail

rollcall tells people that an endpoint is down and that it is up again, that there is a freeze,
and that somebody went ahead in spite of one. Without a channel, the messages are only in the
output of the program. What a message says, and what it never says, is in
[the security notes](./security.md#8-a-message-says-little).

**ntfy** is on when there is a topic, and gets every message. On a public server whoever knows the
topic can read it, so take one that nobody guesses. `NTFY_SERVER` is `https://ntfy.sh` unless you
set another one, and `NTFY_TOKEN` is for a server that wants an access token. Without `NTFY_TOPIC`
these two are refused.

**Mail** is on when there is an `SMTP_HOST`, and then `MAIL_FROM` is needed. `MAIL_TO` holds the
addresses that get every message, separated by commas. The deploy owners of an endpoint get what
concerns it without being there, except for the notice of a freeze.

In the config module or in your own code, `alerts.email.transport` is any object with a method
`send`, as the package `@marianmeres/send-email` makes them.

Every message is in the log, with what became of it.

## A check of your own

`http`, `json` and `html` are built in. More of them are functions in `adapters`, by the name that
a check then uses. This one passes when the answer comes in time:

```js
export default {
	adapters: {
		fast: {
			label: "Fast enough",
			description: "Passes on a 2xx status that arrives in time.",
			fields: [
				{ key: "maxMs", label: "At most, in ms", type: "number", required: true },
			],
			validate: ({ maxMs }) => (Number(maxMs) > 0 ? null : "maxMs must be above 0"),
			async run({ endpoint, settings, probe }) {
				const { status, elapsedMs, error } = await probe(endpoint.url ?? "");
				const ok = status >= 200 && status < 300 && elapsedMs <= settings.maxMs;
				const message = error?.message ?? `HTTP ${status} in ${elapsedMs} ms`;
				return { ok, status, elapsedMs, message };
			},
		},
	},
};
```

| Part          | Needed | What it is                                                                                                                                                        |
| ------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run(ctx)`    | yes    | Makes the check. `ctx` has `endpoint` (`id` and `url`), `settings`, `timeoutMs`, `probe` and `now`                                                                |
| `label`       | no     | What the UI calls it. The name, when there is none                                                                                                                |
| `description` | no     | One or two sentences for the UI                                                                                                                                   |
| `fields`      | no     | The settings, from which the UI makes the form: `{ key, label, type, required, placeholder, help }`, where `type` is `text`, `number`, `boolean`, `list` or `map` |
| `validate`    | no     | Gets the settings before they are saved. It returns why they cannot be used, or `null`                                                                            |

`probe(url)` makes one `GET` request, and never throws. It answers with `ok`, `status`, `headers`,
`finalUrl`, `redirects`, `elapsedMs`, `text()` and, when no answer came, `error`. It keeps to the
rule for addresses, to the time limit and to the size limit. A `fetch` of your own does not.

`run` returns `{ ok }`, and may add `status`, `elapsedMs`, a short `message`, `declared` (keys and
texts for the agents' metadata) and `flags`. One that throws, or takes longer than the time limit,
has failed.

The names `http`, `json`, `html` and `none` are taken. When an adapter is removed from the
options, the checks that use it fail from then on.

## Themes, light and dark

Every colour of the web UI comes from the theme, and an instance chooses one by its name:
`ROLLCALL_THEME`, or `ui.theme` in the config module. Nothing is built again for it.

The themes are those of the package `@marianmeres/design-tokens`. This release comes with:

`amber-olive-safari`, `blue-orange`, `coral-amber`, `cyan-amber`, `cyan-fuchsia`, `cyan-ink`,
`cyan-red`, `cyan-slate`, `cyan-violet`, `disco`, `electric-lemonade`, `emerald-amber-forest`,
`emerald-pink`, `fuchsia-emerald`, `gray`, `hummingbird`, `indigo-amber`, `lime-fuchsia-neon`,
`mauve`, `mauve-lime-electric`, `mauve-teal`, `mint-graphite`, `mist`, `mist-indigo-fjord`,
`mist-violet-aurora`, `monokai-cyan`, `monokai-green`, `monokai-pink`, `nebula`, `night-candy`,
`old-glory`, `olive`, `olive-amber-safari`, `orange-pink-sunset`, `peacock`, `pink-emerald`,
`pink-teal`, `purple-yellow`, `rainbow`, `red-blue`, `red-cyan`, `red-sky`, `red-sky-slate`,
`rose-teal`, `sky-amber`, `slate-cyan`, `slate-teal-ocean`, `stone`, `stone-orange-earth`,
`stone-teal-oasis`, `taupe`, `taupe-olive-clay`, `taupe-rose-blush`, `teal-rose`, `velvet`,
`violet-lime`, `violet-rose-dusk`, `watermelon`, `zinc`.

An installation can have a newer version of that package, with more of them. Its own list is the
names of the files in `node_modules/@marianmeres/design-tokens/dist/css/`.

**Colours of your own** go into `ui.themeCss`, up to 100,000 bytes of CSS that comes after the
theme. Set the theme's variables, once for light and once for dark:

```js
export default {
	ui: {
		theme: "slate-teal-ocean",
		themeCss: `
			:root {
				--stuic-color-primary: #0b5fff;
				--stuic-color-primary-foreground: #ffffff;
			}
			:root.dark {
				--stuic-color-primary: #7aa7ff;
				--stuic-color-primary-foreground: #000000;
			}
		`,
	},
};
```

The names of the variables are in the stylesheet that an instance serves, at `/theme.css`.

**Light and dark** are for each person to choose, and not a setting. Every theme has both. The
switch in the header has light, dark and what the system says, which is what counts until somebody
chooses. The browser remembers the choice.

## From your own code

The package is a library too. `createRollcall` takes the options above and never reads the
environment:

```js
import { createRollcall, startServer } from "@marianmeres/rollcall";

const rollcall = await createRollcall({ dataDir: "./data", instanceName: "Acme" });
const server = await startServer(rollcall, { host: "127.0.0.1", port: 21480 });
console.log(server.url);

// later: lets the requests in progress finish, and closes the database
await server.close();
```

`port: 0` takes a free port, which is then `server.port`. An option that cannot be used throws a
`ConfigError`, whose `option` is its name.

`rollcall.app` answers a `Request` with a `Response`, for a server of your own. Then three things
are yours to do: call `rollcall.start()`, without which nothing is checked and nobody is told of
anything; call `rollcall.close()` at the end; and keep an instance without people away from others,
because only `startServer` refuses that.

A database that you pass as `db` is brought up to date and used, but never closed, and rollcall
makes no backups of it.
