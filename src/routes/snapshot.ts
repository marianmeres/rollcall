/**
 * What an agent reads first: the whole catalog in one answer, and how to use this API.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import type { AppContext } from "../context.ts";
import { listFreezes } from "../db/freezes.ts";
import { guideMarkdown } from "../guide.ts";
import { publicAddress } from "../options.ts";
import { snapshotJson, snapshotMarkdown } from "../snapshot.ts";
import { VERSION } from "../version.ts";
import { buildView } from "../view.ts";
import { register } from "./registry.ts";

export function registerSnapshotRoutes(app: Demino, ctx: AppContext): void {
	const { db, options, now } = ctx;

	/** Everything a snapshot is made of, from one moment. */
	const read = async (): Promise<Parameters<typeof snapshotJson>> => {
		const time = now();
		const meta = {
			instance: options.instanceName,
			generatedAt: new Date(time).toISOString(),
			version: VERSION,
		};
		return await db.transaction(
			async (tx) => {
				const view = await buildView({ db: tx, options, now: () => time });
				return [view, await listFreezes(tx), meta];
			},
			{ readOnly: true },
		);
	};

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/snapshot",
			needs: "read",
			summary:
				"The whole catalog in one read: what is frozen now, every endpoint with all " +
				"that is known about it, and the running and upcoming freezes",
		},
		async () => snapshotJson(...(await read())),
	);

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/snapshot.md",
			needs: "read",
			summary:
				"The same as one markdown document: what is frozen now, what needs " +
				"attention, then a section for each endpoint",
		},
		async () => markdown(snapshotMarkdown(...(await read()))),
	);

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/guide.md",
			needs: "read",
			summary:
				"This guide: how to sign in, the rules, and every route with an example",
		},
		(_req, _info, c) =>
			markdown(
				guideMarkdown(
					ctx,
					// without a public URL, the address that this caller has reached it at
					publicAddress(options) ?? c.url.origin + options.mountPath,
				),
			),
	);
}

const markdown = (text: string): Response =>
	new Response(text, {
		headers: {
			"content-type": "text/markdown; charset=utf-8",
			// as true only now, and as little for everyone to see, as the JSON
			"cache-control": "no-store",
		},
	});
