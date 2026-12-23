import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { graphOf } from "../client/src/lib/graph.ts";
import { BOX, type Drawing, layout, pathOf } from "../client/src/lib/layout.ts";

/** `{ shop: "api cache?" }`: the shop requires the api, and the cache is optional. */
const graphFrom = (endpoints: Record<string, string>) =>
	graphOf(
		Object.entries(endpoints).map(([id, needs]) => ({
			id,
			url: `https://${id}.example`,
			dependsOn: needs
				.split(" ")
				.filter(Boolean)
				.map((text) => ({
					from: id,
					ref: text.replace("?", ""),
					to: null,
					required: !text.endsWith("?"),
				})),
		})),
	);

function draw(endpoints: Record<string, string>, ids = Object.keys(endpoints)): Drawing {
	const drawing = layout(graphFrom(endpoints), ids);
	assertClear(drawing);
	return drawing;
}

/** What holds for every drawing: nothing is cut off, and nothing is on top of a box. */
function assertClear({ boxes, lines, width, height }: Drawing): void {
	const steps = lines.flatMap(({ from, to, points }) =>
		points.slice(1).map(([x, y], n) => {
			const [lastX, lastY] = points[n] ?? [x, y];
			return {
				name: `${from} to ${to}`,
				left: Math.min(x, lastX),
				right: Math.max(x, lastX),
				top: Math.min(y, lastY),
				bottom: Math.max(y, lastY),
			};
		}),
	);
	const areas = boxes.map(({ id, x, y }) => ({
		name: id,
		left: x,
		right: x + BOX.width,
		top: y,
		bottom: y + BOX.height,
	}));
	for (const area of areas) {
		const { left, right, top, bottom } = area;
		const isInside = left >= 0 && right <= width && top >= 0 && bottom <= height;
		assert.ok(isInside, `${area.name} is inside`);
		const onTop = [...areas, ...steps].filter(
			(other) =>
				other !== area &&
				other.left < right &&
				other.right > left &&
				other.top < bottom &&
				other.bottom > top,
		);
		assert.deepEqual(onTop, [], area.name);
	}
}

const layersOf = ({ boxes }: Drawing) =>
	Object.fromEntries(boxes.map(({ id, layer }) => [id, layer]));

const linesOf = ({ lines }: Drawing) =>
	lines.map(({ from, to, required }) => `${from} ${required ? "-" : "?"} ${to}`);

/** The ids of a layer, from the left. */
const rowOf = ({ boxes }: Drawing, layer: number) =>
	boxes
		.filter((box) => box.layer === layer)
		.sort((a, b) => a.x - b.x)
		.map(({ id }) => id);

function boxOf({ boxes }: Drawing, id: string) {
	const box = boxes.find((box) => box.id === id);
	assert.ok(box, id);
	return box;
}

function lineOf({ lines }: Drawing, from: string, to: string) {
	const line = lines.find((line) => line.from === from && line.to === to);
	assert.ok(line, `${from} to ${to}`);
	return line;
}

describe("layers", () => {
	test("a chain has one for each endpoint, straight down", () => {
		const drawing = draw({ db: "", api: "db", deck: "api" });
		assert.deepEqual(layersOf(drawing), { db: 2, api: 1, deck: 0 });
		assert.equal(new Set(drawing.boxes.map(({ x }) => x)).size, 1);
		const [deck, api, db] = ["deck", "api", "db"].map((id) => boxOf(drawing, id).y);
		assert.ok(Number(deck) + BOX.height < Number(api));
		assert.ok(Number(api) + BOX.height < Number(db));
	});

	test("a diamond has what is shared below both parents, and between them", () => {
		const drawing = draw({ deck: "api shop", api: "db", shop: "db", db: "" });
		assert.deepEqual(layersOf(drawing), { deck: 0, api: 1, shop: 1, db: 2 });
		const x = (id: string) => boxOf(drawing, id).x;
		assert.equal(x("db"), (x("api") + x("shop")) / 2);
		assert.equal(x("deck"), x("db"));
	});

	test("the longest way counts", () => {
		const drawing = draw({ deck: "db api", api: "cache", cache: "db", db: "" });
		assert.deepEqual(layersOf(drawing), { deck: 0, api: 1, cache: 2, db: 3 });
	});

	test("a cycle ends, and its last line leads back up", () => {
		const drawing = draw({ a: "b", b: "c", c: "a" });
		assert.deepEqual(layersOf(drawing), { a: 0, b: 1, c: 2 });
		assert.deepEqual(linesOf(drawing), ["a - b", "b - c", "c - a"]);
		const { points } = lineOf(drawing, "c", "a");
		assert.equal(points[0]?.[1], boxOf(drawing, "c").y);
		assert.equal(points.at(-1)?.[1], boxOf(drawing, "a").y + BOX.height);
	});

	test("a cycle is entered where something else leads to it", () => {
		const drawing = draw({ worker: "queue", queue: "worker", shop: "queue" });
		assert.deepEqual(layersOf(drawing), { shop: 0, queue: 1, worker: 2 });
	});

	test("two that need each other have two lines, side by side", () => {
		const drawing = draw({ api: "worker", worker: "api" });
		const [downX] = lineOf(drawing, "api", "worker").points[0] ?? [];
		const [upX] = lineOf(drawing, "worker", "api").points[0] ?? [];
		assert.ok(Math.abs(Number(downX) - Number(upX)) > 20);
	});
});

describe("the order in a layer", () => {
	test("is that of what is above, so that lines do not cross", () => {
		const drawing = draw({ c: "z", b: "y", a: "x", x: "", y: "", z: "" });
		assert.deepEqual(rowOf(drawing, 0), ["c", "b", "a"]);
		assert.deepEqual(rowOf(drawing, 1), ["z", "y", "x"]);
	});

	test("puts one below several to the middle of them", () => {
		const drawing = draw({ a: "p q", b: "r", c: "p", p: "", q: "", r: "" });
		// p is below a and c, r below b, and q below a alone
		assert.deepEqual(rowOf(drawing, 1), ["q", "p", "r"]);
	});
});

describe("lines", () => {
	test("there is one for each dependency, required or not", () => {
		const drawing = draw({ api: "db cache?", db: "", cache: "", alone: "" });
		assert.deepEqual(linesOf(drawing), ["api - db", "api ? cache"]);
		for (const { from, to, points } of drawing.lines) {
			const [top, bottom] = [boxOf(drawing, from), boxOf(drawing, to)];
			const middle = BOX.width / 2;
			assert.deepEqual(points, [
				[top.x + middle, top.y + BOX.height],
				[bottom.x + middle, bottom.y],
			]);
		}
	});

	test("one that crosses a layer passes beside the box there", () => {
		// `assertClear` looks at it. Straight down it would be behind the api.
		const drawing = draw({ deck: "api db", api: "db", db: "" });
		assert.equal(lineOf(drawing, "deck", "db").points.length, 4);
	});

	test("two that mean the same endpoint are one, which is required if either is", () => {
		const drawing = draw({ api: "db? https://db.example", db: "" });
		assert.deepEqual(linesOf(drawing), ["api - db"]);
	});

	test("one from an endpoint to itself goes around its corner", () => {
		const drawing = draw({ api: "https://api.example" });
		assert.deepEqual(layersOf(drawing), { api: 0 });
		const line = lineOf(drawing, "api", "api");
		assert.equal(line.points.length, 2);
		const right = boxOf(drawing, "api").x + BOX.width;
		assert.ok(line.points.every(([x]) => x === right));
	});

	test("both ends have to be in the drawing", () => {
		const endpoints = { deck: "api", api: "db gone", db: "" };
		assert.deepEqual(linesOf(draw(endpoints, ["deck", "api"])), ["deck - api"]);
		// also what is not in the catalog can be one
		const drawing = draw(endpoints, ["api", "gone"]);
		assert.deepEqual(layersOf(drawing), { api: 0, gone: 1 });
		assert.deepEqual(linesOf(drawing), ["api - gone"]);
	});

	test("pathOf starts and ends at the ends of the line", () => {
		const line = { from: "a", to: "b", required: true };
		assert.equal(
			pathOf({
				...line,
				points: [
					[10, 0],
					[30, 20],
				],
			}),
			"M 10 0 C 10 10 30 10 30 20",
		);
		const drawing = draw({ api: "https://api.example" });
		const loop = lineOf(drawing, "api", "api");
		const numbers =
			pathOf(loop)
				.match(/[\d.]+/g)
				?.map(Number) ?? [];
		assert.deepEqual(numbers.slice(0, 2), loop.points[0]);
		assert.deepEqual(numbers.slice(-2), loop.points[1]);
	});
});

test("300 endpoints take less than 100 ms", () => {
	// each depends on up to three others, some of them far away, and some close a cycle
	const endpoints: Record<string, string> = {};
	for (let n = 0; n < 300; n++) {
		const others = [n + 1, n + 7, (n * 13) % 300, (n * 29) % 300];
		const needs = others.filter((other, at) => other < 300 && (n + at) % 3 > 0);
		endpoints[`e${n}`] = needs.map((other) => `e${other}`).join(" ");
	}
	const graph = graphFrom(endpoints);
	const ids = Object.keys(endpoints);
	// the best of a few, because other suites run at the same time
	const times = [1, 2, 3].map(() => {
		const start = performance.now();
		layout(graph, ids);
		return performance.now() - start;
	});
	assert.ok(Math.min(...times) < 100, `it took ${times.join(", ")} ms`);

	const drawing = draw(endpoints);
	assert.equal(drawing.boxes.length, 300);
	assert.ok(drawing.lines.length > 600);
});
