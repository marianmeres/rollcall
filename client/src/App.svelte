<!-- The frame of every screen, and which screen is in it. -->
<script lang="ts">
	import {
		AlertConfirmPrompt,
		AppShellSimple,
		Button,
		DismissibleMessage,
		EmptyState,
		Header,
		type HeaderNavItem,
		Notifications,
	} from "@marianmeres/stuic";
	import SearchBox from "./components/SearchBox.svelte";
	import UserMenu from "./components/UserMenu.svelte";
	import { catalog } from "./lib/catalog.svelte.ts";
	import { dialogs, noticeError, notices } from "./lib/notices.ts";
	import { route } from "./lib/route.svelte.ts";
	import type { Screen } from "./lib/routes.ts";
	import { session } from "./lib/session.svelte.ts";
	import AddEndpoints from "./screens/AddEndpoints.svelte";
	import Agents from "./screens/Agents.svelte";
	import Dependencies from "./screens/Dependencies.svelte";
	import Endpoint from "./screens/Endpoint.svelte";
	import Freezes from "./screens/Freezes.svelte";
	import Log from "./screens/Log.svelte";
	import Overview from "./screens/Overview.svelte";
	import Settings from "./screens/Settings.svelte";
	import Transfer from "./screens/Transfer.svelte";

	const TITLES: Record<Screen, string> = {
		overview: "Overview",
		add: "Add endpoints",
		endpoint: "Endpoint",
		dependencies: "Dependencies",
		freezes: "Freezes",
		log: "Log",
		agents: "Agents",
		transfer: "Import / export",
		settings: "Settings",
		unknown: "There is no such page",
	};

	const LINKS: { screen: Screen; href: string }[] = [
		{ screen: "overview", href: "#/" },
		{ screen: "dependencies", href: "#/dependencies" },
		{ screen: "freezes", href: "#/freezes" },
		{ screen: "log", href: "#/log" },
		{ screen: "agents", href: "#/agents" },
		{ screen: "transfer", href: "#/transfer" },
	];

	const { screen, id } = $derived(route.current);

	const items: HeaderNavItem[] = $derived(
		LINKS.map((link) => ({
			id: link.screen,
			label: TITLES[link.screen],
			href: link.href,
			active: link.screen === screen,
		})),
	);

	const title = $derived.by(() => {
		const name = session.boot?.instanceName ?? "rollcall";
		return session.actor ? `${id ?? TITLES[screen]} · ${name}` : name;
	});

	/** Who is signed in without access: the name, with the address where there is one. */
	const refused = $derived.by(() => {
		const { name, email } = session.boot?.refused ?? {};
		return email ? `${name} (${email})` : name;
	});

	// the catalog is asked for only while somebody is signed in, and is forgotten after that
	const refreshSec = $derived(session.options?.refreshSec);
	$effect(() => {
		if (refreshSec === undefined) return;
		catalog.start(refreshSec);
		return () => catalog.stop();
	});

	// another screen starts at its top
	$effect(() => {
		void [screen, id];
		window.scrollTo(0, 0);
	});
</script>

<svelte:head>
	<title>{title}</title>
</svelte:head>

{#snippet header()}
	<!-- Below the threshold the links are in a menu. -->
	<Header {items} collapseThreshold={1240} class="border-border border-b">
		{#snippet logo()}
			<a href="#/" class="truncate text-lg font-semibold">
				{session.boot?.instanceName}
			</a>
		{/snippet}
		{#snippet avatar()}
			<div class="flex items-center gap-1 sm:gap-2">
				<SearchBox />
				<UserMenu />
			</div>
		{/snippet}
	</Header>
{/snippet}

<!-- What there is instead of the screens, and the one thing to do about it. -->
{#snippet instead(
	title: string,
	description: string,
	action: string,
	onclick: () => unknown,
)}
	<main class="grid min-h-dvh place-items-center p-4">
		<EmptyState {title} {description}>
			{#snippet actions()}
				<Button {onclick}>{action}</Button>
			{/snippet}
		</EmptyState>
	</main>
{/snippet}

{#if session.actor}
	<AppShellSimple {header} mainClass="mx-auto w-full max-w-7xl min-w-0 p-4 md:p-6">
		{#if catalog.error}
			<DismissibleMessage
				message={`What you see may be out of date. ${catalog.error}`}
				intent="warning"
				onDismiss={false}
				forceAsHtml={false}
			/>
		{/if}
		{#if screen === "overview"}
			<Overview />
		{:else if screen === "add"}
			<AddEndpoints />
		{:else if screen === "endpoint" && id !== null}
			<Endpoint {id} />
		{:else if screen === "dependencies"}
			<Dependencies {id} />
		{:else if screen === "freezes"}
			<Freezes />
		{:else if screen === "log"}
			<Log />
		{:else if screen === "agents"}
			<Agents />
		{:else if screen === "transfer"}
			<Transfer />
		{:else if screen === "settings"}
			<Settings />
		{:else}
			<EmptyState title={TITLES.unknown}>
				{#snippet actions()}
					<Button href="#/">Overview</Button>
				{/snippet}
			</EmptyState>
		{/if}
	</AppShellSimple>
{:else if refused && session.boot}
	{@render instead(
		`You may not use ${session.boot.instanceName}`,
		`You are signed in as ${refused}, who has no access to it.`,
		"Sign out",
		() => void session.signOut().catch(noticeError),
	)}
{:else if session.boot}
	<main class="grid min-h-dvh place-items-center p-4">
		<EmptyState title="Taking you to the sign-in page" />
	</main>
{:else if session.error}
	{@render instead("rollcall cannot be opened", session.error, "Try again", () =>
		session.start(),
	)}
{/if}

<!-- At the bottom, because at the top they would cover the header. -->
<Notifications
	notifications={notices}
	posY="bottom"
	posYMobile="bottom"
	forceAsHtml={false}
/>
<!-- Shows its texts as HTML; `confirm` in lib/notices.ts escapes them. -->
<AlertConfirmPrompt acp={dialogs} />
