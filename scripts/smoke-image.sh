#!/bin/sh
# `pnpm run smoke:image`: does the image work for somebody who deploys it?
#
# It checks the scripts and the compose file in a deployment directory of its own, builds the
# image, runs one container of it with the example config module, and uses that over HTTP as a
# person who signs in.
#
# It is not a part of `ci`, because it needs the Docker daemon, and the network for the base
# image and the dependencies. It never pushes anything, and removes only what it made.

set -eu
cd "$(dirname "$0")/.."

tag="smoke-$(date +%s)-$$"
image="rollcall:$tag"
work="$(mktemp -d)"
container=""

clean_up() {
	status=$?
	trap - EXIT
	set +e
	if [ -n "$container" ]; then
		[ "$status" -eq 0 ] || docker logs --tail 40 "$container" >&2
		docker rm --force --volumes "$container" >/dev/null
	fi
	if docker image inspect "$image" >/dev/null 2>&1; then
		docker image rm "$image" >/dev/null
	fi
	rm -rf "${work:?}"
	if [ "$status" -eq 0 ]; then
		echo "smoke:image passed"
	else
		echo "smoke:image failed" >&2
	fi
	exit "$status"
}
trap clean_up EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
	echo "smoke:image: $*" >&2
	exit 1
}

docker info >/dev/null 2>&1 || fail "the Docker daemon does not answer"

for script in build-image deploy smoke-image; do
	sh -n "scripts/$script.sh"
done

# --- the deployment directory ---------------------------------------------------------

echo "checking the compose file and the deploy script"
deployment="$work/deployment"
mkdir -p "$deployment/scripts" "$deployment/data" "$deployment/config"
cp docker-compose.yaml "$deployment/"
cp scripts/deploy.sh "$deployment/scripts/"

# Runs a command there, without the variables of this shell: they would win over `.env`.
there() {
	(cd "$deployment" && env -i PATH="$PATH" HOME="$HOME" "$@")
}

# refuses <what the refusal has to say> <command...>
refuses() {
	expected="$1"
	shift
	if there "$@" >"$work/output" 2>&1; then
		fail "it must be refused, because of $expected: $*"
	fi
	grep -qF -e "$expected" "$work/output" || {
		cat "$work/output" >&2
		fail "the refusal does not say \"$expected\": $*"
	}
}

refuses "no .env" sh scripts/deploy.sh

cp .env.example "$deployment/.env"
refuses "APP_IMAGE_TAG" docker compose config
sed -e 's/^APP_IMAGE_TAG=$/&0.1.0/' \
	-e 's|^PUBLIC_URL=$|&https://rollcall.example.com|' \
	-e 's/^SESSION_SECRET=$/&not-a-secret-but-long-enough-for-one/' \
	.env.example >"$work/filled.env"

for name in APP_IMAGE APP_IMAGE_TAG PUBLIC_URL; do
	sed "s/^$name=.*/$name=/" "$work/filled.env" >"$deployment/.env"
	refuses "variable $name is missing" docker compose config
	refuses "variable $name is missing" sh scripts/deploy.sh
done

sed 's/^APP_IMAGE_TAG=.*/APP_IMAGE_TAG=0.1:0/' "$work/filled.env" >"$deployment/.env"
refuses "cannot be an image tag" sh scripts/deploy.sh
cp "$work/filled.env" "$deployment/.env"
refuses "Usage" sh scripts/deploy.sh 0.1.0
for dir in data config; do
	mv "$deployment/$dir" "$work/away"
	refuses "no $dir/" sh scripts/deploy.sh
	mv "$work/away" "$deployment/$dir"
done

there docker compose config --format json >"$work/compose.json"
sed 's/^ROLLCALL_CONFIG=.*/ROLLCALL_CONFIG=/' "$work/filled.env" >"$deployment/.env"
there docker compose config --format json >"$work/compose-without-config.json"

node --input-type=module - "$work/compose.json" "$work/compose-without-config.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const [resolved, withoutConfig] = process.argv
	.slice(2)
	.map((file) => JSON.parse(readFileSync(file, "utf8")));

assert.equal(resolved.name, "rollcall");
assert.deepEqual(Object.keys(resolved.services), ["app"]);
const { app } = resolved.services;
assert.equal(app.image, "ghcr.io/marianmeres/rollcall:0.1.0");

const ports = app.ports.map((p) => [p.host_ip, String(p.published), p.target]);
assert.deepEqual(ports, [["127.0.0.1", "21489", 21489]]);

const volumes = app.volumes.map((v) => [v.type, basename(v.source), v.target, !!v.read_only]);
assert.deepEqual(volumes, [
	["bind", "data", "/data", false],
	["bind", "config", "/config", true],
]);

// compose makes this one for every project; an external one would be shared
assert.deepEqual(Object.keys(resolved.networks), ["default"]);
assert.ok(!resolved.networks.default.external, "it joins a shared network");

assert.partialDeepStrictEqual(app.environment, {
	HOST: "0.0.0.0",
	PORT: "21489",
	ROLLCALL_DATA_DIR: "/data",
	ROLLCALL_CONFIG: "/config/rollcall.config.js",
	ROLLCALL_CONFIG_DIR: "/config",
	PUBLIC_URL: "https://rollcall.example.com",
});
assert.equal(withoutConfig.services.app.environment.ROLLCALL_CONFIG, "");
JS

# --- the image ------------------------------------------------------------------------

echo "building $image"
sh scripts/build-image.sh "$tag"
[ "$(docker image inspect --format '{{.Config.User}}' "$image")" = "node" ] ||
	fail "the image does not run as node"

# --- a container ----------------------------------------------------------------------

password="correct horse"
public_url="https://rollcall.example.com"

# The example says to put a hash in, and the image has the command that makes one.
hash="$(echo "$password" | docker run --rm --interactive "$image" \
	node node_modules/@marianmeres/idgate/dist/cli/new-password.js --stdin |
	sed 's/^password_hash: //')"
mkdir "$work/data"
cp -R examples/config "$work/config"
sed "s|PUT A HASH HERE|$hash|" examples/config/passwords.csv >"$work/config/passwords.csv"

# compose cannot tell that the secret is missing, because the idgate of a site needs none
if docker run --rm --volume "$work/config:/config:ro" --env ROLLCALL_CONFIG_DIR=/config \
	--env PUBLIC_URL="$public_url" "$image" >"$work/output" 2>&1; then
	fail "it must not start without SESSION_SECRET"
fi
grep -q sessionSecret "$work/output" || {
	cat "$work/output" >&2
	fail "it does not say that the session secret is missing"
}

# As the user who runs this, because the directories belong to them. Docker picks the port.
echo "starting a container"
container="$(docker run --detach \
	--user "$(id -u):$(id -g)" \
	--publish 127.0.0.1::21489 \
	--volume "$work/data:/data" \
	--volume "$work/config:/config:ro" \
	--env ROLLCALL_CONFIG=/config/rollcall.config.js \
	--env ROLLCALL_CONFIG_DIR=/config \
	--env PUBLIC_URL="$public_url" \
	--env SESSION_SECRET=not-a-secret-but-long-enough-for-one \
	"$image")"

health=""
waited=0
while [ "$health" != "running healthy" ]; do
	[ "$waited" -lt 60 ] || fail "the container is not healthy after 60 s: $health"
	waited=$((waited + 1))
	sleep 1
	health="$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$container")"
	case "$health" in
	"running "*) ;;
	*) fail "the container has stopped: $health" ;;
	esac
done

echo "using it"
address="$(docker port "$container" 21489/tcp | head -n 1)"
node_version="$(docker exec "$container" node --version)"
node --input-type=module - \
	"http://$address" "$public_url" "$password" "$node_version" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const [base, publicUrl, password, nodeVersion] = process.argv.slice(2);
const { version } = JSON.parse(readFileSync("package.json", "utf8"));

const [major, minor] = nodeVersion.slice(1).split(".").map(Number);
assert.ok(major > 26 || (major === 26 && minor >= 6), `Node ${nodeVersion} is too old`);

/** Sends what the browser of a person would, through a proxy at the public address. */
async function send(method, path, { status = 200, cookie = "", body } = {}) {
	const response = await fetch(base + path, {
		method,
		headers: { origin: publicUrl, cookie, "content-type": "application/json" },
		body: body && JSON.stringify(body),
		signal: AbortSignal.timeout(10_000),
	});
	const text = await response.text();
	assert.equal(response.status, status, `${method} ${path}: ${text}`);
	return { headers: response.headers, text, json: () => JSON.parse(text) };
}

const page = await send("GET", "/");
const asset = /src="\.(\/assets\/[^"]+\.js)"/.exec(page.text)?.[1];
assert.ok(asset, "the page names no script in assets/");
assert.notEqual((await send("GET", asset)).text, "");
assert.match((await send("GET", "/theme.css")).text, /--stuic-color-background:/);
assert.partialDeepStrictEqual((await send("GET", "/health")).json(), { status: "ok", version });

// there are people, so nobody gets in without signing in
assert.partialDeepStrictEqual((await send("GET", "/api/boot")).json(), {
	auth: "users",
	loginUrl: `${publicUrl}/id/`,
});
assert.match((await send("GET", "/id/")).text, /<!doctype html>/i);
await send("GET", "/api/endpoints", { status: 401 });

const login = { email: "jana@example.com", password };
const { headers } = await send("POST", "/id/api/password/verify", { body: login });
const cookie = headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

// without a URL it gets no check, so nothing here asks another host
const path = "/api/endpoints/acme-demo-api";
const fields = { name: "Acme demo API", lifecycle: "live" };
await send("PUT", path, { status: 201, cookie, body: fields });
const endpoint = (await send("GET", path, { cookie })).json();
assert.partialDeepStrictEqual(endpoint, { id: "acme-demo-api", ...fields });

const { items } = (await send("GET", "/api/adapters", { cookie })).json();
assert.deepEqual(items.map((a) => a.name), ["http", "json", "html", "grpc", "fast"]);
JS

[ -s "$work/data/rollcall.sqlite" ] || fail "there is no database in the mounted directory"

docker stop "$container" >/dev/null
code="$(docker inspect --format '{{.State.ExitCode}}' "$container")"
[ "$code" = "0" ] || fail "the container exited with $code when it was stopped"
