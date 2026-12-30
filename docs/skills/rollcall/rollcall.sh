#!/bin/sh
# Sends one request to rollcall with your agent's token. The answer goes to stdout and its status
# to stderr. The exit status is 22 when rollcall refuses, and 2 when nothing was sent.
#
# The address and the token are in a file of their own, so that this script and the skill beside it
# can be shared. curl gets the token through stdin: no list of processes shows it.
set -eu

# for a second rollcall, copy the skill under another name and change this line in the copy
env_file="${ROLLCALL_ENV_FILE:-$HOME/.config/rollcall/env}"

fail() {
	echo "rollcall: $1" >&2
	exit 2
}

if [ $# -lt 2 ] || [ $# -gt 3 ]; then
	cat >&2 <<'USAGE'
Usage: sh rollcall.sh <method> <path> [<json>]      with - for <json> it is read from stdin

  sh rollcall.sh GET /api/snapshot.md
  sh rollcall.sh POST /api/endpoints/acme-demo-api/events '{"type":"boot","version":"2.4.1"}'
USAGE
	exit 2
fi

method="$1"
route="$2"

case "$method" in
	GET | POST | PUT | PATCH | DELETE) ;;
	*) fail "$method is not a method of the API" ;;
esac
case "$route" in
	/*) ;;
	*) fail "the path has to begin with a slash: $route" ;;
esac

[ -r "$env_file" ] || fail "there is no $env_file with ROLLCALL_URL and ROLLCALL_TOKEN"
url="$(sed -n 's/^ROLLCALL_URL=//p' "$env_file")"
token="$(sed -n 's/^ROLLCALL_TOKEN=//p' "$env_file")"

# over plain http everyone on the way could read the token
case "$url" in
	https://* | http://localhost:* | http://127.0.0.1:*) ;;
	*) fail "ROLLCALL_URL in $env_file has to begin with https://, without quotes" ;;
esac
case "$token" in
	'') fail "ROLLCALL_TOKEN in $env_file is empty" ;;
	*[!A-Za-z0-9_-]*) fail "ROLLCALL_TOKEN in $env_file has to be the token only, without quotes" ;;
esac

if [ $# -eq 3 ]; then
	body="$3"
	[ "$body" != "-" ] || body="$(cat)"
	set -- -H "Content-Type: application/json" --data-raw "$body"
else
	set --
fi

# without ~/.curlrc (-q), and following no redirect, which could lead the token elsewhere
printf 'header = "Authorization: Bearer %s"\n' "$token" |
	curl -q -sS --fail-with-body --globoff --max-time 30 --config - \
		-w '%{stderr}\nHTTP %{http_code}\n' -X "$method" "$@" "${url%/}$route"
