# Deploying rollcall

rollcall is one process with one directory. This page runs it with Docker Compose, behind a reverse
proxy that has the certificate. What a setting means is in [the configuration](./configuration.md).

- [The image](#the-image)
- [The first start](#the-first-start)
- [The reverse proxy](#the-reverse-proxy)
- [As a part of a site](#as-a-part-of-a-site)
- [The data directory](#the-data-directory)
- [Backups](#backups)
- [Restore a backup](#restore-a-backup)
- [Upgrade](#upgrade)
- [Why there is no database service](#why-there-is-no-database-service)
- [Without Docker](#without-docker)

## The image

`ghcr.io/marianmeres/rollcall:<version>`, for `linux/amd64`. There is no tag `latest`, so a
deployment always says which version it runs. On another processor build it from the repository, with
`sh scripts/build-image.sh <version>`.

|               | In the container                                               |
| ------------- | -------------------------------------------------------------- |
| Port          | `21489`                                                        |
| Data          | `/data`                                                        |
| People        | `people.csv` in the directory that `ROLLCALL_CONFIG_DIR` names |
| Config module | the path in `ROLLCALL_CONFIG`                                  |
| User          | `node`, uid 1000                                               |
| Health check  | asks `/health` in the container                                |

## The first start

**1. A directory on the host.** Take the three files from the repository, at the tag of the version
that you deploy (`v0.1.0` for `0.1.0`), and make the two directories. `config/` is a copy of
[`examples/config/`](https://github.com/marianmeres/rollcall/tree/master/examples/config):

```
docker-compose.yaml
.env                      from .env.example
scripts/deploy.sh
data/                     the database and its backups
config/
├── people.csv            who can sign in
├── passwords.csv         the hashes of their passwords
├── lang/en.json          what the sign-in page is called
└── rollcall.config.js    the config module
```

`data/` has to be writable for uid 1000: `sudo chown 1000:1000 data`. `config/` only has to be readable
for it.

**2. The settings.** Copy `.env.example` to `.env` and fill in the empty ones: `APP_IMAGE_TAG`,
`PUBLIC_URL` and `SESSION_SECRET`, which `openssl rand -hex 32` makes. The file has a secret in it, so
only you should be able to read it: `chmod 600 .env`. Compose reads a `$` as the start of a variable,
so write `$$` for one in a password.

**3. The people.** Put yours into `config/people.csv`, each with an id that never changes and that nobody
else has. For each of them this makes a password, and prints it with its hash:

```sh
docker compose run --rm app node node_modules/@marianmeres/idgate/dist/cli/new-password.js
```

Give the password to the person, and put the hash into `config/passwords.csv`, in a row with the id. With a
[mail server](./configuration.md#a-code-or-a-password) in `.env` you need no passwords: people get a code by
mail. [The people](./configuration.md#people) has all of it.

**4. Start it.** The script pulls the version that `.env` names, starts it, and waits until it is
healthy. When it is not, the script fails and shows the last lines of the output.

```sh
sh scripts/deploy.sh
```

rollcall now answers on `127.0.0.1:21489` of the host, and `APP_PORT` is another port. After a change
in `.env` or in the config module, run the same script. A change of the people needs nothing.

Nobody is told when rollcall itself is down. Let something on another host ask for
`https://<your address>/health` now and then.

## The reverse proxy

The proxy has the certificate, and passes everything on to `127.0.0.1:21489`. For nginx:

```nginx
server {
	listen 443 ssl;
	server_name rollcall.acme.example;
	ssl_certificate /etc/ssl/rollcall.acme.example.pem;
	ssl_certificate_key /etc/ssl/rollcall.acme.example.key;

	# an import has up to 5 MB, and nginx refuses more than 1 MB by default
	client_max_body_size 5m;

	location / {
		proxy_pass http://127.0.0.1:21489;
		proxy_set_header Host $host;
		proxy_set_header X-Client-IP $remote_addr;
		proxy_set_header X-Forwarded-For $remote_addr;
		proxy_set_header X-Forwarded-Proto $scheme;
	}
}
```

`PUBLIC_URL` is then `https://rollcall.acme.example`. Signing in works only from that address.

**`TRUST_PROXY=true`** tells rollcall to take the address of the caller from the proxy. The attempts to
sign in are counted for each address. Without this setting all callers have the address of the proxy, so
one of them who tries too often keeps everybody else from signing in for a while.

Set it only when the proxy overwrites `X-Client-IP`, as above. Signing in looks at that header alone. When
the proxy passes on what the caller has sent, a caller can choose a new address for every attempt, and the
limit for each address is gone.

**Below a path**, such as `https://acme.example/rollcall`: set `MOUNT_PATH=/rollcall` in `.env`, and
not in the config module, because the health check of the container needs it too. The proxy keeps the
path. In nginx that is `location /rollcall/` with the same `proxy_pass`, without a slash at its end.

## As a part of a site

When the site has [an idgate](https://github.com/marianmeres/idgate) for all of its apps, let rollcall use
that one: [what changes then](./configuration.md#as-a-part-of-a-site). In `.env`, set `IDENTITY_URL` and the
groups that may use rollcall. `SESSION_SECRET` may be empty.

```sh
IDENTITY_URL=http://idgate:21499/id
ACCESS_GROUPS=ops
```

This address is for an idgate in a container on the same host. Both containers then have to be in one
network. Say so in a `docker-compose.override.yaml` next to the compose file, which compose reads by itself:

```yaml
services:
  app:
    networks: [default, idgate]

networks:
  idgate:
    external: true
```

[The guide of idgate](https://github.com/marianmeres/idgate/blob/master/docs/deploy.md#the-identity-url-of-an-app) has the address for the other cases. When
rollcall has a host name of its own, such as `rollcall.example.com` beside `example.com`, that idgate needs
[two settings](https://github.com/marianmeres/idgate/blob/master/docs/deploy.md#apps-on-other-hosts-of-the-site) as well. Without them a person who has signed in
is still nobody in rollcall.

**From an idgate of your own to the one of a site.** The site has to know the same people under the same ids,
because the catalog and the log refer to them. So before you set `IDENTITY_URL`, compare your `people.csv` with
the one of the site, and copy the passwords if there are any. Everybody signs in once more after that.

## The data directory

| Path                                         | What it is                                                   |
| -------------------------------------------- | ------------------------------------------------------------ |
| `data/rollcall.sqlite`                       | The database: the catalog, the agents, the log, the results  |
| `data/rollcall.sqlite-wal`, `…-shm`          | A part of it while rollcall runs. They are gone after a stop |
| `data/backups/rollcall-<date>-<time>.sqlite` | The backups, named by the time in UTC                        |

Only one rollcall may use the directory, so never scale the service. The people and the settings are
not in it: they are in `config/` and `.env`. The database only remembers the names and the addresses of
those who have been there.

## Backups

Once a day rollcall writes a copy of the whole database into `data/backups/`, and keeps the newest 7.
The first one comes a minute after the first start. The option `backup` changes both numbers. When a
copy cannot be written, the log has the action `backup.failed`.

These copies are on the same disk as the database. So copy the directory of the deployment to another
host as well, with `config/` and `.env`. A backup is complete at any time. The database itself is not
while rollcall runs, so take the newest file of `data/backups/` and not `rollcall.sqlite`.

A backup has everything that is in the catalog, the names and addresses of people, and the hashes of the
agents' tokens. Keep it where
only those can read it who may read the catalog.

The [export](./api.md#export-and-import) is not a backup. It has the catalog, but no log, no results,
no agents.

## Restore a backup

Stop rollcall, copy the backup over the database, and start it again. In the directory of the
deployment, as root or as the user whom `data/` belongs to:

```sh
docker compose stop app
rm -f data/rollcall.sqlite-wal data/rollcall.sqlite-shm
cp data/backups/rollcall-20261223-131100.sqlite data/rollcall.sqlite
docker compose start app
```

The second line matters when rollcall could not stop cleanly, in a power cut for example. The two files
are then still there. They belong to the old database, and must not meet the new one.

What has changed since the backup is lost. If you may still need it, copy the whole of `data/` first, after
the stop. When there is no `data/rollcall.sqlite` to copy over, on a new host for example, give the
new file to uid 1000: `sudo chown 1000:1000 data/rollcall.sqlite`.

## Upgrade

Change `APP_IMAGE_TAG` in `.env` and run the script:

```sh
sh scripts/deploy.sh
```

rollcall is away for a few seconds. When the new version cannot be pulled, the old one keeps running.
Look into the release whether `docker-compose.yaml`, `scripts/deploy.sh` or `.env.example` have changed,
and take the new ones.

A page that is open meanwhile keeps running the old version. Within a minute, or when somebody looks at it
again, it says that there is a new one, with a button to reload. It never reloads by itself.

A new version upgrades the database when it starts, and an older rollcall refuses to start with it
from then on. So going back means the old version in `.env`, and a backup from before the upgrade. To
have a fresh one, stop rollcall and copy the database first:

```sh
docker compose stop app
cp data/rollcall.sqlite data/before-upgrade.sqlite
sh scripts/deploy.sh
```

## Why there is no database service

The database is a file in `data/`, and SQLite is a part of the program. People open rollcall when
something is down: to see what it is, who owns it, and how to repair it. If the catalog lived on a
database server that others use too, it would be gone at the moment when that server is the problem. So
rollcall needs nothing but its own directory. One team and a few hundred endpoints are far from what a
file can take, and a backup is a copy of it.

## Without Docker

The package is all that is needed, with Node 24.20 or 26.6 and newer:

```sh
npm install @marianmeres/rollcall
node node_modules/@marianmeres/rollcall/dist/main.js
```

The settings are the same [environment variables](./configuration.md). Set at least
`ROLLCALL_DATA_DIR`, without which nothing is kept, and `ROLLCALL_CONFIG_DIR`, `PUBLIC_URL` and
`SESSION_SECRET` for people to sign in. Leave `HOST` as it is when the proxy runs on the same host. Let
systemd or something like it start the program again, and stop it with `SIGTERM`: it finishes the
requests in progress and closes the database.
