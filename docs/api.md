# The HTTP API

One JSON API for everybody: the web UI uses nothing else. Every rollcall also writes a page about
itself, at `/api/guide.md`, with a `curl` command for each route and its own address in it. For a
deploy script or an AI agent, [the page for agents](./agents.md) is the shorter way in.

- [Requests and answers](#requests-and-answers)
- [Errors](#errors)
- [Signing in](#signing-in)
- [Who may do what](#who-may-do-what)
- [The routes](#the-routes): [the instance](#the-instance), [endpoints](#endpoints),
  [metadata](#metadata), [dependencies](#dependencies), [checks](#checks), [freezes](#freezes),
  [deploy scripts](#deploy-scripts), [reading everything](#reading-everything),
  [the log](#the-log), [export and import](#export-and-import), [agents](#agents)

## Requests and answers

- A path is below the address of the instance, with its mount path when it has one. A part in
  brackets, such as `[id]`, is a value, and it is URL-encoded.
- A body is a JSON object, sent as `application/json`. It has up to 64 KiB, unless a route says
  otherwise.
- An answer is JSON, except for the two documents whose path ends in `.md` and for the stylesheet.
- A time in an answer is in UTC, such as `2030-05-14T15:00:00.000Z`.
- In a write only the fields that are sent change, and `null` clears one. A field that does not
  exist is refused where an endpoint, a check, a freeze, an event or an import is written.
- A write that changes nothing is accepted and is not logged, so a script may repeat itself.
- When two write the same field, the last one wins. [The log](#the-log) has both values.

## Errors

Every error has the same shape. The code stays the same from one version to the next, and the
message is for people. `details` depends on the code, and is often `null`. For a value that is
refused it names the `field`.

```json
{
	"error": {
		"code": "bad_lifecycle",
		"message": "The lifecycle must be one of live, retiring, retired, or null",
		"details": { "field": "lifecycle", "allowed": ["live", "retiring", "retired"] }
	}
}
```

| Status | Codes                                                                                          | Meaning                                                                                                   |
| ------ | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `400`  | `bad_body`, `bad_request`                                                                      | The body is not a JSON object, or the request cannot be read                                              |
|        | `bad_value`, `value_too_long`, `unknown_field`                                                 | A value of the wrong type, one that is too long, a field that does not exist                              |
|        | `bad_id`, `bad_url`, `bad_link`, `bad_lifecycle`, `bad_tag`, `too_many_tags`, `notes_too_long` | A field of an endpoint                                                                                    |
|        | `bad_key`, `too_many_keys`                                                                     | A key of the metadata                                                                                     |
|        | `bad_dependency`, `self_dependency`                                                            | A dependency that is no id and no URL, or on the endpoint itself                                          |
|        | `unknown_adapter`, `bad_settings`                                                              | A check                                                                                                   |
|        | `bad_time`, `unknown_endpoint`                                                                 | A freeze: a time without an offset, an end before the start or in the past, an endpoint that is not there |
|        | `bad_name`, `bad_access`                                                                       | An agent                                                                                                  |
| `401`  | `unauthorized`                                                                                 | Nobody has signed in. `details.loginUrl` is where to                                                      |
|        | `unknown_token`                                                                                | The token is not right                                                                                    |
| `403`  | `no_access`                                                                                    | Somebody has signed in who is in none of the [groups](./configuration.md#groups) that may use rollcall    |
|        | `read_only`, `person_only`                                                                     | The agent may only read, or only a person may do this                                                     |
|        | `bad_origin`                                                                                   | The request does not come from a page of rollcall: [signing in as a person](#as-a-person)                 |
| `404`  | `not_found`                                                                                    | There is no such path                                                                                     |
|        | `unknown_endpoint`, `unknown_freeze`, `unknown_agent`                                          | There is none with this id                                                                                |
|        | `client_missing`                                                                               | The web UI is not built, and only the API is there                                                        |
| `405`  | `method_not_allowed`                                                                           | The path has other methods, which the header `Allow` names                                                |
| `409`  | `url_in_use`                                                                                   | Another endpoint has the URL of the new one. `details.existingId` is its id                               |
|        | `confirm_required`                                                                             | A person changes the agents' metadata without `confirm`                                                   |
|        | `freeze_ended`, `no_check`, `name_in_use`                                                      | The freeze is over, the endpoint has no check, an agent has or had the name or a person has it as an id   |
| `411`  | `length_required`                                                                              | The request does not say how long its body is                                                             |
| `413`  | `payload_too_large`                                                                            | The body is too long                                                                                      |
| `415`  | `unsupported_media_type`                                                                       | The body is not sent as `application/json`                                                                |
| `423`  | `frozen`                                                                                       | A freeze is in the way. `details` has until when and why: [the guard](#deploy-scripts)                    |
| `429`  | `rate_limited`                                                                                 | Too many attempts with a token that does not exist                                                        |
| `500`  | `internal`                                                                                     | It went wrong on the server, and only its log says why                                                    |
| `503`  | `identity_unavailable`                                                                         | The idgate that knows who you are does not answer. Try again in a moment                                  |

A few codes are only in the report on a list, never an answer by themselves: `missing_id` and
`id_in_use` where [several endpoints are created](#post-apiendpoints), `duplicate_id` and
`unknown_format` in [an import](#export-and-import).

## Signing in

### As an agent

Send the token in every request. A person creates it: see [the page for agents](./agents.md).

```sh
export ROLLCALL_URL='https://rollcall.acme.example'
export ROLLCALL_TOKEN='<the token>'

curl -sS -H "Authorization: Bearer $ROLLCALL_TOKEN" "$ROLLCALL_URL/api/endpoints"
```

### As a person

People sign in on a page of [idgate](https://github.com/marianmeres/idgate), which gives the browser a
session cookie. That page is a part of rollcall, at `/id/`, or [of the site](./configuration.md#as-a-part-of-a-site).
[`GET /api/boot`](#get-apiboot) says where it is. An answer of rollcall may renew the cookie.

Whoever has the cookie may change something only from rollcall's own pages. So every request but a `GET`
needs the header `Origin` too, with the origin of the public URL: the scheme and the host, without a path.
A browser sends it by itself.

This API has no route to sign in or out. idgate has them, below the address of its page:
[its API](https://github.com/marianmeres/idgate/blob/master/docs/api.md). A script needs none of this, because it has a token.

### Without a sign-in

An instance where [nobody signs in](./configuration.md#without-a-sign-in) takes every request without a
token for the person `local`, who may do everything.

## Who may do what

Each route below says what it needs. `write` stands for a person, or an agent with `write` access.

| Action                                                                                          | Person                | Agent, `write` | Agent, `read` |
| ----------------------------------------------------------------------------------------------- | --------------------- | -------------- | ------------- |
| Read anything, search, export                                                                   | yes                   | yes            | yes           |
| Create and change endpoints: fields, tags, owners, lifecycle, notes, links, check, dependencies | yes                   | yes            | no            |
| Change the people's metadata                                                                    | yes                   | no             | no            |
| Change the agents' metadata                                                                     | yes, after confirming | yes            | no            |
| Report a deploy, a boot or a shutdown                                                           | yes                   | yes            | no            |
| Run a check now, or test one                                                                    | yes                   | yes            | no            |
| Create a freeze, extend it, change its text                                                     | yes                   | yes            | no            |
| Make a freeze shorter or smaller, end it, cancel it                                             | yes                   | no             | no            |
| Override a freeze, with a reason                                                                | yes                   | yes            | no            |
| Delete an endpoint                                                                              | yes                   | no             | no            |
| Import a catalog                                                                                | yes                   | no             | no            |
| Create and revoke agents                                                                        | yes                   | no             | no            |

## The routes

Under each route is a request that works, and the answer to it. Many of the answers are shortened:
a list has one entry, and an object inside may lack some of its fields.

### The instance

#### `GET /health`

Needs nothing. Whether rollcall itself works, its version, and when it started. It is the same
[contract](./contract.md#the-health-endpoint) that rollcall expects of an endpoint: `503` with
`"status": "error"` when the database does not answer.

```http
GET /health
```

```json
{ "status": "ok", "version": "0.1.0", "bootTime": "2026-12-23T13:11:00.000Z" }
```

#### `GET /theme.css`

Needs nothing. The colours of the web UI, light and dark, as a stylesheet:
[themes](./configuration.md#themes-light-and-dark). It is the instance's theme, or the one that the
browser has in the cookie `options.themeCookie` of [`GET /api/boot`](#get-apiboot).

```http
GET /theme.css
```

#### `GET /manifest.json`

Needs nothing. What a browser needs to
[install the web UI as an app](./configuration.md#on-the-home-screen), as a
[web app manifest](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest): the
instance's name, the icons, and that it opens in a window of its own.

```http
GET /manifest.json
```

#### `GET /api/boot`

Needs nothing. Who you are, and what this instance has: its kinds, its lifecycle states and the
[actions of its log](#the-log).

- `auth` is `users`, or `open` for an instance without a sign-in, which has no `loginUrl` and no `logoutUrl`.
- `loginUrl` is the page to sign in at. It takes the address to come back to as the parameter `return`. A page
  sends a `POST` to `logoutUrl` to sign the person out.
- `actor.name` is the id of a person or the name of an agent, which is also what the rest of the API has as
  `createdBy`, `updatedBy` and so on. `people` has the names behind the ids. In it, `current` is `false` for
  somebody who is not in the list of people any more.
- Somebody who is not known gets the first four fields only. Who has signed in and may not use rollcall gets
  `refused` as well, with their `name` and `email`.
- `options.themes` are [the themes](./configuration.md#themes-light-and-dark) that a person can choose from,
  the instance's own first. `options.themeCookie` is the name of the cookie that keeps the choice.

```http
GET /api/boot
```

```json
{
	"instanceName": "rollcall",
	"auth": "users",
	"loginUrl": "https://rollcall.acme.example/id/",
	"logoutUrl": "https://rollcall.acme.example/id/api/logout",
	"actor": {
		"kind": "agent",
		"name": "deploy-bot",
		"displayName": null,
		"email": null,
		"access": "write"
	},
	"people": [
		{
			"id": "m-7k3q9x2a",
			"name": "Jana Nová",
			"email": "jana@example.com",
			"current": true
		}
	],
	"options": {
		"kinds": ["api", "ui", "app", "host"],
		"lifecycleStates": [
			{
				"name": "live",
				"label": "Live",
				"alertWhenDown": true,
				"zombieWhenUp": false
			}
		],
		"logActions": [
			{
				"action": "endpoint.created",
				"group": "Catalog",
				"label": "Endpoint created"
			}
		],
		"notesTemplate": ["Deploy", "Rollback"],
		"refreshSec": 15,
		"themes": ["zinc", "stone"],
		"themeCookie": "rollcall_theme_9f86d081",
		"version": "0.1.0"
	}
}
```

### Endpoints

#### `GET /api/endpoints`

Needs `read`. The whole catalog, by id, and how many endpoints ask for attention. Each one has all
that [one endpoint](#get-apiendpointsid) has but `breaks`, `stats` and `recentLog`.

```http
GET /api/endpoints
```

```json
{
	"items": [
		{
			"id": "acme-demo-api",
			"name": "Acme demo API",
			"lifecycle": "live",
			"health": { "state": "up" },
			"frozen": null
		}
	],
	"counts": {
		"down": 0,
		"impaired": 0,
		"zombie": 0,
		"notTriaged": 1,
		"noOwner": 0,
		"frozen": 0,
		"total": 2
	},
	"generatedAt": "2026-12-23T13:11:00.000Z"
}
```

#### `GET /api/endpoints/[id]`

Needs `read`. All that is known about one endpoint.

```http
GET /api/endpoints/acme-demo-api
```

```json
{
	"id": "acme-demo-api",
	"name": "Acme demo API",
	"url": "https://api.acme.example",
	"kind": "api",
	"lifecycle": "live",
	"folder": "acme",
	"tags": ["demo"],
	"appOwners": ["jana@example.com"],
	"deployOwners": ["ops@acme.example"],
	"hosting": "acme-host-1, Docker Compose",
	"links": [{ "label": "Repository", "url": "https://git.acme.example/demo-api" }],
	"notes": "# Deploy\n\n`make deploy`",
	"createdAt": "2026-12-01T09:00:00.000Z",
	"createdBy": "m-7k3q9x2a",
	"updatedAt": "2026-12-20T15:30:00.000Z",
	"updatedBy": "deploy-bot",
	"meta": {
		"region": {
			"value": "eu-1",
			"updatedAt": "2026-12-01T09:00:00.000Z",
			"updatedBy": "m-7k3q9x2a",
			"updatedByKind": "user"
		}
	},
	"agentMeta": {
		"runtime": {
			"value": "node 26",
			"updatedAt": "2026-12-23T13:11:00.000Z",
			"updatedBy": "deploy-bot",
			"updatedByKind": "agent"
		}
	},
	"ownerLinks": { "jana@example.com": "Jana Nová" },
	"dependsOn": [
		{
			"from": "acme-demo-api",
			"ref": "acme-db",
			"to": "acme-db",
			"required": true,
			"source": "user",
			"createdBy": "m-7k3q9x2a"
		}
	],
	"neededBy": [],
	"inCycle": false,
	"check": {
		"adapter": "http",
		"settings": {},
		"intervalSec": 60,
		"timeoutSec": 10,
		"downAfter": 3
	},
	"health": {
		"state": "up",
		"own": "up",
		"since": "2026-12-20T15:31:00.000Z",
		"rootCauses": [],
		"last": {
			"at": "2026-12-23T13:11:00.000Z",
			"ok": true,
			"status": 200,
			"ms": 42,
			"message": "HTTP 200"
		},
		"flags": []
	},
	"frozen": null,
	"flags": { "zombie": false, "notTriaged": false, "noOwner": false },
	"breaks": [],
	"stats": {
		"uptime": { "day": 1, "week": 0.998, "month": 0.999 },
		"responseTimes": [{ "at": "2026-12-23T13:11:00.000Z", "ms": 42, "ok": true }],
		"changes": [
			{
				"at": "2026-12-20T15:31:00.000Z",
				"from": "unknown",
				"to": "up",
				"message": "HTTP 200"
			}
		]
	},
	"recentLog": [
		{ "action": "endpoint.updated", "actor": "deploy-bot", "summary": "Changed …" }
	]
}
```

| Field                 | Meaning                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id` to `notes`       | What [was written](#put-apiendpointsid). What is not set is `null`, or an empty list                                                                     |
| `meta`, `agentMeta`   | [The two kinds of metadata](#metadata), each key with who set it last                                                                                    |
| `ownerLinks`          | The owners that are the email address of a person, with their name                                                                                       |
| `dependsOn`           | [What it depends on](#dependencies). `ref` is what was written, and `to` the id of the endpoint that it means, or `null` when that is not in the catalog |
| `neededBy`            | The same the other way: what depends on it                                                                                                               |
| `inCycle`             | Whether its dependencies lead back to it                                                                                                                 |
| `check`               | [How it is checked](#checks), or `null` when it is not                                                                                                   |
| `health.state`        | `up`, `down`, `impaired` (it is up, and something it requires is down), `unknown` (no result yet) or `none` (no check)                                   |
| `health.own`          | The same without what it requires, so never `impaired`                                                                                                   |
| `health.rootCauses`   | Of an endpoint that is down or impaired: the endpoints at the end of the chain that are the cause                                                        |
| `health.last`         | The newest result of its check                                                                                                                           |
| `health.flags`        | What that result noticed. `id_mismatch`: another service answers there                                                                                   |
| `frozen`              | `null`, or [until when and by which freezes](#deploy-scripts)                                                                                            |
| `flags`               | `zombie`: it is up, and its lifecycle says that it should not be. `notTriaged`: it has no lifecycle. `noOwner`: it has no owner of either kind           |
| `breaks`              | The ids of all that requires it, directly or through others                                                                                              |
| `stats.uptime`        | The share of the last 24 hours, 7 days and 30 days that it was up, from 0 to 1. `null` when nothing is known                                             |
| `stats.responseTimes` | Of the last 24 hours, the slowest answer in each 5 minutes                                                                                               |
| `stats.changes`       | The last 20 changes of its own state                                                                                                                     |
| `recentLog`           | The last 20 rows of [the log](#the-log) about it                                                                                                         |

#### `PUT /api/endpoints/[id]`

Needs `write`. Creates the endpoint (`201`) or changes it (`200`). All fields are optional, and an
id alone is enough. The body has up to 256 KiB.

A new endpoint with a URL gets a plain `http` check. It is refused with `url_in_use` when another
endpoint has the URL already, so that nothing is in the catalog twice.

```http
PUT /api/endpoints/acme-demo-api

{
	"name": "Acme demo API",
	"kind": "api",
	"lifecycle": "live",
	"tags": ["demo"],
	"deployOwners": ["ops@acme.example"]
}
```

```json
{
	"endpoint": { "id": "acme-demo-api", "name": "Acme demo API", "tags": ["demo"] },
	"created": false,
	"changed": ["name", "kind", "lifecycle", "tags", "deployOwners"]
}
```

| Field                       | What it takes                                                                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `id`, in the path           | 1 to 64 lower-case letters, digits, `.`, `_` and `-`, the first a letter or a digit. It never changes                               |
| `name`                      | Text                                                                                                                                |
| `url`                       | An `http` or `https` address                                                                                                        |
| `kind`                      | Any text. The kinds of the instance are suggestions                                                                                 |
| `lifecycle`                 | One of the instance's states, by default `live`, `retiring` and `retired`. Without one the endpoint is checked, and never alerts    |
| `folder`                    | Text: the one thing it belongs to, such as a client or a project. `acme/shop` is in `acme`. Extra spaces and `/` are left out       |
| `tags`                      | Up to 20 texts of 1 to 40 characters. They are kept in lower case                                                                   |
| `appOwners`, `deployOwners` | Lists of texts: who decides whether it should exist, and who can repair it. A deploy owner that is an email address gets the alerts |
| `hosting`                   | Text: where it runs and how it gets there                                                                                           |
| `links`                     | A list of `{ "label", "url" }`. The URL is `http`, `https` or `mailto`                                                              |
| `notes`                     | Markdown, up to 100,000 characters. Say where a secret is kept, and never what it is                                                |

A list replaces the one that is there. The metadata, the check and the dependencies have routes of
their own.

#### `POST /api/endpoints`

Needs `write`. Creates several endpoints. An item is a `line`, which is a URL, a host or a name, or
the fields of an endpoint, or both. The id is made from the URL or the name, unless the item has an
`id`. `defaults` holds the fields of all that leave them out. With `"dryRun": true` it only
reports.

```http
POST /api/endpoints

{
	"items": [
		{ "line": "https://www.acme.example/shop" },
		{ "line": "Billing worker", "tags": ["worker"] }
	],
	"defaults": { "folder": "acme" },
	"dryRun": false
}
```

```json
{
	"items": [
		{
			"id": "acme-example-shop",
			"result": "created",
			"endpoint": { "id": "acme-example-shop", "folder": "acme" },
			"error": null
		}
	]
}
```

The report has an entry for each item, in the same order. `result` is `created`, `exists` (the id is
taken), `duplicate_url` or `invalid`. One item that is refused does not stop the others, so look at
the results: the status is `200` all the same.

#### `DELETE /api/endpoints/[id]`

Needs a person. Deletes the endpoint with its check, its metadata and its own dependencies, and
takes it out of every freeze. What others depend on stays written there, and the log keeps its rows.

```http
DELETE /api/endpoints/acme-demo-api
```

```json
{ "deleted": true }
```

#### `GET /api/tags`

Needs `read`. Every tag, the most used first.

```http
GET /api/tags
```

```json
{ "items": [{ "tag": "demo", "count": 3 }] }
```

### Metadata

An endpoint has two sets of free keys and values. `meta` is the people's, and `agentMeta` the
agents'. A key is 1 to 64 letters, digits, `.`, `_` and `-`, a value is text of up to 4000
characters, and each set has up to 100 keys. The keys that are not sent stay, and `null` removes
one. The answer names those that changed.

Three keys of the agents' metadata have a meaning, and the UI shows them: `version`, `commit` and
`bootTime`. The [events](#deploy-scripts) and the `json` check write them.

#### `PUT /api/endpoints/[id]/meta`

Needs a person.

```http
PUT /api/endpoints/acme-demo-api/meta

{ "values": { "region": "eu-1", "contract": null } }
```

```json
{ "changed": ["region"] }
```

#### `PUT /api/endpoints/[id]/agent-meta`

Needs `write`. A person has to send `"confirm": true` as well, because agents may write over the
change.

```http
PUT /api/endpoints/acme-demo-api/agent-meta

{ "values": { "runtime": "node 26", "logs": "docker compose logs app" } }
```

```json
{ "changed": ["runtime", "logs"] }
```

### Dependencies

A dependency names what the endpoint needs, by its id or by its URL, which need not be in the
catalog. It is `required` unless it says otherwise. Only the required ones count for the health and
for freezes.

#### `PUT /api/endpoints/[id]/dependencies`

Needs `write`. Declares the whole list. That of an agent replaces what agents have added, and that
of a person what people have added. The dependencies of the other kind stay.

```http
PUT /api/endpoints/acme-demo-api/dependencies

{
	"dependencies": [
		{ "to": "acme-db" },
		{ "to": "https://cache.acme.example", "required": false }
	]
}
```

```json
{ "added": ["https://cache.acme.example"], "removed": [] }
```

#### `PUT /api/endpoints/[id]/dependencies/[to]`

Needs `write`. Adds one dependency, or changes whether it is required. `[to]` is the id or the URL,
URL-encoded.

```http
PUT /api/endpoints/acme-demo-api/dependencies/https%3A%2F%2Fmail.acme.example

{ "required": false }
```

```json
{
	"edge": {
		"from": "acme-demo-api",
		"to": "https://mail.acme.example",
		"required": false,
		"source": "agent",
		"createdBy": "deploy-bot",
		"createdAt": "2026-12-23T13:11:00.000Z"
	}
}
```

#### `DELETE /api/endpoints/[id]/dependencies/[to]`

Needs `write`. Removes one dependency, whoever added it.

```http
DELETE /api/endpoints/acme-demo-api/dependencies/acme-db
```

```json
{ "removed": true }
```

### Checks

An endpoint has one check or none. A check is an adapter, its settings and three timings. One that
is left out follows [the options of the instance](./configuration.md#options).

| Timing        | Range       | What it is                                                     |
| ------------- | ----------- | -------------------------------------------------------------- |
| `intervalSec` | 10 to 86400 | How often it runs                                              |
| `timeoutSec`  | 1 to 60     | How long it may take. Shorter than the interval                |
| `downAfter`   | 1 to 10     | How many failures in a row mean "down". One success means "up" |

| Adapter | Passes                                                                        | Settings, all optional                                                                                                                                                                                                                            |
| ------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http`  | on a 2xx status                                                               | `expectStatus`: other statuses that pass, such as `[401]`                                                                                                                                                                                         |
| `json`  | on a 2xx status with a JSON body                                              | `path` and `equals`: the text that has to be at a path such as `db.status`. `read`: what goes into the agents' metadata, as an object of keys and paths. `contract`: whether the answer follows [the contract](./contract.md#the-health-endpoint) |
| `html`  | on a 2xx status, when the page that the server sends has an element or a text | `selector`: a CSS selector that has to match. `contains`: a text that has to be in what it matches, or in the page. One of the two is needed                                                                                                      |
| `grpc`  | when a gRPC server says that it is `SERVING`                                  | `target`: its host and port, such as `grpc.example.com:50051`. `service`: the name of one service on it, instead of the whole server                                                                                                              |

The first three take `url`, for a check of another address than the endpoint's own. Without a `target`,
`grpc` takes the host and port of the endpoint's URL, `http` or `https`, which then has to name the port.

`grpc` uses the [standard protocol](https://grpc.io/docs/guides/health-checking/),
`grpc.health.v1.Health/Check`, always without TLS, and `message` has what came back: the status, such as
`SERVING`, or the error of gRPC, such as `UNIMPLEMENTED` from a server that has no health service. Some
servers do not look at `service`, and answer the same to a name that they do not have.

#### `GET /api/adapters`

Needs `read`. The adapters of this instance, also [its own](./configuration.md#a-check-of-your-own),
the default timings, and whether a check may reach `any` address or only `public` ones.

```http
GET /api/adapters
```

```json
{
	"items": [
		{
			"name": "http",
			"label": "HTTP status",
			"description": "Passes on a 2xx status, or on another one you list.",
			"fields": [
				{
					"key": "url",
					"label": "URL",
					"type": "text",
					"placeholder": "https://",
					"help": "The endpoint's own URL when empty."
				}
			]
		}
	],
	"defaults": { "intervalSec": 60, "timeoutSec": 10, "downAfter": 3 },
	"targets": "any"
}
```

#### `PUT /api/endpoints/[id]/check`

Needs `write`. Sets the check, in place of the one that is there.

```http
PUT /api/endpoints/acme-demo-api/check

{
	"adapter": "json",
	"settings": { "url": "https://api.acme.example/health", "contract": true },
	"intervalSec": 30,
	"timeoutSec": 5
}
```

```json
{
	"check": {
		"adapter": "json",
		"settings": { "url": "https://api.acme.example/health", "contract": true },
		"intervalSec": 30,
		"timeoutSec": 5,
		"downAfter": 3
	}
}
```

#### `DELETE /api/endpoints/[id]/check`

Needs `write`. Removes the check, so that the endpoint is not monitored.

```http
DELETE /api/endpoints/acme-demo-api/check
```

```json
{ "removed": true }
```

#### `POST /api/endpoints/[id]/check/test`

Needs `write`. Runs a check once without saving it. The body is that of
[a check](#put-apiendpointsidcheck). `declared` is what it would put into the agents' metadata.

```http
POST /api/endpoints/acme-demo-api/check/test

{ "adapter": "json", "settings": { "path": "db.status", "equals": "ok" } }
```

```json
{
	"result": {
		"ok": false,
		"status": null,
		"elapsedMs": 12,
		"message": "network error (ECONNREFUSED)",
		"flags": [],
		"declared": {}
	}
}
```

#### `POST /api/endpoints/[id]/check-now`

Needs `write`. Runs the check that is saved, at once. It counts like a scheduled run. `state` is
what the endpoint's own state is after it.

```http
POST /api/endpoints/acme-demo-api/check-now
```

```json
{
	"result": {
		"ok": false,
		"status": 503,
		"elapsedMs": 40,
		"message": "HTTP 503",
		"flags": [],
		"declared": {}
	},
	"state": {
		"state": "unknown",
		"since": "2026-12-23T13:11:00.000Z",
		"fails": 1,
		"last": {
			"at": "2026-12-23T13:11:00.000Z",
			"ok": false,
			"status": 503,
			"ms": 40,
			"message": "HTTP 503"
		},
		"flags": [],
		"nextAt": "2026-12-23T13:12:00.000Z"
	}
}
```

### Freezes

A freeze says that endpoints must not be touched for a while. It also protects everything that they
require, directly or through others, as the dependencies are at the moment. What it then does to a
deploy is under [deploy scripts](#deploy-scripts).

#### `GET /api/freezes`

Needs `read`. The running and the upcoming ones, and the last 50 that are over. `protects` is what a
freeze covers besides its own endpoints.

```http
GET /api/freezes
```

```json
{
	"running": [],
	"upcoming": [
		{
			"id": "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20",
			"endpoints": ["acme-demo-api"],
			"from": "2030-05-14T06:00:00.000Z",
			"to": "2030-05-14T15:00:00.000Z",
			"forWhom": "Jana (sales)",
			"reason": "client demo",
			"createdAt": "2026-12-23T13:11:00.000Z",
			"createdBy": "m-7k3q9x2a",
			"createdByKind": "user",
			"endedAt": null,
			"endedBy": null,
			"protects": ["acme-db"]
		}
	],
	"past": []
}
```

#### `POST /api/freezes`

Needs `write`. Creates a freeze (`201`). `endpoints` and `to` are needed. Without `from` it starts
now. A time has an offset or a `Z`. `forWhom` has up to 200 characters and `reason` up to 1000.

```http
POST /api/freezes

{
	"endpoints": ["acme-demo-api"],
	"from": "2030-05-14T08:00:00+02:00",
	"to": "2030-05-14T17:00:00+02:00",
	"forWhom": "Jana (sales)",
	"reason": "client demo"
}
```

```json
{
	"freeze": {
		"id": "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20",
		"endpoints": ["acme-demo-api"],
		"from": "2030-05-14T06:00:00.000Z",
		"to": "2030-05-14T15:00:00.000Z"
	}
}
```

#### `PATCH /api/freezes/[id]`

Needs `write`. Changes the fields that are sent. `endpoints` is the whole new list. What makes the
freeze smaller needs a person: an earlier end, a later start, an endpoint fewer. One that is over
cannot be changed.

```http
PATCH /api/freezes/019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20

{ "to": "2030-05-14T19:00:00+02:00" }
```

```json
{
	"freeze": {
		"id": "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20",
		"endpoints": ["acme-demo-api"],
		"to": "2030-05-14T17:00:00.000Z"
	}
}
```

#### `POST /api/freezes/[id]/end`

Needs a person. Ends the freeze now, or cancels one that has not started.

```http
POST /api/freezes/019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20/end
```

```json
{
	"freeze": {
		"id": "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20",
		"endedAt": "2026-12-23T13:11:00.000Z",
		"endedBy": "m-7k3q9x2a"
	}
}
```

### Deploy scripts

[The page for agents](./agents.md) has a whole script. These are the two routes that it uses.

#### `GET /api/endpoints/[id]/guard`

Needs `read`. "May I touch this?" It changes nothing and is not logged.

```http
GET /api/endpoints/acme-demo-api/guard
```

```json
{ "frozen": false }
```

On a frozen endpoint it answers `423`:

```json
{
	"error": {
		"code": "frozen",
		"message": "acme-db is frozen through acme-demo-api until 2030-05-14T15:00:00Z for Jana (sales): client demo",
		"details": {
			"until": "2030-05-14T15:00:00.000Z",
			"by": [
				{
					"freezeId": "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20",
					"until": "2030-05-14T15:00:00.000Z",
					"forWhom": "Jana (sales)",
					"reason": "client demo",
					"via": "acme-demo-api"
				}
			]
		}
	}
}
```

`details` is the same as `frozen` of an endpoint: until when, and each freeze that covers it. `via`
is the endpoint of the freeze that requires this one, or `null` when the freeze names this one
itself.

#### `POST /api/endpoints/[id]/events`

Needs `write`. Reports what a script is about to do, or what has just happened.

```http
POST /api/endpoints/acme-demo-api/events

{ "type": "deploy", "version": "2.4.1", "commit": "a1b2c3d", "note": "new checkout" }
```

```json
{ "accepted": true, "frozen": false, "override": false, "violation": false }
```

| `type`     | When to send it | On a frozen endpoint                                                                                                       |
| ---------- | --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `deploy`   | before a deploy | `423`, as for the guard                                                                                                    |
| `shutdown` | before a stop   | `423`                                                                                                                      |
| `boot`     | after the start | accepted, because it is a fact. Without a deploy that was announced in the last 15 minutes it is a `violation`, and alerts |

`version`, `commit` and `note` are optional, and a note has up to 500 characters. An accepted
`deploy` or `boot` puts the version and the commit into the agents' metadata, and a `boot` also the
time.

With `"override": "<the reason>"` a `deploy` or a `shutdown` goes through on a frozen endpoint. It is
logged, and people are alerted.

### Reading everything

#### `GET /api/snapshot`

Needs `read`. The catalog in one read: what is frozen now, every endpoint as in
[the list](#get-apiendpoints), and the running and upcoming freezes.

```http
GET /api/snapshot
```

```json
{
	"rollcall": {
		"instance": "rollcall",
		"generatedAt": "2026-12-23T13:11:00.000Z",
		"version": "0.1.0"
	},
	"frozenNow": [],
	"counts": { "down": 0, "frozen": 0, "total": 2 },
	"endpoints": [{ "id": "acme-demo-api" }],
	"freezes": { "running": [], "upcoming": [] }
}
```

#### `GET /api/snapshot.md`

Needs `read`. The same as one markdown document. It starts with what is frozen now, then what needs
attention, then a section for each endpoint.

```http
GET /api/snapshot.md
```

#### `GET /api/guide.md`

Needs `read`. The page for agents that this instance writes: how to sign in, the rules, and every
route with a command.

```http
GET /api/guide.md
```

#### `GET /api/search`

Needs `read`. One search over the endpoints, the freezes that are not over, the agents and the log.

```http
GET /api/search?q=acme+demo&limit=10
```

```json
{
	"q": "acme demo",
	"endpoints": [
		{
			"id": "acme-demo-api",
			"name": "Acme demo API",
			"url": "https://api.acme.example",
			"health": { "state": "up" },
			"frozen": null
		}
	],
	"freezes": [],
	"agents": [],
	"log": []
}
```

All the words of `q` have to match, each as the beginning of a word, and when nothing is found that
way, a word may have a typo. The log is searched for `q` as it is written. `limit` is the most hits
in each group: 1 to 50, by default 20. The log never has more than 10.

### The log

#### `GET /api/log`

Needs `read`. What has changed and happened, newest first. No route changes or deletes a row.

```http
GET /api/log?endpoint=acme-demo-api&action=endpoint.&limit=20
```

```json
{
	"items": [
		{
			"id": "019b7ca9-8c88-79f9-902c-132ad2c6e578",
			"at": "2026-12-23T13:11:00.000Z",
			"actorKind": "user",
			"actor": "m-7k3q9x2a",
			"actorName": "Jana Nová",
			"source": "ui",
			"action": "endpoint.created",
			"endpointId": "acme-demo-api",
			"summary": "Created acme-demo-api",
			"data": { "name": "Acme demo API" }
		}
	],
	"nextBefore": null
}
```

| Parameter  | Finds                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------- |
| `actor`    | what one person or agent did, by the exact name or the id                                |
| `action`   | an action of the list below. The beginning is enough: `freeze.`                          |
| `group`    | the actions of one group                                                                 |
| `endpoint` | what is about one endpoint, by its id                                                    |
| `q`        | a text in the summary, the actor, the action or the endpoint                             |
| `limit`    | so many rows: 1 to 200, by default 50                                                    |
| `before`   | the next page: `nextBefore` of the last one, which is `null` when there are no more rows |

`actorKind` is `user`, `agent` or `system`, which is rollcall itself. `actor` is the id of a person or the
name of an agent, and `actorName` is what to call them today. `source` is `ui`, `api` or
`system`. `data` depends on the action, and for a change it has the values before and after.

| Action                | Group    | What happened                                                         |
| --------------------- | -------- | --------------------------------------------------------------------- |
| `endpoint.created`    | Catalog  | An endpoint was created                                               |
| `endpoint.updated`    | Catalog  | Fields of it were changed                                             |
| `endpoint.deleted`    | Catalog  | It was deleted. `data` is the whole endpoint                          |
| `meta.set`            | Catalog  | The people's metadata was changed                                     |
| `agentmeta.set`       | Catalog  | The agents' metadata was changed                                      |
| `dependency.added`    | Catalog  | One dependency was added                                              |
| `dependency.updated`  | Catalog  | It became required or optional                                        |
| `dependency.removed`  | Catalog  | It was removed                                                        |
| `dependency.declared` | Catalog  | A whole list of dependencies was declared                             |
| `check.set`           | Catalog  | A check was set or changed                                            |
| `check.removed`       | Catalog  | It was removed                                                        |
| `health.changed`      | Health   | An endpoint went up or down, by its own check                         |
| `incident.opened`     | Health   | An endpoint that is down became an alert                              |
| `incident.closed`     | Health   | The alert is over                                                     |
| `check.run`           | Health   | Somebody ran a check at once                                          |
| `check.tested`        | Health   | Somebody tested one without saving it                                 |
| `script.deploy`       | Scripts  | A deploy was announced                                                |
| `script.boot`         | Scripts  | A start was reported                                                  |
| `script.shutdown`     | Scripts  | A stop was announced                                                  |
| `script.refused`      | Scripts  | A freeze was in the way of one of them                                |
| `script.override`     | Scripts  | It went ahead all the same, with a reason                             |
| `script.violation`    | Scripts  | A frozen endpoint was started or changed, and nobody had announced it |
| `freeze.created`      | Freezes  | A freeze was created                                                  |
| `freeze.updated`      | Freezes  | It was changed                                                        |
| `freeze.ended`        | Freezes  | A person ended or cancelled it. One that runs to its end has no row   |
| `message.sent`        | Messages | A message went out through a channel                                  |
| `message.failed`      | Messages | It did not, and why                                                   |
| `auth.code_requested` | Access   | Somebody asked for a code to sign in with                             |
| `auth.login`          | Access   | A person signed in                                                    |
| `auth.login_failed`   | Access   | Somebody tried to                                                     |
| `auth.logout`         | Access   | A person signed out                                                   |
| `agent.created`       | Access   | An agent was created                                                  |
| `agent.revoked`       | Access   | It was revoked                                                        |
| `transfer.export`     | Transfer | The catalog was exported                                              |
| `transfer.import`     | Transfer | A document was imported                                               |
| `backup.failed`       | Upkeep   | A copy of the database could not be written                           |

Reading is not logged, except for the export. A single result of a check is not a row either:
[one endpoint](#get-apiendpointsid) has the newest ones. The four actions about signing in are there only when
people sign in at rollcall itself: the idgate of a site has a log of its own.

### Export and import

#### `GET /api/export`

Needs `read`. The catalog as one document: the endpoints with their metadata, checks and
dependencies, and the running and upcoming freezes. It has no results of checks, no log, no agents
and no people. This read is logged.

```http
GET /api/export
```

```json
{
	"rollcall": {
		"format": 1,
		"exportedAt": "2026-12-23T13:11:00.000Z",
		"instance": "rollcall"
	},
	"endpoints": [
		{
			"id": "acme-demo-api",
			"name": "Acme demo API",
			"meta": { "region": "eu-1" },
			"agentMeta": { "runtime": "node 26" },
			"check": {
				"adapter": "http",
				"settings": {},
				"intervalSec": null,
				"timeoutSec": null,
				"downAfter": null
			},
			"dependsOn": [{ "to": "acme-db", "required": true, "source": "user" }]
		}
	],
	"freezes": [
		{
			"id": "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20",
			"endpoints": ["acme-demo-api"],
			"from": "2030-05-14T06:00:00.000Z",
			"to": "2030-05-14T15:00:00.000Z",
			"forWhom": "Jana (sales)",
			"reason": "client demo"
		}
	]
}
```

#### `POST /api/import`

Needs a person. Applies such a document, of up to 5 MiB. It creates endpoints and changes them by
their id, with the fields that are in the document, and it never deletes anything. A freeze is
created unless one with its id is there, or it is over.

All of it is applied or nothing: when a part is refused, `applied` is `false` and `problems` names
every such part. With `"dryRun": true` it only reports what it would do.

```http
POST /api/import

{
	"document": {
		"rollcall": { "format": 1 },
		"endpoints": [
			{ "id": "acme-demo-api", "lifecycle": "live", "meta": { "region": "eu-1" } }
		]
	},
	"dryRun": true
}
```

```json
{
	"dryRun": true,
	"applied": false,
	"endpoints": { "created": 0, "updated": 1, "unchanged": 0 },
	"checks": 0,
	"dependencies": 0,
	"freezes": 0,
	"problems": []
}
```

A problem has the `path` of what is refused, such as `endpoints[3].lifecycle`, and the `code`, the
`message` and the `details` of an error.

### Agents

#### `GET /api/agents`

Needs `read`. Every agent, also the revoked ones, without the tokens. `tokenHint` is how a token
begins.

```http
GET /api/agents
```

```json
{
	"items": [
		{
			"id": "019b5a3c-7d10-7c4e-9a51-3f2b8c6d7e80",
			"name": "ci-bot",
			"access": "write",
			"tokenHint": "idg_wfdn",
			"createdAt": "2026-12-01T09:00:00.000Z",
			"createdBy": "m-7k3q9x2a",
			"revokedAt": null,
			"revokedBy": null,
			"lastSeenAt": "2026-12-23T13:11:00.000Z"
		}
	]
}
```

#### `POST /api/agents`

Needs a person. Creates an agent (`201`). The name is 1 to 64 lower-case letters, digits, `.`, `_`
and `-`. One that an agent has or had is refused, and so is the id of a person. `access` is `read` or `write`. **No other
answer has the token**: rollcall keeps only its hash.

```http
POST /api/agents

{ "name": "deploy-bot", "access": "write" }
```

```json
{
	"agent": {
		"id": "019b7ca9-8c88-7835-96b4-d323521d90b8",
		"name": "deploy-bot",
		"access": "write"
	},
	"token": "idg_…"
}
```

#### `POST /api/agents/[id]/revoke`

Needs a person. The token stops working at once, and for good.

```http
POST /api/agents/019b5a3c-7d10-7c4e-9a51-3f2b8c6d7e80/revoke
```

```json
{
	"agent": {
		"id": "019b5a3c-7d10-7c4e-9a51-3f2b8c6d7e80",
		"name": "ci-bot",
		"revokedAt": "2026-12-23T13:11:00.000Z",
		"revokedBy": "m-7k3q9x2a"
	}
}
```
