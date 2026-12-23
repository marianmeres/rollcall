#!/bin/sh
# Builds the image on this machine, from what is in the working tree:
#
#     sh scripts/build-image.sh          # rollcall:dev
#     sh scripts/build-image.sh 0.1.0    # rollcall:0.1.0
#
# It pushes nothing. `pnpm run smoke:image` uses it.

set -eu

tag="${1:-dev}"
case "$tag" in
[.-]* | *[!A-Za-z0-9_.-]*)
	echo "build-image: this cannot be an image tag: $tag" >&2
	exit 2
	;;
esac

cd "$(dirname "$0")/.."

pnpm run build
# --pull: an old copy of the base image may have a Node that is too old
docker build --pull --tag "rollcall:$tag" .
