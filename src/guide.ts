/**
 * The page for agents that rollcall writes about itself: what it is, how to sign in, the
 * rules, and every route with a command that works on this instance. The routes come from
 * the manifest, so one that is added is in the guide too.
 *
 * @module
 */

import type { AppContext } from "./context.ts";
import { isOpen } from "./options.ts";
import type { Needs, RouteDef } from "./routes/registry.ts";
import { oneLine } from "./text.ts";
import { VERSION } from "./version.ts";

/** @param baseUrl the address of this instance with the mount path, without a trailing slash. */
export function guideMarkdown(
	{ options, routes }: Pick<AppContext, "options" | "routes">,
	baseUrl: string,
): string {
	return `# ${oneLine(options.instanceName)}: guide for agents

This is rollcall ${VERSION}, a catalog of deployed endpoints: APIs, UIs, apps, hosts, anything.
For each one it knows where it runs, who owns it, how it is deployed, what it depends on and
whether it is up. It also knows which ones must not be touched now, because somebody froze
them, for a demo for example. rollcall never deploys, restarts or stops anything. It observes,
records and answers.

## Sign in

Send your token with every request. A person creates it for you, with \`read\` or \`write\`
access, and it is shown only once. What you change is logged under your name.${isOpen(options) ? OPEN : ""}

${sh(`export ROLLCALL_URL=${quote(baseUrl)}\nexport ROLLCALL_TOKEN='<your token>'`)}

Every command on this page uses these two. The first one to try tells who you are, and which
kinds and lifecycle states this instance has:

${sh(`curl -sS ${AUTHORIZATION} "$ROLLCALL_URL/api/boot"`)}

${RULES}

## Routes

The ids and the values in the commands are examples. Put your own in their place.

${routes.map(describeRoute).join("\n\n")}
`;
}

const OPEN = `
This instance runs without a sign-in, so a request without a token is taken for the person
\`local\`. Send your token all the same.`;

const RULES = `## Rules

1. **Read the snapshot first.** \`GET /api/snapshot.md\` is the whole catalog in one document:
   what is frozen, what needs attention, then everything about each endpoint.
   \`GET /api/snapshot\` is the same as JSON.
2. **Ask before you touch an endpoint.** Before you deploy, restart or stop it, call
   \`GET /api/endpoints/[id]/guard\`. \`200\` means that you may.
3. **\`423\` means stop.** The endpoint is frozen: somebody relies on it now, or on something
   that requires it. The answer says until when, for whom and why. Do not deploy, restart or
   stop it. Only when a person tells you to go on all the same, send the event with
   \`"override": "<the reason>"\`. That is logged, and people are alerted.
4. **Announce a deploy before it.** Send the event \`deploy\` to
   \`POST /api/endpoints/[id]/events\`, with the version and the commit. Send \`shutdown\`
   before you stop an endpoint. On a frozen one both are refused with \`423\`. When the
   endpoint is not in the catalog the answer is \`404\`: create it first, with
   \`PUT /api/endpoints/[id]\`.
5. **Report a boot after it.** Send the event \`boot\` once the endpoint has started. A boot of
   a frozen endpoint that no deploy announced alerts people.
6. **Write down what you learn.** Put it into the agents' metadata, with
   \`PUT /api/endpoints/[id]/agent-meta\`: the runtime, the port, where the logs are, whatever
   the next agent will need. The people's metadata (\`meta\`) is for you to read only.
7. **Never store a secret.** No password, token or key goes into the notes, the metadata or
   any other field. Everyone who signs in can read them, and the log keeps every value for
   good. Write where the secret is kept instead.

## Answers

Answers are JSON. Only the two documents whose path ends in \`.md\` are markdown, and the
colours of the web UI are a stylesheet. An error has a code that stays the same and a message
to read:

\`\`\`json
{ "error": { "code": "frozen", "message": "…", "details": { "until": "…", "by": [] } } }
\`\`\`

Setting what is already set is accepted and changes nothing, so a script may repeat itself.
In a script, add \`--fail-with-body\` to \`curl\`. Without it the command succeeds on a refusal,
and the script goes on.`;

const AUTHORIZATION = '-H "Authorization: Bearer $ROLLCALL_TOKEN"';

const ACCESS: Record<Needs, string> = {
	none: "anyone, also without a token",
	read: "every agent",
	write: "an agent with `write` access",
	person: "only a person; an agent is refused with `403`",
};

function describeRoute(def: RouteDef): string {
	return [
		`### \`${def.method} ${def.path}\``,
		`${def.summary}.`,
		`Access: ${ACCESS[def.needs]}.`,
		sh(def.curl ?? curl(def)),
	].join("\n\n");
}

/** The command that sends the sample of a route. */
function curl({ method, path, needs, sample = {} }: RouteDef): string {
	const { params = {}, query, body } = sample;
	const parts = ["curl -sS"];
	// a body makes it a POST by itself
	if (method !== "GET" && !(method === "POST" && body !== undefined)) {
		parts.push(`-X ${method}`);
	}
	if (needs !== "none") parts.push(AUTHORIZATION);
	if (body !== undefined) {
		parts.push('-H "Content-Type: application/json"');
		parts.push(`-d ${quote(JSON.stringify(body))}`);
	}
	const filled = path.replace(/\[([^\]]+)\]/g, (whole, name: string) =>
		encodeURIComponent(params[name] ?? whole),
	);
	parts.push(`"$ROLLCALL_URL${filled}${query ? `?${query}` : ""}"`);
	return parts.join(" ");
}

const sh = (commands: string): string => `\`\`\`sh\n${commands}\n\`\`\``;

/** The text as one word of a shell command, whatever is in it. */
const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
