<!--
	Who is signed in, the way to the settings, and the way out. An open instance has nothing to
	sign out of.
-->
<script lang="ts">
	import {
		Button,
		DropdownMenu,
		type DropdownMenuItem,
		iconChevronDown,
		iconUser,
	} from "@marianmeres/stuic";
	import { noticeError } from "../lib/notices.ts";
	import { session } from "../lib/session.svelte.ts";

	const name = $derived(session.actor?.displayName ?? session.actor?.name ?? "");

	const signOut: DropdownMenuItem = {
		type: "action",
		id: "sign-out",
		label: "Sign out",
		onSelect: () => void session.signOut().catch(noticeError),
	};

	const items: DropdownMenuItem[] = $derived([
		{ type: "header", label: session.actor?.email ?? name },
		{ type: "action", id: "settings", label: "Settings", href: "#/settings" },
		...(session.boot?.auth === "users" ? [signOut] : []),
	]);
</script>

<DropdownMenu {items} position="bottom-span-left">
	{#snippet trigger({ toggle, triggerProps })}
		<Button
			variant="ghost"
			size="sm"
			aria-label={`Account of ${name}`}
			onclick={toggle}
			{...triggerProps}
		>
			<!-- A phone has no room for the name, which is in the menu too. -->
			<span class="sm:hidden">{@html iconUser({ size: 20 })}</span>
			<span class="max-w-48 truncate max-sm:hidden">{name}</span>
			{@html iconChevronDown({ size: 16 })}
		</Button>
	{/snippet}
</DropdownMenu>
