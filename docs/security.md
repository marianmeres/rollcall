# Security

rollcall is made for a team whose members trust each other. Everyone who signs in reads everything,
and all people have the same rights. What it protects is the catalog from everybody else, a freeze from
the scripts, and your network from the checks.

These are the ten rules that every version keeps, each with how it is done, and then
[what they do not cover](#known-limits).

## 1. A secret is not stored in readable form

A password is only in the options, as a scrypt hash (N 32768, r 8, p 1) with a salt of its own. An
agent's token is only in the database, as a SHA-256 hash: it is random and long, so nobody can guess it
from the hash. It is shown once, when the agent is created. After that the API has only its first seven
characters, by which you can recognize it.

## 2. Every route needs somebody who is known

The exceptions are `/health`, `/theme.css`, the files of the web UI, signing in and out, and
`/api/boot`, which tells somebody unknown only the name of the instance and whether there are people to
sign in. A route can only be added together with what it needs, and a test walks through all of them.

Without people everyone is the person `local`. rollcall then starts only on a loopback address, unless
`ROLLCALL_AUTH=none` says that this is wanted.

## 3. An agent has fewer rights than a person

[The table](./api.md#who-may-do-what) holds for every route. An agent never ends or shortens a freeze,
deletes an endpoint, imports, manages agents or writes the people's metadata. One with `read` access
changes nothing at all.

## 4. A check reaches only what it may

A check makes requests from inside your network, so it has a rule for addresses:

| Address                                                                               | `any`, the default | `public` |
| ------------------------------------------------------------------------------------- | ------------------ | -------- |
| Public                                                                                | yes                | yes      |
| Loopback: `127.0.0.0/8`, `::1`                                                        | yes                | no       |
| Private: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `fc00::/7` | yes                | no       |
| Link-local: `169.254.0.0/16`, `fe80::/10`, where cloud hosts serve their credentials  | no                 | no       |
| Unspecified, multicast and broadcast                                                  | no                 | no       |

`ROLLCALL_PROBE_TARGETS` chooses the column. Only `http` and `https` are allowed. When a name has
several addresses, all of them have to pass. The rule is applied again to each redirect. Every request
has a time limit, and no more than 1 MB of an answer is read.

## 5. What somebody wrote is shown as text

Notes are markdown, and HTML in them is shown as text. A link opens only `http`, `https` or `mailto`. A
picture becomes a link, so that nothing is loaded from elsewhere. Metadata, names and reasons are always
plain text, also in the snapshot for agents, where nothing that somebody wrote can look like a heading of
the document.

## 6. A change comes from rollcall's own pages

With the session cookie, every request but a `GET` has to carry the `Origin` of the public URL. A page of
another site cannot do that. The cookie is `HttpOnly` and `SameSite=Lax`, and `Secure` when the public URL
is `https`. A request with an agent's token has no cookie to misuse, so it needs no `Origin`.

## 7. Signing in is limited

There are 5 attempts for each login and 10 for each address, which come back over 5 minutes. Tokens that
do not exist are counted for each address too. Behind a proxy this needs
[`TRUST_PROXY` and the right headers](./deploy.md#the-reverse-proxy). A password and the signature of a
session are compared in constant time, and a token is found by its hash. A login that does not exist takes
as long as one that does. A wrong login or password is in the log.

## 8. A message says little

ntfy and mail go through other people's servers. So a message has the name and the id of the endpoint,
what happened and who did it, which endpoints are affected, for whom and until when it is frozen, and a
link to rollcall. It never has the URL of an endpoint, notes, metadata, the answer to a check, or the
reason of a freeze or of an override: whoever wants to know follows the link and signs in.

The topic of ntfy is as good as a password on a public server. rollcall leaves it out of its errors and
of the log.

## 9. The log cannot be changed

No route changes or deletes a row, not for people either. The log has every value before and after a
change, and deleting an endpoint keeps its rows. **So a secret that was written into a field by mistake
stays in the log and in the backups.** Take it out of the field, and then replace the secret itself.

## 10. The web UI runs only its own scripts

The page comes with a content security policy: scripts only from rollcall, none inside the page, requests
only to rollcall, and no other site may show it in a frame. Every answer has `nosniff`, and the ones of
the API are not to be stored.

## Known limits

- **The address of a check can change after it was looked at.** rollcall looks up the name, applies the
  rule, and then connects, which looks the name up again. Somebody who controls that name can answer
  differently the second time. Where this matters, let the network refuse it: run rollcall where it
  cannot reach what no check may see.
- **Who may write chooses what is checked.** Every person and every agent with `write` access can point a
  check at any address that the rule allows, and learns from the result whether something answers there.
  The `json` check can also copy values of the answer into the metadata. With the default `any` this
  includes your internal network. `public` closes it, and with it the checks of internal services.
- **The limit for signing in is kept in memory, for each process.** A restart forgets it. Only one
  rollcall runs on a database, so there is no second one with a count of its own.
- **A session cannot be ended from the server.** Signing out takes the cookie out of the browser, and no
  more. A new password does not end the sessions of that person. Taking the person out of the list does,
  and a new `SESSION_SECRET` ends all of them. Either one needs a restart.
- **A freeze stops nobody by itself.** It is an answer to those who ask. A script that does not ask can
  deploy, and people are alerted only when it, the service or a health check tells rollcall.
- **The config module is code.** Who may change the file can do everything that rollcall can.
- **The database is not encrypted.** Neither are its backups. Who can read the data directory reads the
  whole catalog.
