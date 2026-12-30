/**
 * What the words of the UI mean, and how what they name comes about: every explanation that
 * a "?" opens or a tooltip shows. They are all here, so that a word is explained in the same
 * way wherever it is.
 *
 * What an instance configures is taken from its options and never assumed: a lifecycle state
 * is only what its two flags say, whatever its name is.
 *
 * @module
 */

import type { Boot } from "./types.ts";

/** What the explanations need to know of the instance. */
export type HelpOptions = Pick<NonNullable<Boot["options"]>, "kinds" | "lifecycleStates">;

export interface Topic {
	title: string;
	/** A paragraph each. The first one says what it is, in case there is room for only that. */
	text: readonly string[];
	/** What there is of it, each with what it means. */
	terms?: readonly (readonly [term: string, meaning: string])[];
}

type TopicSource = Topic | ((options: HelpOptions) => Topic);

/** The first paragraph, for a topic that is a term of another one. */
const short = ({ text }: Topic): string => text[0] ?? "";

/** All of it, for one that is otherwise only in a tooltip, which a touch screen does not show. */
const whole = ({ text }: Topic): string => text.join(" ");

/** `Live or Retiring` */
const anyOf = (labels: readonly string[]): string =>
	labels.length < 2
		? labels.join("")
		: `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;

// --- what an endpoint can be ------------------------------------------------------------

const UP: Topic = {
	title: "Up",
	text: [
		"Its check passes, and nothing that it requires is down.",
		"A single failure may not change that yet: its check says how many in a row it takes.",
	],
};

const IMPAIRED: Topic = {
	title: "Impaired",
	text: [
		"Its own check passes, but something that it requires is down, directly or through others.",
		"It is over as soon as the cause is up again. The endpoint's page names the cause. What it depends on optionally does not count.",
	],
};

const DOWN: Topic = {
	title: "Down",
	text: [
		"Its check has failed several times in a row. The check says how many it takes.",
		"The first check that passes makes it up again.",
	],
};

const UNKNOWN: Topic = {
	title: "No result yet",
	text: [
		"Its check is new or was changed. It has not passed since, nor failed often enough to call the endpoint down.",
	],
};

const NOT_MONITORED: Topic = {
	title: "Not monitored",
	text: [
		"It has no check, so rollcall does not know how it is.",
		"An endpoint that is added with a URL gets a check by itself, and one without a URL gets none. A check can be added on the endpoint's page.",
	],
};

const zombie = ({ lifecycleStates }: HelpOptions): Topic => {
	const gone = lifecycleStates.filter((s) => s.zombieWhenUp).map((s) => s.label);
	return {
		title: "Zombie",
		text: [
			"Its check passes, although its lifecycle says that it should be gone.",
			gone.length > 0
				? `That is the lifecycle ${anyOf(gone)}. Shut the endpoint down, or give it another lifecycle.`
				: "This instance has no such lifecycle, so there is no zombie here.",
		],
	};
};

const NOT_TRIAGED: Topic = {
	title: "Not triaged",
	text: [
		"Nobody has chosen its lifecycle yet, as with every endpoint that is added without one.",
		"Until somebody does, rollcall does not know whether it should be up, and by itself it alerts nobody. Choose one with Edit on the endpoint's page.",
	],
};

const NO_OWNER: Topic = {
	title: "No owner",
	text: [
		"It has neither an app owner nor a deploy owner.",
		"So nobody knows whom to ask, and no owner gets a mail when it is down. Add one with Edit on the endpoint's page.",
	],
};

const FROZEN: Topic = {
	title: "Frozen",
	text: [
		"A freeze that runs now covers it, so it must not be deployed, restarted or shut down.",
		"A freeze covers the endpoints that it lists and all that they require. It ends at its time, or when a person ends it.",
	],
};

/** What follows from a lifecycle state, which is all in its two flags. */
export function meaningOf({
	alertWhenDown,
	zombieWhenUp,
}: Pick<
	HelpOptions["lifecycleStates"][number],
	"alertWhenDown" | "zombieWhenUp"
>): string {
	const alerts = alertWhenDown
		? "People are told when it is down."
		: "By itself it alerts nobody.";
	return zombieWhenUp ? `${alerts} While it is up, it is a zombie.` : alerts;
}

const lifecycle = ({ lifecycleStates }: HelpOptions): Topic => ({
	title: "Lifecycle",
	text: [
		"Where the endpoint is in its life. Somebody chooses it, and rollcall never changes it.",
		"It decides whether people are told of an outage, and whether an endpoint that is up is a zombie.",
	],
	terms: [
		...lifecycleStates.map((state) => [state.label, meaningOf(state)] as const),
		["not triaged", "Nobody has chosen one yet. By itself it alerts nobody."],
	],
});

// --- its fields -------------------------------------------------------------------------

const kind = ({ kinds }: HelpOptions): Topic => {
	const such = kinds.length > 0 ? `, such as ${anyOf(kinds)}` : "";
	return {
		title: "Kind",
		text: [
			`What sort of thing it is${such}. Any other word will do as well.`,
			"It is there to find and to sort by. rollcall treats every kind alike.",
		],
	};
};

const FOLDER: Topic = {
	title: "Folder",
	text: [
		"The one thing that it belongs to, such as a client or a project.",
		"A folder can be in another one: acme/shop is in acme, and the filter folder:acme finds both.",
	],
};

const TAGS: Topic = {
	title: "Tags",
	text: [
		"Words to group endpoints by. An endpoint can have many.",
		"A click on a tag in the overview adds it to the filter.",
	],
};

const OWNERS: Topic = {
	title: "Owners",
	text: [
		"Whom to ask. An owner is an email address, or any other text such as the name of a team.",
	],
	terms: [
		["App", "Decides whether it should exist, and what it does."],
		[
			"Deploy",
			"Can deploy and repair it. One with an email address gets the alerts by mail.",
		],
	],
};

const VERSION: Topic = {
	title: "Version",
	text: [
		"The version that runs, as a deploy script, the endpoint itself or its health check reported it last.",
		"A dash means that nobody has reported one.",
	],
};

const HOSTING: Topic = {
	title: "Hosting",
	text: [
		"Where it runs and how it gets there, in your own words: the host, the provider, the way it is deployed.",
	],
};

const LINKS: Topic = {
	title: "Links",
	text: ["Pages that belong to it, such as its repository, its logs or a dashboard."],
};

// --- all of them ------------------------------------------------------------------------

const TOPICS = {
	up: UP,
	impaired: IMPAIRED,
	down: DOWN,
	unknown: UNKNOWN,
	none: NOT_MONITORED,
	zombie,
	notTriaged: NOT_TRIAGED,
	noOwner: NO_OWNER,
	frozen: FROZEN,
	lifecycle,

	boxes: (options) => ({
		title: "The boxes",
		text: [
			"Each one counts the endpoints that ask for one kind of attention. An endpoint can be in several of them.",
			"A click on a box lists only its endpoints, and another click lists all of them again.",
		],
		terms: [
			["down", whole(DOWN)],
			["impaired", whole(IMPAIRED)],
			["zombie", whole(zombie(options))],
			["not triaged", whole(NOT_TRIAGED)],
			["no owner", whole(NO_OWNER)],
			["frozen now", whole(FROZEN)],
		],
	}),

	health: {
		title: "Health",
		text: ["What the checks have found. rollcall works it out, and nobody sets it."],
		terms: [
			["up", whole(UP)],
			["impaired", whole(IMPAIRED)],
			["down", whole(DOWN)],
			["no result yet", whole(UNKNOWN)],
			["not monitored", whole(NOT_MONITORED)],
		],
	},

	alerts: ({ lifecycleStates }) => {
		const alerting = lifecycleStates.filter((s) => s.alertWhenDown);
		const labels = alerting.map(({ label }) => label);
		return {
			title: "Who is told of an outage",
			text: [
				"When an endpoint stays down for a moment, one message goes out for the cause. It lists what is affected, and another message says when it is over.",
				labels.length > 0
					? `That happens only when the cause, or something that requires it, has the lifecycle ${anyOf(labels)}.`
					: "This instance has no lifecycle that alerts, so nobody is told.",
				"Messages need ntfy or mail to be set up for this instance. A mail also goes to the deploy owners of the cause.",
			],
		};
	},

	// --- the list ---

	filter: {
		title: "The filter",
		text: [
			"Every word has to be somewhere in the name, the id, the URL, a tag or an owner of an endpoint.",
			'A key with a value has to fit as a whole, such as kind:api. Of several values for one key one is enough, and every key has to fit. Quotes keep words together: owner:"Anna Nová".',
		],
		terms: [
			[
				"health:",
				"up, impaired, down, unknown for no result yet, or none for not monitored",
			],
			["lifecycle:", "the name of a lifecycle, or none for not triaged"],
			["kind:", "a kind"],
			["owner:", "the address, the name or the text of an owner"],
			["folder:", "a folder, with all the folders in it"],
			["tag:", "a tag"],
			["frozen:", "yes or no"],
			["check:", "the adapter of the check, such as http, or none"],
			["is:", "zombie, untriaged or unowned"],
		],
	},
	sort: {
		title: "The order",
		text: [
			"What is equal in the chosen order is sorted by name.",
			"The filter and the order are in the address of the page, so a link to it keeps both.",
		],
		terms: [
			[
				"attention",
				"What asks for attention comes first, in the order of the boxes.",
			],
			["name", "By name, or by id where there is no name."],
			["kind", "By kind. Those without one come last."],
			[
				"lifecycle",
				"In the order of the lifecycles. What is not triaged comes last.",
			],
		],
	},
	version: VERSION,
	columns: (options) => ({
		title: "The list",
		text: [
			"A click on an endpoint opens its page, where all of this can be changed.",
		],
		terms: [
			["Kind", whole(kind(options))],
			["Owners", whole(OWNERS)],
			["Tags", whole(TAGS)],
			["Version", whole(VERSION)],
		],
	}),

	// --- the fields of an endpoint ---

	kind,
	folder: FOLDER,
	tags: TAGS,
	owners: OWNERS,
	appOwners: {
		title: "App owners",
		text: [
			"Who decides whether it should exist, and what it does.",
			"An email address, or any other text such as the name of a team.",
		],
	},
	deployOwners: {
		title: "Deploy owners",
		text: [
			"Who can deploy and repair it.",
			"One with an email address gets the alerts by mail, when mail is set up. Any other text will do as well, but gets none.",
		],
	},
	hosting: HOSTING,
	links: LINKS,
	catalogFields: (options) => ({
		title: "Catalog",
		text: ["What the endpoint is. All of it can be changed with Edit, at the top."],
		terms: [
			["Kind", short(kind(options))],
			["Folder", short(FOLDER)],
			["Tags", short(TAGS)],
			["Hosting", short(HOSTING)],
			["Links", short(LINKS)],
		],
	}),
	metadata: {
		title: "Metadata",
		text: [
			"Keys and values that people keep here, for whatever has no field of its own.",
			"Scripts and AI agents can read them, and cannot change them.",
		],
	},
	agentMetadata: {
		title: "Agent metadata",
		text: [
			"Keys and values that scripts, AI agents and the health check keep here, such as version, commit and bootTime.",
			"A person can change them too, but the next report may overwrite that.",
		],
	},
	notes: {
		title: "Notes",
		text: [
			"What somebody needs to know who has never seen it: how to deploy it, how to roll it back, what to look out for. They are written in Markdown.",
			"Everyone who signs in can read them, and the log keeps what was there before. So never put a secret here, only where it is kept.",
		],
	},

	// --- the check ---

	check: {
		title: "Check",
		text: [
			"How rollcall finds out whether the endpoint is up: it asks at an interval, and looks at the answer.",
			"After a change of the check, the health begins anew with no result yet.",
		],
		terms: [
			[
				"Adapter",
				"What is asked, and what the answer has to be for the check to pass.",
			],
			[
				"Runs",
				"How often it asks, how long the answer may take, and how many failures in a row make the endpoint down.",
			],
			["Check now", "Runs the check at once. It counts like any other run."],
		],
	},
	downAfter: {
		title: "Down after",
		text: [
			"So many checks in a row have to fail before the endpoint is down.",
			"With a higher number a short hiccup is no outage, and a real one is noticed later.",
		],
	},
	uptime: {
		title: "Uptime",
		text: [
			"How much of the time it was up, out of the time it was known to be up or down.",
			"Time without a check or a result does not count. Time in which it was impaired counts as up, because its own check passed.",
			"The response times are those of the last 24 hours, with the slowest answer of every five minutes.",
		],
	},

	// --- what depends on what ---

	dependsOn: {
		title: "Depends on",
		text: [
			"What this endpoint needs, by id or by URL. It may also be something that is not in the catalog yet.",
		],
		terms: [
			[
				"required",
				"While it is down, this endpoint is impaired. A freeze of this endpoint covers it as well.",
			],
			["optional", "Good to know, and no more: it passes on neither of the two."],
		],
	},
	neededBy: {
		title: "Needed by",
		text: [
			"The endpoints that say that they depend on this one.",
			"It is the other side of their own list, so it is changed on their pages.",
		],
	},
	breaks: {
		title: "Breaks without it",
		text: [
			"All that suffers while this endpoint is down: whatever requires it, directly or through others.",
			"Look here before you restart it or shut it down.",
		],
	},
	dependencyViews: {
		title: "Tree and drawing",
		text: [
			"Both show the same. In the tree an endpoint is below everything that leads to it, so it can be there several times. In the drawing each one is there once.",
		],
		terms: [
			["depends on", "Below each endpoint is what it needs."],
			["needed by", "Below each endpoint is what needs it."],
		],
	},
	dependencyMarks: {
		title: "What is beside an endpoint",
		text: ["Next to its health and its freeze, the tree says how it is connected."],
		terms: [
			["required", "An outage passes through it, and so does a freeze."],
			["optional", "Neither of them does."],
			[
				"cycle, see above",
				"It is among the endpoints that led here, so the tree ends. They all need each other.",
			],
			[
				"not in the catalog",
				"An id or a URL that no endpoint has. It counts as soon as one has it.",
			],
		],
	},
	recentLog: {
		title: "Recent log",
		text: [
			"What happened to it last: who changed what, what its check found, and what scripts reported.",
		],
	},
	endpointActions: {
		title: "The buttons",
		text: ["What can be done with an endpoint."],
		terms: [
			["Check now", "Runs its check at once. It is there only with a check."],
			["Freeze…", "Says that it must not be touched for a while."],
			[
				"Edit",
				"Changes its name, its URL, its lifecycle, its owners and the like.",
			],
			[
				"Delete",
				"Takes it out of the catalog. Whatever runs there goes on running. Only a person can do it.",
			],
		],
	},

	// --- freezes ---

	freeze: {
		title: "What a freeze is",
		text: [
			"A time in which some endpoints must not be touched, for a demo for example. It covers the endpoints that it lists and all that they require.",
			"rollcall cannot stop a deploy. It tells every script that asks to stop, and it tells people when something was touched all the same.",
			"A script can go ahead with a reason. That is logged, and people are told.",
		],
	},
	freezeRights: {
		title: "Who may do what",
		text: [
			"People, and agents that may write, can create a freeze, extend it and change its text. Only a person can end it, cancel it or take an endpoint out of it.",
		],
	},
	frozenNow: {
		title: "Frozen now",
		text: [
			"The freezes that run at this moment. Each one ends by itself at its time, and End ends it at once.",
		],
	},
	upcoming: {
		title: "Upcoming",
		text: [
			"The freezes that begin later. Until then, they protect nothing.",
			"People are told when a freeze is created, and once more when it begins, if that is more than an hour later.",
		],
	},
	pastFreezes: {
		title: "Past",
		text: [
			"The last freezes that are over, that somebody ended, or that were cancelled.",
		],
	},
	forWhom: {
		title: "For whom",
		text: [
			"Who needs the endpoints to stay as they are.",
			"It is in the answer to every script that asks, and in the messages that go out.",
		],
	},
	freezeReason: {
		title: "Reason",
		text: [
			"Why nothing may change.",
			"It is on this page and in the answer to every script that asks, but not in the messages that go out.",
		],
	},

	// --- the log ---

	log: {
		title: "What is in the log",
		text: [
			"All that changed or happened, newest first: what people and agents did, what the checks found, what scripts reported, and which messages went out.",
			"The entries of an endpoint stay when it is deleted. A click on a summary opens its details, such as the values before and after.",
		],
	},
	logFilters: {
		title: "The filters",
		text: ["An entry has to fit all that is filled in."],
		terms: [
			["Actor", "Who did it, by the whole name. rollcall itself is one of them."],
			["Action", "A group of actions, such as Health or Freezes."],
			["Endpoint", "The whole id of an endpoint."],
			["Text", "Part of the summary, the actor, the action or the endpoint."],
		],
	},

	// --- agents ---

	agent: {
		title: "What an agent is",
		text: [
			"A script or an AI agent that uses the API with a token of its own, so the log says which one did what.",
			"Whatever its access, an agent cannot delete an endpoint, end a freeze, import a catalog or create another agent.",
		],
	},
	access: {
		title: "Access",
		text: ["What the agent may do."],
		terms: [
			["write", "Change the catalog, report deploys and create freezes."],
			["read", "Read everything, and change nothing."],
		],
	},
	lastSeen: {
		title: "Last seen",
		text: ["When it last sent a request, to the minute."],
	},
	token: {
		title: "Token",
		text: [
			"What the agent signs in with. It is shown once, when the agent is created.",
			"Revoke stops it for good. When a token is lost, revoke the agent and create another one with a new name.",
		],
	},

	// --- adding ---

	addLines: {
		title: "What to paste",
		text: [
			"One endpoint per line: a URL, a host such as shop.acme.example, or just a name.",
			"What has a URL is checked from then on. What has only a name is not monitored until somebody adds a check.",
		],
	},
	addIds: {
		title: "The id",
		text: [
			"It is made from the URL or the name, and scripts and dependencies use it.",
			"It cannot be changed later, so change it here if you want another one.",
		],
	},
	addResult: {
		title: "What is created",
		text: [
			"The list below the form says what would become of each line. Nothing is created before you press the button.",
			"A line whose id or URL is in the catalog already is left out, and nothing that is there is changed.",
		],
	},
	addDefaults: {
		title: "Applied to all",
		text: [
			"Every endpoint of this list gets these values. Each one can be changed later on its own page.",
		],
	},
} satisfies Record<string, TopicSource>;

export type TopicName = keyof typeof TOPICS;

export const TOPIC_NAMES = Object.keys(TOPICS) as TopicName[];

/** The explanation of something, as it is for this instance. */
export function topicOf(name: TopicName, options: HelpOptions | null): Topic {
	const source: TopicSource = TOPICS[name];
	if (typeof source !== "function") return source;
	return source(options ?? { kinds: [], lifecycleStates: [] });
}

/**
 * What a screen explains as a whole, behind the "?" beside its title. A part of a screen that
 * has a "?" of its own is left out, unless it is about what the screen is for.
 */
export const GUIDES = {
	overview: ["boxes", "health", "lifecycle", "columns", "filter", "sort", "alerts"],
	add: ["addLines", "addIds", "addResult"],
	endpoint: ["health", "zombie", "lifecycle", "frozen", "alerts", "endpointActions"],
	dependencies: ["dependencyViews", "dependencyMarks", "health", "frozen"],
	freezes: ["freeze", "freezeRights"],
	log: ["log", "logFilters"],
	agents: ["agent", "access", "lastSeen", "token"],
} as const satisfies Record<string, readonly TopicName[]>;

export type GuideName = keyof typeof GUIDES;
