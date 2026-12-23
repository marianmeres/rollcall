#!/bin/sh
# Starts the version that `APP_IMAGE_TAG` in `.env` names, in place of the one that runs:
#
#     sh scripts/deploy.sh
#
# It runs on the host, in the directory that `docker-compose.yaml` describes, and needs
# nothing but Docker. It never builds an image. The version is only in `.env`, so that a
# `docker compose up` by hand can never bring another one back.

set -eu

fail() {
	echo "deploy: $*" >&2
	exit 1
}

if [ "$#" -ne 0 ]; then
	echo "Usage: sh scripts/deploy.sh    (the version is APP_IMAGE_TAG in .env)" >&2
	exit 2
fi

cd "$(dirname "$0")/.."

[ -f .env ] || fail "there is no .env in $(pwd): copy .env.example and fill it in"

# Docker would make a missing one itself, as root, and rollcall could not write into it.
[ -d data ] || fail "there is no data/ in $(pwd): create it, writable for uid 1000"
[ -d config ] || fail "there is no config/ in $(pwd): create it, it may stay empty"

# names what is not filled in
docker compose config --quiet || fail "docker-compose.yaml and .env do not go together"

# asked of compose, which knows about quotes, comments and the shell's own variables
tag="$(docker compose config --environment | sed -n 's/^APP_IMAGE_TAG=//p')"
case "$tag" in
"" | [.-]* | *[!A-Za-z0-9_.-]*) fail "APP_IMAGE_TAG cannot be an image tag: $tag" ;;
esac

docker compose pull app || fail "version $tag could not be pulled, so nothing has changed"

# --wait: until the new container is healthy. --force-recreate: a config module that has
# changed is read also when the version is the same.
if ! docker compose up --detach --wait --force-recreate; then
	docker compose logs --tail 30 app >&2
	fail "version $tag did not become healthy, its last lines are above"
fi

echo "deploy: version $tag runs"
