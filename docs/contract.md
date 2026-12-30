# The contract

A service, a site or a job takes part in rollcall through two things. Both are optional, and
each works without the other:

- **a health endpoint** that rollcall reads;
- **reports** that the service or its deploy script sends to rollcall.

Neither may ever slow the service down or stop it. A service that runs on Node can use
[the kit](#the-kit-for-node), which does both. This page is for every other language, and for
shell scripts.

The commands use two variables. The token is that of an agent with `write` access; a person
creates it in rollcall.

```sh
export ROLLCALL_URL='https://rollcall.acme.example'
export ROLLCALL_TOKEN='<the token>'
```

`acme-demo-api` stands for the id of your endpoint in rollcall. Every other route is described
on the page that each rollcall writes about itself, at `$ROLLCALL_URL/api/guide.md`.

## The health endpoint

It answers a `GET` with status `200` and a JSON object:

```json
{
	"status": "ok",
	"id": "acme-demo-api",
	"version": "2.4.1",
	"commit": "a1b2c3d",
	"bootTime": "2026-12-23T13:11:00Z"
}
```

| Field      | Needed | Meaning                                                                     |
| ---------- | ------ | --------------------------------------------------------------------------- |
| `status`   | yes    | `ok` when the service is healthy, `error` when it is not                    |
| `id`       | no     | The id in rollcall. Another one is flagged: a wrong service answers there   |
| `version`  | no     | What is running. rollcall keeps it in the agents' metadata                  |
| `commit`   | no     | The same, as a commit                                                       |
| `bootTime` | no     | When the service started, in ISO 8601. rollcall keeps it like the other two |

The rules:

1. **It reports on the service itself, and not on other services.** It never calls another API or
   app: rollcall knows the dependencies, and finds out by itself which one is the cause.
   The service's own database is the exception. Ask it one cheap query, such as `select 1`, with a
   short time limit. A service that cannot reach its database does not work, and nothing else would
   show a wrong password or a used-up connection pool. Give the database an entry with a check too,
   and say that the service requires it. When both are down, the alert is about the database.
2. **It is public, so it holds no secrets.** rollcall sends no credentials with the request.
3. **When the service is not healthy, answer `503`** with `"status": "error"`. The check passes
   only on a 2xx status with `"status": "ok"`.
4. **`version`, `commit` and `bootTime` change only with a deploy or a restart.** A new value on
   a frozen endpoint, without an announced deploy, alerts people. When several processes answer
   at one address, each has a boot time of its own: leave it out, or use the time of the deploy.
5. **It answers fast.** A check gives up after 10 seconds unless it is set otherwise.

Then tell rollcall to read it, with the `json` check and `contract`:

```sh
curl -sS --fail-with-body -X PUT \
	-H "Authorization: Bearer $ROLLCALL_TOKEN" -H "Content-Type: application/json" \
	-d '{"adapter":"json","settings":{"contract":true,"url":"https://api.acme.example/health"}}' \
	"$ROLLCALL_URL/api/endpoints/acme-demo-api/check"
```

### A static site

A site with no server of its own ships the same content as a file, written when it is built.
The time of the build stands for the boot time:

```sh
printf '{"status":"ok","id":"%s","version":"%s","commit":"%s","bootTime":"%s"}\n' \
	acme-site 2.4.1 "$(git rev-parse --short HEAD)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
	> dist/health.json
```

Serve the file with `Cache-Control: no-cache`, so that a cache does not answer for the build
before. Set `url` of the check to the address of the file.

## The reports

A report that fails must not hold anything up. So each command below has a short time limit,
and `|| true` ignores its failure. The one exception is a deploy script that is meant to stop
on a freeze: see [the next section](#a-deploy-script-that-stops-on-a-freeze).

**1. Create or update the entry.** Only the fields you send change, so a script may repeat this
on every deploy. It comes first: the other reports are answered `404` until the entry exists.

```sh
curl -sS --max-time 3 -X PUT \
	-H "Authorization: Bearer $ROLLCALL_TOKEN" -H "Content-Type: application/json" \
	-d '{"name":"Acme demo API","url":"https://api.acme.example","kind":"api"}' \
	"$ROLLCALL_URL/api/endpoints/acme-demo-api" || true
```

**2. Announce a deploy**, before you touch anything. `version`, `commit` and `note` are optional.

```sh
curl -sS --max-time 3 \
	-H "Authorization: Bearer $ROLLCALL_TOKEN" -H "Content-Type: application/json" \
	-d '{"type":"deploy","version":"2.4.1","commit":"a1b2c3d"}' \
	"$ROLLCALL_URL/api/endpoints/acme-demo-api/events" || true
```

**3. Report a boot**, after the start. It is a fact, so it is always accepted. On a frozen
endpoint, without a deploy announced shortly before, it alerts people.

```sh
curl -sS --max-time 3 \
	-H "Authorization: Bearer $ROLLCALL_TOKEN" -H "Content-Type: application/json" \
	-d '{"type":"boot","version":"2.4.1","commit":"a1b2c3d"}' \
	"$ROLLCALL_URL/api/endpoints/acme-demo-api/events" || true
```

**4. Announce a shutdown**, before you stop the service.

```sh
curl -sS --max-time 3 \
	-H "Authorization: Bearer $ROLLCALL_TOKEN" -H "Content-Type: application/json" \
	-d '{"type":"shutdown","note":"moving to another host"}' \
	"$ROLLCALL_URL/api/endpoints/acme-demo-api/events" || true
```

A refusal is JSON with a code that stays the same and a message to read:

```json
{ "error": { "code": "unknown_endpoint", "message": "…", "details": null } }
```

## A deploy script that stops on a freeze

People freeze an endpoint when it must not be touched, for a demo for example. A deploy and a
shutdown of a frozen endpoint are answered `423`, with until when, for whom and why. rollcall
cannot stop a deploy, so the script has to stop itself. With `--fail-with-body`, `curl` fails on
such an answer and still prints it:

```sh
set -e
curl -sS --fail-with-body --max-time 10 \
	-H "Authorization: Bearer $ROLLCALL_TOKEN" -H "Content-Type: application/json" \
	-d '{"type":"deploy","version":"2.4.1","commit":"a1b2c3d"}' \
	"$ROLLCALL_URL/api/endpoints/acme-demo-api/events"
# deploy here: the script does not come this far on a frozen endpoint
```

An older `curl` has only `--fail`, which stops the script too but does not print the reason.

To ask without announcing anything, call the guard the same way. It answers `200` or `423`, and
it changes nothing:

```sh
curl -sS --fail-with-body --max-time 10 -H "Authorization: Bearer $ROLLCALL_TOKEN" \
	"$ROLLCALL_URL/api/endpoints/acme-demo-api/guard"
```

Both also stop the script when rollcall cannot be reached, or does not know the endpoint or the
token. To stop on a freeze only, look at the status:

```sh
answer=$(mktemp)
status=$(curl -sS --max-time 10 -o "$answer" -w '%{http_code}' \
	-H "Authorization: Bearer $ROLLCALL_TOKEN" -H "Content-Type: application/json" \
	-d '{"type":"deploy","version":"2.4.1","commit":"a1b2c3d"}' \
	"$ROLLCALL_URL/api/endpoints/acme-demo-api/events") || true
if [ "$status" = 423 ]; then
	cat "$answer" >&2
	exit 1
fi
```

**To go on all the same**, send the same event with a reason. It goes through, it is logged, and
people are alerted, so a script must never do this by itself:

```json
{ "type": "deploy", "version": "2.4.1", "override": "The demo itself needs this fix" }
```

## The kit, for Node

`@marianmeres/rollcall/kit` is the health answer and the reports as functions. It imports
nothing, not even the rest of the package, and uses only what Node has.

```ts
import { createReporter, healthResponse } from "@marianmeres/rollcall/kit";

const info = { id: "acme-demo-api", version: "2.4.1", commit: "a1b2c3d" };
const { ROLLCALL_URL: url = "", ROLLCALL_TOKEN: token } = process.env;
const rollcall = createReporter({ url, token, id: info.id });
export const health = () => healthResponse(info); // the handler of GET /health
rollcall.register({ name: "Acme demo API" }).then(() => rollcall.reportBoot(info));
```

`healthResponse` returns a `Response`, and `healthBody` the object alone, for a framework that
wants that. The boot time is the moment the kit was loaded, unless you give another one.

| Method                      | Sends                                                              |
| --------------------------- | ------------------------------------------------------------------ |
| `register(fields)`          | The entry: creates it, or changes the fields given                 |
| `setAgentMeta(values)`      | Keys of the agents' metadata; `null` removes one                   |
| `declareDependencies(list)` | What the service depends on, as `{ to, required }`: the whole list |
| `guard()`                   | Nothing. It asks whether the service may be touched                |
| `announceDeploy(info)`      | The event `deploy`                                                 |
| `reportBoot(info)`          | The event `boot`                                                   |
| `announceShutdown(info)`    | The event `shutdown`                                               |

Every method resolves within 3 seconds (`timeoutMs`) and none of them throws, so there is nothing
to catch and no need to wait. What came of it is in the result:

| Result                                     | Meaning                                              |
| ------------------------------------------ | ---------------------------------------------------- |
| `{ ok: true, status: 200, frozen: false }` | Accepted (`201` for a new entry). The guard: go on   |
| `{ ok: false, status: 423, frozen: true }` | Frozen: stop. `error.details` has until when and why |
| `{ ok: false, status: 0, frozen: false }`  | No answer, or too late                               |
| any other with `ok: false`                 | Refused. `error` has the code and the message        |

A deploy script written in Node stops on `frozen`:

```ts
const { frozen, error } = await rollcall.announceDeploy(info);
if (frozen) throw new Error(error?.message);
```
