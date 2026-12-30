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
	import Backdrop from "./components/Backdrop.svelte";
	import Logo from "./components/Logo.svelte";
	import SearchBox from "./components/SearchBox.svelte";
	import UserMenu from "./components/UserMenu.svelte";
	import { catalog } from "./lib/catalog.svelte.ts";
	import { dialogs, noticeError, notices } from "./lib/notices.ts";
	import { route } from "./lib/route.svelte.ts";
	import type { Screen } from "./lib/routes.ts";
	import { session } from "./lib/session.svelte.ts";
	import { version } from "./lib/version.svelte.ts";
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
	<!-- Below the threshold the links are in a menu. What scrolls below it is seen, blurred. -->
	<!--
		The page shows through, blurred. The blur is on a layer behind the header's content and
		not on the header: there it would hold in place what the header opens over the whole
		screen, which is its menu on a phone.
	-->
	<Header
		{items}
		collapseThreshold={1240}
		class="relative isolate border-b border-border before:absolute before:inset-0 before:-z-10 before:backdrop-blur-md"
	>
		{#snippet logo()}
			<!-- The mark is in the line of the name, so the two are cut as one text. -->
			<a href="#/" class="truncate text-lg font-semibold">
				<Logo
					class="relative -top-px mr-2 inline-block size-7 align-middle"
				/>{session.boot?.instanceName}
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

<!-- What there is instead of the screens, and the one thing to do about it, if there is one. -->
{#snippet instead(
	title: string,
	description?: string,
	action?: string,
	onclick?: () => unknown,
)}
	<main class="relative isolate grid min-h-dvh place-items-center p-4">
		<Backdrop />
		<div class="panel w-full max-w-md">
			{#snippet mark()}
				<Logo class="size-10" />
			{/snippet}
			{#if action}
				<EmptyState
					{title}
					{description}
					renderIcon={mark}
					classIcon="opacity-100"
				>
					{#snippet actions()}
						<Button {onclick}>{action}</Button>
					{/snippet}
				</EmptyState>
			{:else}
				<EmptyState
					{title}
					{description}
					renderIcon={mark}
					classIcon="opacity-100"
				/>
			{/if}
		</div>
	</main>
{/snippet}

{#snippet update()}
	<div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
		<p>
			There is a new version of rollcall. Reload the page to get it. Anything you
			have not saved will be lost.
		</p>
		<Button size="sm" onclick={() => location.reload()}>Reload</Button>
	</div>
{/snippet}

{#if session.actor}
	<!-- The backdrop is as wide as the window, and behind all that the screen holds. -->
	<AppShellSimple
		{header}
		class="relative isolate"
		mainClass="mx-auto w-full max-w-7xl min-w-0 p-4 pb-12 md:p-6 md:pb-16"
	>
		<Backdrop />
		{#if version.isOld}
			<!-- It asks and does not reload by itself: somebody may be typing. -->
			<DismissibleMessage message={update} intent="info" onDismiss={false} />
		{/if}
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
	{@render instead("Taking you to the sign-in page")}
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
