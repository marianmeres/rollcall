<!-- What a visitor sees when the instance has people and none of them is signed in here. -->
<script lang="ts">
	import { Button, DismissibleMessage, FieldInput, H } from "@marianmeres/stuic";
	import { errorText } from "../lib/api.ts";
	import { session } from "../lib/session.svelte.ts";

	let login = $state("");
	let password = $state("");
	let error: string | null = $state(null);
	let isBusy = $state(false);

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (isBusy) return;
		isBusy = true;
		error = null;
		try {
			await session.signIn(login, password);
		} catch (e) {
			error = errorText(e);
		} finally {
			isBusy = false;
		}
	}
</script>

<main class="grid min-h-dvh place-items-center p-4">
	<form class="w-full max-w-sm" onsubmit={submit}>
		<H level={1} class="mb-6 text-center wrap-anywhere">
			{session.boot?.instanceName}
		</H>
		<DismissibleMessage
			message={error}
			intent="destructive"
			onDismiss={false}
			forceAsHtml={false}
		/>
		<FieldInput
			bind:value={login}
			class="mb-4"
			label="Login"
			name="login"
			autocomplete="username"
			autocapitalize="none"
			spellcheck={false}
			required
		/>
		<!-- A space at the end of a password belongs to it. -->
		<FieldInput
			bind:value={password}
			class="mb-6"
			label="Password"
			type="password"
			name="password"
			autocomplete="current-password"
			useTrim={false}
			required
		/>
		<Button type="submit" intent="primary" class="w-full" disabled={isBusy}>
			Sign in
		</Button>
	</form>
</main>
