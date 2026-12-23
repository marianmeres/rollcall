/**
 * Moments and shares as a person reads them. Moments are in the browser's time zone.
 *
 * @module
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The clocks of the server and the browser differ a little, so "in 2 s" would be wrong. */
const NOW_MS = 5 * SECOND;

const UNITS = [
	{ ms: SECOND, name: "s", below: MINUTE },
	{ ms: MINUTE, name: "min", below: HOUR },
	{ ms: HOUR, name: "h", below: 2 * DAY },
	{ ms: DAY, name: "d", below: Number.POSITIVE_INFINITY },
];

const PARTS = new Intl.DateTimeFormat("en-US", {
	weekday: "short",
	day: "numeric",
	month: "short",
	year: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

/**
 * How long ago it was, or how long until it is: `20 s ago`, `in 3 d`.
 *
 * @param iso as the API writes a time.
 */
export function relativeTime(iso: string, now: number): string {
	const ms = Date.parse(iso) - now;
	const distance = Math.abs(ms);
	if (distance < NOW_MS) return "now";
	const unit = UNITS.find(({ below }) => distance < below);
	if (!unit) return iso;
	const amount = `${Math.floor(distance / unit.ms)} ${unit.name}`;
	return ms < 0 ? `${amount} ago` : `in ${amount}`;
}

/** The day and the hour: `Thu 24 Dec 17:00`, with the year when it is not this one. */
export function absoluteTime(iso: string, now: number): string {
	const { weekday, day, month, year, hour, minute } = partsOf(Date.parse(iso));
	const thisYear = partsOf(now).year;
	const date = [weekday, day, month, ...(year === thisYear ? [] : [year])].join(" ");
	return `${date} ${hour}:${minute}`;
}

/**
 * A share from 0 to 1 in percent: `99.9 %`. It is cut and not rounded, so that only what was
 * up all the time is `100 %`.
 */
export function percentage(share: number): string {
	// the small addition undoes what multiplying takes away: 0.57 * 1000 is below 570
	return `${Math.floor(share * 1000 + 1e-6) / 10} %`;
}

function partsOf(time: number): Record<string, string> {
	return Object.fromEntries(
		PARTS.formatToParts(time).map(({ type, value }) => [type, value]),
	);
}
