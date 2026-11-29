<script lang="ts">
	import { goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import AuthControls from '#lib/auth/AuthControls.svelte';
	import { session } from '#lib/auth/session.svelte.ts';
	import mark from '#lib/assets/unblock-mark.svg';
	import { parseRepoInput } from '#lib/github';
	import type { FetchScope } from '#lib/github';
	import Drawer from '#lib/ui/Drawer.svelte';
	import Icon from '#lib/ui/Icon.svelte';

	let repoInput = $state('');
	let scope = $state<FetchScope>('open');
	let repoField = $state<HTMLInputElement | null>(null);
	let attempted = $state(false);
	let authOpen = $state(page.url.searchParams.get('auth') === 'error');

	let trimmedRepoInput = $derived(repoInput.trim());
	let parsedInput = $derived(trimmedRepoInput === '' ? null : parseRepoInput(trimmedRepoInput));
	let inputError = $derived(trimmedRepoInput !== '' && parsedInput === null);
	let showInputError = $derived(inputError || (attempted && !parsedInput));
	let authNext = $derived(page.url.pathname + page.url.search);
	let signedInLabel = $derived(session.user ? `@${session.user.login}` : 'Sign in');

	function openBoard(): boolean {
		const target = parsedInput;
		if (!target) {
			attempted = true;
			repoField?.focus();
			return false;
		}
		attempted = false;
		void goto(
			resolve(`/[owner]/[repo]?scope=${scope}`, { owner: target.owner, repo: target.repo })
		);
		return true;
	}

	function openAuth(): void {
		authOpen = true;
	}

	function closeAuth(): void {
		authOpen = false;
		if (!page.url.searchParams.has('auth') && !page.url.searchParams.has('reason')) return;
		void replaceState(resolve('/'), page.state);
	}
</script>

<svelte:head>
	<title>unblock — GitHub issue dependencies</title>
	<meta name="theme-color" content="#f5f2ee" />
	<meta
		name="description"
		content="Paste a public GitHub repository to see its issues, the blockers GitHub records between them, and the pull requests attached to each."
	/>
</svelte:head>

<div class="home">
	<header class="masthead">
		<a class="brand" href={resolve('/')} aria-label="unblock home">
			<img src={mark} alt="" width="20" height="20" />
			<span>unblock</span>
		</a>
		{#if session.loading || session.configured || session.user}
			<button
				type="button"
				class="account"
				class:is-user={session.user}
				aria-haspopup="dialog"
				aria-expanded={authOpen}
				onclick={openAuth}
			>
				{#if session.user}
					{#if session.user.avatarUrl}
						<img
							class="account-avatar"
							src={session.user.avatarUrl}
							alt=""
							referrerpolicy="no-referrer"
						/>
					{/if}
					<span class="account-name">{signedInLabel}</span>
				{:else}
					<Icon name="github" size={15} />
					<span>Sign in</span>
				{/if}
			</button>
		{/if}
	</header>

	<main class="entry-stage">
		<div class="entry">
			<h1>See what’s blocking your GitHub issues.</h1>
			<p class="lede">
				Paste a repository to see its issues, the blockers GitHub records between them, and the pull
				requests attached to each.
			</p>

			<form
				class="repo-form"
				onsubmit={(event) => {
					event.preventDefault();
					openBoard();
				}}
			>
				<div class="field">
					<Icon name="github" size={16} />
					<input
						id="repository"
						type="text"
						aria-label="Repository"
						placeholder="owner/repo"
						inputmode="url"
						autocapitalize="none"
						autocomplete="off"
						autocorrect="off"
						spellcheck="false"
						enterkeyhint="go"
						bind:this={repoField}
						aria-describedby="repository-hint"
						aria-invalid={showInputError}
						bind:value={repoInput}
					/>
				</div>
				<button type="submit" class="open-board">Open board</button>
			</form>

			<div class="form-meta">
				<fieldset class="scope">
					<legend class="sr-only">Issue scope</legend>
					<button
						type="button"
						class="scope-option"
						aria-pressed={scope === 'open'}
						onclick={() => (scope = 'open')}
					>
						Open issues
					</button>
					<button
						type="button"
						class="scope-option"
						aria-pressed={scope === 'all'}
						onclick={() => (scope = 'all')}
					>
						All issues
					</button>
				</fieldset>
				<p id="repository-hint" class="hint" aria-live="polite">
					{#if parsedInput}
						Opening <span class="hint-value">{parsedInput.owner}/{parsedInput.repo}</span>
					{:else if showInputError}
						<span class="hint-error">Enter owner/repo or a GitHub URL.</span>
					{:else}
						Public repositories need no account.
					{/if}
				</p>
			</div>
		</div>
	</main>

	<footer class="foot">
		<p>Issue data from the GitHub API.</p>
		<a href={resolve('/debug')}>Data check</a>
	</footer>
</div>

<Drawer
	open={authOpen}
	onclose={closeAuth}
	label={session.user ? 'GitHub account' : 'Sign in with GitHub'}
	width={420}
>
	{#snippet header()}
		<div class="auth-head">
			<div>
				<h2 class="auth-title">
					{session.user ? 'GitHub account' : 'Sign in with GitHub'}
				</h2>
				<p class="auth-subtitle">
					{session.user
						? 'Manage access and your session.'
						: 'Private repositories, editing and higher limits.'}
				</p>
			</div>
		</div>
	{/snippet}

	<div class="auth-body">
		<AuthControls
			next={authNext}
			showPrivateChoice
			showUnavailable
			onsignout={() => (authOpen = false)}
		/>
	</div>
</Drawer>

<style>
	.home {
		display: flex;
		flex-direction: column;
		min-height: 100dvh;
		background: var(--color-canvas);
		color: var(--color-ink);
	}

	.masthead {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		width: 100%;
		max-width: 1160px;
		margin: 0 auto;
		padding: max(18px, env(safe-area-inset-top, 0px)) max(32px, env(safe-area-inset-right, 0px))
			18px max(32px, env(safe-area-inset-left, 0px));
	}

	.brand {
		display: inline-flex;
		align-items: center;
		gap: 9px;
		border-radius: 6px;
		color: var(--color-ink);
		font-size: 14px;
		font-weight: 600;
		letter-spacing: -0.015em;
		text-decoration: none;
	}

	.brand img {
		display: block;
		width: 20px;
		height: 20px;
	}

	.brand:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 4px;
	}

	@media (hover: hover) and (pointer: fine) {
		.brand:hover span {
			text-decoration: underline;
			text-decoration-thickness: 1px;
			text-underline-offset: 3px;
		}
	}

	.account {
		display: inline-flex;
		height: 36px;
		align-items: center;
		gap: 7px;
		padding: 0 12px;
		border: 1px solid #0b0b0b;
		border-radius: 7px;
		background: #0b0b0b;
		color: var(--color-paper);
		font-family: var(--font-sans);
		font-size: 12.5px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color 140ms ease,
			border-color 140ms ease,
			color 140ms ease,
			transform 100ms ease;
	}

	.account.is-user {
		padding: 0 10px 0 5px;
		border-color: var(--color-line);
		border-radius: 999px;
		background: var(--color-paper);
		color: var(--color-muted);
	}

	.account-name {
		max-width: 120px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.account:focus-visible {
		border-radius: 7px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 3px;
	}

	.account.is-user:focus-visible {
		border-radius: 999px;
	}

	.account:active {
		transform: scale(0.985);
	}

	.account-avatar {
		width: 22px;
		height: 22px;
		border-radius: 999px;
		object-fit: cover;
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--color-warm) 70%, transparent);
	}

	.entry-stage {
		display: flex;
		flex: 1;
		justify-content: center;
		padding: 40px max(32px, env(safe-area-inset-right, 0px)) 56px
			max(32px, env(safe-area-inset-left, 0px));
	}

	.entry {
		width: 100%;
		max-width: 520px;
		margin-top: clamp(24px, 9vh, 96px);
	}

	.entry h1 {
		margin: 0;
		font-size: clamp(1.9rem, 3.2vw, 2.45rem);
		font-weight: 500;
		letter-spacing: -0.038em;
		line-height: 1.08;
		text-wrap: balance;
	}

	.lede {
		max-width: 50ch;
		margin: 16px 0 0;
		color: var(--color-muted);
		font-size: 15px;
		line-height: 1.62;
		text-wrap: pretty;
	}

	.repo-form {
		display: flex;
		gap: 8px;
		margin-top: 32px;
	}

	.field {
		display: flex;
		flex: 1;
		min-width: 0;
		align-items: center;
		gap: 9px;
		height: 48px;
		padding: 0 14px;
		border: 1px solid var(--color-warm);
		border-radius: 9px;
		background: var(--color-paper);
		box-shadow: 0 1px 1px rgb(16 16 16 / 0.03);
		transition:
			border-color 140ms ease,
			box-shadow 140ms ease;
	}

	.field:focus-within {
		border-color: color-mix(in oklab, var(--color-brand) 55%, transparent);
		box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-brand) 13%, transparent);
	}

	.field :global(svg) {
		flex: none;
		color: var(--color-quiet);
	}

	.field input {
		width: 100%;
		min-width: 0;
		height: 100%;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-ink);
		font-family: var(--font-sans);
		font-size: 14px;
		outline: none;
	}

	.field input::placeholder {
		color: var(--color-quiet);
	}

	.field input[aria-invalid='true'] {
		color: #a9272a;
	}

	.open-board {
		flex: none;
		height: 48px;
		padding: 0 20px;
		border: 0;
		border-radius: 9px;
		background: var(--color-brand-strong);
		color: var(--color-paper);
		font-family: inherit;
		font-size: 14px;
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color 140ms ease,
			transform 100ms ease;
	}

	.open-board:active {
		transform: scale(0.985);
	}

	.open-board:focus-visible {
		outline: 2px solid var(--color-brand);
		outline-offset: 2px;
	}

	.form-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px 20px;
		margin-top: 15px;
	}

	.scope {
		display: inline-flex;
		align-items: center;
		gap: 18px;
		margin: 0;
		padding: 0;
		border: 0;
	}

	.scope-option {
		min-height: 26px;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-quiet);
		font-family: inherit;
		font-size: 12.5px;
		cursor: pointer;
		transition: color 120ms ease;
	}

	.scope-option[aria-pressed='true'] {
		color: var(--color-ink);
		font-weight: 500;
		text-decoration: underline;
		text-decoration-thickness: 1px;
		text-underline-offset: 4px;
	}

	.scope-option:focus-visible {
		border-radius: 3px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 3px;
	}

	.hint {
		margin: 0;
		color: var(--color-quiet);
		font-size: 11.5px;
		line-height: 1.5;
	}

	.hint-value {
		color: var(--color-muted);
		font-weight: 500;
	}

	.hint-error {
		color: #a9272a;
	}

	.foot {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: space-between;
		gap: 16px;
		width: 100%;
		max-width: 1160px;
		margin: 0 auto;
		padding: 16px max(32px, env(safe-area-inset-right, 0px))
			max(22px, env(safe-area-inset-bottom, 0px)) max(32px, env(safe-area-inset-left, 0px));
		color: var(--color-quiet);
		font-size: 11px;
	}

	.foot p {
		margin: 0;
	}

	.foot a {
		display: inline-flex;
		align-items: center;
		min-height: 24px;
		border-radius: 3px;
		color: var(--color-muted);
		text-decoration: none;
	}

	.foot a:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 3px;
	}

	.auth-head {
		padding-right: 20px;
	}

	.auth-title {
		margin: 0;
		color: var(--color-ink);
		font-size: 16px;
		font-weight: 600;
		letter-spacing: -0.02em;
		line-height: 1.3;
	}

	.auth-subtitle {
		margin: 3px 0 0;
		color: var(--color-muted);
		font-size: 12px;
		line-height: 1.45;
	}

	.auth-body {
		display: flex;
		flex-direction: column;
		gap: 16px;
	}

	@media (max-width: 640px) {
		.masthead {
			padding: max(14px, env(safe-area-inset-top, 0px)) max(20px, env(safe-area-inset-right, 0px))
				14px max(20px, env(safe-area-inset-left, 0px));
		}

		.entry-stage {
			padding: 24px max(20px, env(safe-area-inset-right, 0px)) 40px
				max(20px, env(safe-area-inset-left, 0px));
		}

		.entry {
			margin-top: clamp(16px, 6vh, 48px);
		}

		.repo-form {
			flex-direction: column;
			gap: 10px;
			margin-top: 28px;
		}

		.field {
			flex: none;
			height: 48px;
		}

		.open-board {
			width: 100%;
		}

		.form-meta {
			flex-direction: column;
			align-items: flex-start;
			gap: 8px;
		}

		.foot {
			padding: 16px max(20px, env(safe-area-inset-right, 0px))
				max(22px, env(safe-area-inset-bottom, 0px)) max(20px, env(safe-area-inset-left, 0px));
		}
	}

	@media (hover: hover) and (pointer: fine) {
		.account:not(.is-user):hover {
			border-color: #242424;
			background: #242424;
		}

		.account.is-user:hover {
			border-color: var(--color-warm);
			color: var(--color-ink);
		}

		.open-board:hover {
			background: var(--color-brand-deep);
		}

		.scope-option:hover {
			color: var(--color-ink);
		}

		.foot a:hover {
			color: var(--color-ink);
			text-decoration: underline;
			text-underline-offset: 2px;
		}
	}

	@media (pointer: coarse) {
		.brand,
		.scope-option,
		.foot a {
			min-height: 44px;
		}

		.account {
			height: 44px;
		}

		.field input {
			font-size: 16px;
		}

		.open-board {
			height: 48px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.account,
		.field,
		.open-board,
		.scope-option {
			transition: none;
		}

		.open-board:active {
			transform: none;
		}
	}
</style>
