<script lang="ts">
	import { onMount } from 'svelte';
	import { goto, replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import AuthControls from '#lib/auth/AuthControls.svelte';
	import { session } from '#lib/auth/session.svelte.ts';
	import mark from '#lib/assets/unblock-mark.svg';
	import { parseRepoInput } from '#lib/github';
	import type { FetchScope } from '#lib/github';
	import { recents } from '#lib/github/recents.svelte.ts';
	import type { RecentRepo } from '#lib/github/recents.svelte.ts';
	import Drawer from '#lib/ui/Drawer.svelte';
	import Icon from '#lib/ui/Icon.svelte';

	let repoInput = $state('');
	let scope = $state<FetchScope>('open');
	let repoField = $state<HTMLInputElement | null>(null);
	let attempted = $state(false);
	let authOpen = $state(page.url.searchParams.get('auth') === 'error');
	let fieldFocused = $state(false);
	let recentsDismissed = $state(false);
	let activeRecent = $state(-1);
	let closeTimer: ReturnType<typeof setTimeout> | null = null;

	let trimmedRepoInput = $derived(repoInput.trim());
	let parsedInput = $derived(trimmedRepoInput === '' ? null : parseRepoInput(trimmedRepoInput));
	let inputError = $derived(trimmedRepoInput !== '' && parsedInput === null);
	let showInputError = $derived(inputError || (attempted && !parsedInput));
	let authNext = $derived(page.url.pathname + page.url.search);
	let signedInLabel = $derived(session.user ? `@${session.user.login}` : 'Sign in');
	let recentMatches = $derived.by(() => {
		const query = trimmedRepoInput.toLowerCase();
		if (!query) return recents.items;
		return recents.items.filter((recent) =>
			`${recent.owner}/${recent.repo}`.toLowerCase().includes(query)
		);
	});
	let showRecents = $derived(fieldFocused && !recentsDismissed && recentMatches.length > 0);

	onMount(() => {
		recents.hydrate();
	});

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

	function openRecent(recent: RecentRepo): void {
		attempted = false;
		repoInput = `${recent.owner}/${recent.repo}`;
		recentsDismissed = true;
		void goto(
			resolve(`/[owner]/[repo]?scope=${recent.scope}`, { owner: recent.owner, repo: recent.repo })
		);
	}

	function handleFieldFocus(): void {
		if (closeTimer !== null) {
			clearTimeout(closeTimer);
			closeTimer = null;
		}
		fieldFocused = true;
		recentsDismissed = false;
		activeRecent = -1;
	}

	function handleFieldFocusOut(event: FocusEvent): void {
		const next = event.relatedTarget;
		if (
			next instanceof Node &&
			event.currentTarget instanceof Node &&
			event.currentTarget.contains(next)
		) {
			return;
		}
		activeRecent = -1;
		if (closeTimer !== null) clearTimeout(closeTimer);
		// Let an option's pointer sequence finish before unmounting the panel.
		closeTimer = setTimeout(() => {
			closeTimer = null;
			fieldFocused = false;
		}, 0);
	}

	function handleFieldInput(): void {
		activeRecent = -1;
		recentsDismissed = false;
	}

	function handleFieldKeydown(event: KeyboardEvent): void {
		if (event.key === 'ArrowDown') {
			if (recentMatches.length === 0) return;
			event.preventDefault();
			recentsDismissed = false;
			activeRecent = activeRecent >= recentMatches.length - 1 ? 0 : activeRecent + 1;
			return;
		}
		if (event.key === 'ArrowUp') {
			if (recentMatches.length === 0) return;
			event.preventDefault();
			recentsDismissed = false;
			activeRecent = activeRecent <= 0 ? recentMatches.length - 1 : activeRecent - 1;
			return;
		}
		if (event.key === 'Enter') {
			const recent = showRecents && activeRecent >= 0 ? recentMatches[activeRecent] : undefined;
			if (!recent) return;
			event.preventDefault();
			openRecent(recent);
			return;
		}
		if (event.key === 'Escape' && showRecents) {
			event.preventDefault();
			recentsDismissed = true;
			activeRecent = -1;
		}
	}

	function keepFieldFocus(event: MouseEvent): void {
		event.preventDefault();
	}

	function clearRecents(): void {
		recents.clear();
		activeRecent = -1;
		repoField?.focus();
	}

	function recentKey(recent: RecentRepo): string {
		return `${recent.owner}/${recent.repo}`.toLowerCase();
	}

	function relativeAge(openedAt: number): string {
		const minutes = Math.max(0, Math.floor((Date.now() - openedAt) / 60_000));
		if (minutes < 1) return 'now';
		if (minutes < 60) return `${minutes}m`;
		const hours = Math.floor(minutes / 60);
		if (hours < 24) return `${hours}h`;
		const days = Math.floor(hours / 24);
		if (days < 7) return `${days}d`;
		const weeks = Math.floor(days / 7);
		if (weeks < 5) return `${weeks}w`;
		const months = Math.floor(days / 30);
		if (months < 12) return `${months}mo`;
		return `${Math.floor(days / 365)}y`;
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
	<title>unblock — GitHub issue dependencies and project boards</title>
	<meta name="theme-color" content="#f5f2ee" />
	<meta
		name="description"
		content="Paste a public GitHub repository to see its issues, the blockers GitHub records between them, the pull requests attached to each, and its GitHub Projects board."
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
				requests attached to each. Sign in to open its GitHub Projects board and work the cards.
			</p>

			<form
				class="repo-form"
				onsubmit={(event) => {
					event.preventDefault();
					openBoard();
				}}
			>
				<div class="field-wrap" onfocusout={handleFieldFocusOut}>
					<div class="field">
						<Icon name="github" size={16} />
						<input
							id="repository"
							type="text"
							role="combobox"
							aria-label="Repository"
							aria-autocomplete="list"
							aria-expanded={showRecents}
							aria-controls={showRecents ? 'recent-repositories' : undefined}
							aria-activedescendant={showRecents && activeRecent >= 0
								? `recent-repository-${activeRecent}`
								: undefined}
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
							onfocus={handleFieldFocus}
							oninput={handleFieldInput}
							onkeydown={handleFieldKeydown}
						/>
					</div>

					{#if showRecents}
						<div class="recents">
							<div class="recents-head">
								<span class="recents-label" id="recents-label">Recent</span>
								<button
									type="button"
									class="recents-clear"
									aria-label="Clear recent repositories"
									onmousedown={keepFieldFocus}
									onclick={clearRecents}
								>
									Clear
								</button>
							</div>
							<div
								id="recent-repositories"
								class="recents-list"
								role="listbox"
								aria-labelledby="recents-label"
							>
								{#each recentMatches as recent, index (recentKey(recent))}
									<button
										type="button"
										id={`recent-repository-${index}`}
										class={['recents-item', { 'is-active': activeRecent === index }]}
										role="option"
										aria-selected={activeRecent === index}
										tabindex="-1"
										onmousedown={keepFieldFocus}
										onmouseenter={() => (activeRecent = index)}
										onclick={() => openRecent(recent)}
									>
										<Icon name="github" size={14} />
										<span class="recents-name">
											<span class="recents-owner">{recent.owner}/</span>{recent.repo}
										</span>
										<span class="recents-age" aria-hidden="true">
											{relativeAge(recent.openedAt)}
										</span>
									</button>
								{/each}
							</div>
						</div>
					{/if}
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

	.field-wrap {
		position: relative;
		flex: 1;
		min-width: 0;
	}

	.field {
		display: flex;
		width: 100%;
		height: 48px;
		align-items: center;
		gap: 9px;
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

	.recents {
		position: absolute;
		z-index: 20;
		top: calc(100% + 6px);
		right: 0;
		left: 0;
		max-height: min(60dvh, 380px);
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 4px;
		border: 1px solid var(--color-line);
		border-radius: 10px;
		background: var(--color-paper);
		box-shadow:
			0 18px 38px -20px rgb(29 29 29 / 0.28),
			0 3px 8px rgb(29 29 29 / 0.05);
		animation: recents-in 120ms ease-out;
	}

	@keyframes recents-in {
		from {
			opacity: 0;
			transform: translateY(-3px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}

	.recents-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 2px 4px 3px 8px;
	}

	.recents-label {
		color: var(--color-quiet);
		font-size: 10px;
		font-weight: 500;
		letter-spacing: 0.07em;
		line-height: 1.5;
		text-transform: uppercase;
	}

	.recents-clear {
		min-height: 26px;
		padding: 0 4px;
		border: 0;
		border-radius: 4px;
		background: transparent;
		color: var(--color-quiet);
		font-family: inherit;
		font-size: 11.5px;
		cursor: pointer;
		transition: color 120ms ease;
	}

	.recents-clear:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.recents-list {
		margin: 0;
		padding: 0;
	}

	.recents-item {
		display: flex;
		width: 100%;
		min-height: 38px;
		align-items: center;
		gap: 9px;
		padding: 0 8px;
		border: 0;
		border-radius: 7px;
		background: transparent;
		color: var(--color-ink);
		font-family: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
		transition: background-color 100ms ease;
	}

	.recents-item.is-active {
		background: var(--color-chip);
	}

	.recents-item :global(svg) {
		flex: none;
		color: var(--color-quiet);
	}

	.recents-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.recents-owner {
		color: var(--color-quiet);
	}

	.recents-age {
		flex: none;
		margin-left: auto;
		color: var(--color-quiet);
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		line-height: 1;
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

		.field-wrap {
			flex: none;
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

		.recents-clear:hover {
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

		.recents-clear,
		.recents-item {
			min-height: 44px;
		}

		.open-board {
			height: 48px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.account,
		.field,
		.open-board,
		.scope-option,
		.recents-clear,
		.recents-item {
			transition: none;
		}

		.recents {
			animation: none;
		}

		.open-board:active {
			transform: none;
		}
	}
</style>
