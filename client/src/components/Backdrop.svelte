<!--
	What is behind the top of a page: a light in the theme's two main colours, and a corner of
	the roll itself, a mark for each who was called. It says nothing, so it is hidden from who
	cannot see it.
-->
<script lang="ts">
	/** One mark has so much room, each way. */
	const CELL = 30;
	const COLUMNS = 24;
	const ROWS = 10;

	/** Most have answered. The same few have not in every drawing, so no two pictures differ. */
	function markAt(column: number, row: number): "tick" | "cross" | "ring" | "none" {
		const pick = (column * 37 + row * 101 + column * row * 7) % 19;
		if (pick === 0) return "cross";
		if (pick === 7) return "ring";
		return pick === 13 ? "none" : "tick";
	}

	const cells = Array.from({ length: COLUMNS * ROWS }, (_, i) => {
		const [column, row] = [i % COLUMNS, Math.floor(i / COLUMNS)];
		const [x, y] = [(column + 0.5) * CELL, (row + 0.5) * CELL];
		return { x, y, mark: markAt(column, row) };
	});

	/** All of one kind as one line, each drawn around its middle. */
	const drawn = (mark: string, around: (x: number, y: number) => string) =>
		cells
			.filter((cell) => cell.mark === mark)
			.map(({ x, y }) => around(x, y))
			.join("");

	const ticks = drawn("tick", (x, y) => `M${x - 5} ${y}l3.5 3.5 7-8`);
	const crosses = drawn("cross", (x, y) => `M${x - 4} ${y - 4}l8 8m0-8l-8 8`);
	const rings = cells.filter(({ mark }) => mark === "ring");
</script>

<div
	aria-hidden="true"
	class="backdrop pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 overflow-hidden"
>
	<!-- as wide as the page's content, so the roll is in the corner of that -->
	<div class="relative mx-auto h-full max-w-7xl">
		<!--
			The corner is smaller on a narrow screen, where the words of the page need the whole
			width. The marks stay as large as they are: less of them is seen.
		-->
		<div
			class="roll absolute top-0 right-0 h-24 w-[58vw] max-w-180 overflow-hidden md:h-75"
		>
			<svg
				width={COLUMNS * CELL}
				height={ROWS * CELL}
				class="absolute top-0 right-0 max-w-none fill-none stroke-current text-foreground/10"
				stroke-width="2.2"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d={ticks} />
				<path d={crosses} />
				{#each rings as { x, y } (`${x} ${y}`)}
					<circle cx={x} cy={y} r="4" />
				{/each}
			</svg>
		</div>
	</div>
</div>

<style>
	/*
		It goes out towards the title, which is at the left, and towards the page below. Of the
		colour only how solid it is counts.
	*/
	.roll {
		mask-image: radial-gradient(
			ellipse farthest-side at 100% 0,
			var(--stuic-color-foreground),
			color-mix(in srgb, var(--stuic-color-foreground) 45%, transparent) 50%,
			transparent
		);
	}

	.backdrop {
		background-image:
			radial-gradient(
				ellipse 52rem 20rem at 86% -5rem,
				color-mix(in srgb, var(--stuic-color-primary) 8%, transparent),
				transparent 72%
			),
			radial-gradient(
				ellipse 40rem 16rem at 28% -7rem,
				color-mix(in srgb, var(--stuic-color-accent) 6%, transparent),
				transparent 72%
			);
	}
</style>
