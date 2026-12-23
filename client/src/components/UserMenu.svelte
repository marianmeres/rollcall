<!-- Who is signed in, and the way out. An instance without people has nothing to sign out of. -->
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

	const login = $derived(session.actor?.name ?? "");
	const name = $derived(session.actor?.displayName ?? login);

	const items: DropdownMenuItem[] = $derived([
		{ type: "header", label: login },
		{
			type: "action",
			id: "sign-out",
			label: "Sign out",
			onSelect: () => void session.signOut().catch(noticeError),
		},
	]);
</script>

{#if session.boot?.auth === "users"}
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
{:else}
	<span class="max-w-24 truncate text-sm">{name}</span>
{/if}
