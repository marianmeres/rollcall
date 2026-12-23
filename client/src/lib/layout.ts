/**
 * Where everything goes in the drawing of the dependencies: a box for each endpoint, in
 * layers, and a line for each dependency.
 *
 * What depends on something is above it. Only a line that closes a cycle leads back up, and
 * it has no say in the layers.
 *
 * A line that crosses layers has a lane of its own in each of them, next to the boxes there,
 * so it never disappears behind one.
 *
 * @module
 */

import type { Graph } from "./graph.ts";

/** The size of every box, in pixels, as everything here. */
export const BOX = { width: 240, height: 88 };

/** From a box to the next one in its layer, or to a line that passes there. */
const GAP = 28;

/** From one layer to the next. */
const LAYER_GAP = 64;

/** Around the whole drawing, so that nothing is cut off at its edge. */
const MARGIN = 8;

/**
 * How far from the middle of a box a line is that closes a cycle. In the middle it could be
 * right on the one that leads the other way.
 */
const BACK_SHIFT = 40;

export interface Box {
	/** The id of the endpoint, or a reference to what is not in the catalog. */
	id: string;
	/** Counted from the top: the longest way to it from something that nothing depends on. */
	layer: number;
	/** Its corner at the top left. */
	x: number;
	y: number;
}

export interface Line {
	/** The box of what depends, where the line starts. */
	from: string;
	/** The box of what it depends on. */
	to: string;
	required: boolean;
	points: Point[];
}

export type Point = [x: number, y: number];

export interface Drawing {
	boxes: Box[];
	lines: Line[];
	width: number;
	height: number;
}

/** A place in a layer: a box, or the lane of a line, which has no width. */
interface Slot {
	layer: number;
	width: number;
	/** What lines lead to it from, in the layer above. */
	above: Slot[];
	/** Its middle. */
	x: number;
}

interface Node extends Slot {
	id: string;
	edges: Edge[];
}

interface Edge {
	from: Node;
	to: Node;
	required: boolean;
	/** Whether it leads back to where the way to it came from. */
	closesCycle: boolean;
}

/**
 * @param ids what is in the drawing, at least one: endpoints, and references to what is not in
 *   the catalog. A line needs both of its ends here. Where nothing else decides which box is
 *   first, their order does.
 */
export function layout(graph: Graph, ids: readonly string[]): Drawing {
	const nodes = nodesOf(graph, ids);
	setLayers(nodes);

	const slots: Slot[] = [...nodes];
	const ways = nodes
		.flatMap(({ edges }) => edges)
		.map((edge) => {
			const way = wayOf(edge);
			slots.push(...way.slice(1, -1));
			return { edge, way };
		});

	const layers = Map.groupBy(slots, ({ layer }) => layer);
	for (let layer = 0; layer < layers.size; layer++) place(layers.get(layer) ?? []);
	const left = Math.min(...slots.map(({ x, width }) => x - width / 2)) - MARGIN;
	for (const slot of slots) slot.x -= left;

	return {
		boxes: nodes.map((node) => ({
			id: node.id,
			layer: node.layer,
			x: node.x - BOX.width / 2,
			y: topOf(node),
		})),
		lines: ways.map(({ edge, way }) => ({
			from: edge.from.id,
			to: edge.to.id,
			required: edge.required,
			points: pointsOf(edge, way),
		})),
		width: Math.max(...slots.map(({ x, width }) => x + width / 2)) + MARGIN,
		height: Math.max(...nodes.map(bottomOf)) + MARGIN,
	};
}

/** A line as the `d` of an SVG path. It bends only between the layers. */
export function pathOf({ from, to, points }: Line): string {
	const [[startX, startY] = [0, 0], ...rest] = points;
	let path = `M ${startX} ${startY}`;
	let [lastX, lastY] = [startX, startY];
	for (const [x, y] of rest) {
		// one from a box to itself goes around its corner, the others leave straight up or down
		const middle = (lastY + y) / 2;
		path +=
			from === to
				? ` C ${lastX + GAP} ${lastY} ${x + GAP} ${y} ${x} ${y}`
				: ` C ${lastX} ${middle} ${x} ${middle} ${x} ${y}`;
		[lastX, lastY] = [x, y];
	}
	return path;
}

function nodesOf(graph: Graph, ids: readonly string[]): Node[] {
	const nodes = new Map<string, Node>();
	for (const id of ids) {
		nodes.set(id, { id, edges: [], layer: 0, width: BOX.width, above: [], x: 0 });
	}
	for (const from of nodes.values()) {
		for (const { to: id, ref, required } of graph.dependsOn(from.id)) {
			const to = nodes.get(id ?? ref);
			if (!to) continue;
			// two edges can mean one endpoint, one by its id and one by its URL
			const same = from.edges.find((edge) => edge.to === to);
			if (same) same.required ||= required;
			else from.edges.push({ from, to, required, closesCycle: false });
		}
	}
	return [...nodes.values()];
}

/** Finds the edges that close a cycle, and with the others the layer of every node. */
function setLayers(nodes: readonly Node[]): void {
	const open = new Set<Node>();
	const done = new Set<Node>();
	const visit = (node: Node) => {
		if (done.has(node)) return;
		open.add(node);
		for (const edge of node.edges) {
			edge.closesCycle = open.has(edge.to);
			if (!edge.closesCycle) visit(edge.to);
		}
		open.delete(node);
		done.add(node);
	};
	const needed = new Set(nodes.flatMap(({ edges }) => edges.map(({ to }) => to)));
	for (const node of nodes) if (!needed.has(node)) visit(node);
	// what is left is on a cycle that nothing else leads to, or below one
	for (const node of nodes) visit(node);

	// a node is done after all that is below it, so in this order it comes before that
	for (const node of [...done].reverse()) {
		for (const { to, closesCycle } of node.edges) {
			if (!closesCycle) to.layer = Math.max(to.layer, node.layer + 1);
		}
	}
}

/** The slots that a line goes through, from the top: its two boxes, and new lanes between. */
function wayOf({ from, to, closesCycle }: Edge): Slot[] {
	if (from === to) return [from];
	const [top, bottom] = closesCycle ? [to, from] : [from, to];
	const way: Slot[] = [top];
	for (let layer = top.layer + 1; layer < bottom.layer; layer++) {
		way.push({ layer, width: 0, above: way.slice(-1), x: 0 });
	}
	bottom.above.push(...way.slice(-1));
	return [...way, bottom];
}

/**
 * Orders one layer, and puts each slot as near as there is room to the middle of what is above
 * it. The layers above have to be placed before.
 */
function place(slots: readonly Slot[]): void {
	const wanted = slots
		.map((slot) => {
			const sum = slot.above.reduce((total, { x }) => total + x, 0);
			return { slot, x: slot.above.length > 0 ? sum / slot.above.length : 0 };
		})
		.sort((a, b) => a.x - b.x);

	// once as far to the right as the ones before push it, and once to the left
	let end = Number.NEGATIVE_INFINITY;
	const pushedRight = wanted.map(({ slot: { width }, x }) => {
		const at = Math.max(x, end + width / 2);
		end = at + width / 2 + GAP;
		return at;
	});
	end = Number.POSITIVE_INFINITY;
	const pushedLeft = wanted.toReversed().map(({ slot: { width }, x }) => {
		const at = Math.min(x, end - width / 2);
		end = at - width / 2 - GAP;
		return at;
	});
	pushedLeft.reverse();
	// both keep the gaps, so what is halfway between them does too
	for (const [n, { slot, x }] of wanted.entries()) {
		slot.x = ((pushedRight[n] ?? x) + (pushedLeft[n] ?? x)) / 2;
	}
}

function pointsOf({ from, to, closesCycle }: Edge, way: readonly Slot[]): Point[] {
	if (from === to) {
		const right = from.x + BOX.width / 2;
		const third = BOX.height / 3;
		return [
			[right, topOf(from) + third],
			[right, topOf(from) + 2 * third],
		];
	}
	const points = way.flatMap((slot, n): Point[] => {
		// a lane is there for its line alone
		const x = slot.width > 0 && closesCycle ? slot.x + BACK_SHIFT : slot.x;
		if (n === 0) return [[x, bottomOf(slot)]];
		if (n === way.length - 1) return [[x, topOf(slot)]];
		return [
			[x, topOf(slot)],
			[x, bottomOf(slot)],
		];
	});
	return closesCycle ? points.reverse() : points;
}

const topOf = ({ layer }: Slot): number => MARGIN + layer * (BOX.height + LAYER_GAP);

const bottomOf = (slot: Slot): number => topOf(slot) + BOX.height;
