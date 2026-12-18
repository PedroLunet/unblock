<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Ring } from 'loadsv';
	import { cleanNext } from './next';
	import { authFailureMessage } from './messages';
	import { canReadProjects, canWriteIssues, canWriteProjects, session } from './session.svelte';
	import Icon from '#lib/ui/Icon.svelte';

	interface Props {
		/** Where GitHub should send the user after signing in. */
		next: string;
		/** Show the private-repository opt-in. */
		showPrivateChoice?: boolean;
		/** Show a note when this deployment has no OAuth credentials. */
		showUnavailable?: boolean;
		/** Called after the session has been cleared. */
		onsignout?: () => void;
	}

	let { next, showPrivateChoice = false, showUnavailable = false, onsignout }: Props = $props();

	let includePrivate = $state(false);
	let allowEditing = $state(true);
	let includeProjects = $state(false);
	let manageBoards = $state(false);
	let signingOut = $state(false);

	let target = $derived(cleanNext(next));
	let hasPrivateAccess = $derived(session.user?.scopes.includes('repo') ?? false);
	let hasWriteAccess = $derived(session.user ? canWriteIssues(session.user.scopes) : false);
	let hasProjectAccess = $derived(session.user ? canReadProjects(session.user.scopes) : false);
	let hasBoardWrite = $derived(session.user ? canWriteProjects(session.user.scopes) : false);

	let authError = $derived(page.url.searchParams.get('auth') === 'error');
	let authErrorReason = $derived(page.url.searchParams.get('reason'));
	let authErrorMessage = $derived(authFailureMessage(authErrorReason));

	async function handleSignOut(): Promise<void> {
		if (signingOut) return;
		signingOut = true;
		try {
			await session.signOut();
			onsignout?.();
		} finally {
			signingOut = false;
		}
	}
</script>

<div class="auth-panel">
	{#if authError}
		<p class="auth-error" role="alert">{authErrorMessage}</p>
	{/if}

	{#if session.user}
		<div class="account-identity">
			{#if session.user.avatarUrl}
				<img
					class="account-avatar"
					src={session.user.avatarUrl}
					alt=""
					referrerpolicy="no-referrer"
				/>
			{:else}
				<span class="account-avatar is-fallback" aria-hidden="true">
					{session.user.login.slice(0, 1).toUpperCase()}
				</span>
			{/if}
			<span class="account-identity-copy">
				<span class="account-login">@{session.user.login}</span>
				<span class="account-meta">Connected to GitHub</span>
			</span>
		</div>

		<ul class="access-list" aria-label="GitHub access">
			<li class="access-row">
				<span class="access-label">Editing issues</span>
				{#if hasWriteAccess}
					<span class="access-state">
						<Icon name="check" size={12} class="access-check" />
						Enabled
					</span>
				{:else}
					<form method="GET" action={resolve('/auth/github/start')}>
						<input type="hidden" name="next" value={target} />
						<input type="hidden" name="write" value="1" />
						<button type="submit" class="access-action" aria-label="Enable editing issues">
							Enable
						</button>
					</form>
				{/if}
			</li>

			{#if showPrivateChoice}
				<li class="access-row">
					<span class="access-label">Private repositories</span>
					{#if hasPrivateAccess}
						<span class="access-state">
							<Icon name="check" size={12} class="access-check" />
							Enabled
						</span>
					{:else}
						<form method="GET" action={resolve('/auth/github/start')}>
							<input type="hidden" name="next" value={target} />
							<input type="hidden" name="private" value="1" />
							<button type="submit" class="access-action" aria-label="Enable private repositories">
								Enable
							</button>
						</form>
					{/if}
				</li>
			{/if}

			<li class="access-row">
				<span class="access-label">Project fields</span>
				{#if hasProjectAccess}
					<span class="access-state">
						<Icon name="check" size={12} class="access-check" />
						Enabled
					</span>
				{:else}
					<form method="GET" action={resolve('/auth/github/start')}>
						<input type="hidden" name="next" value={target} />
						<input type="hidden" name="projects" value="1" />
						<button type="submit" class="access-action" aria-label="Enable project fields">
							Enable
						</button>
					</form>
				{/if}
			</li>

			<li class="access-row">
				<span class="access-label">Project field editing</span>
				{#if hasBoardWrite}
					<span class="access-state">
						<Icon name="check" size={12} class="access-check" />
						Enabled
					</span>
				{:else}
					<form method="GET" action={resolve('/auth/github/start')}>
						<input type="hidden" name="next" value={target} />
						<input type="hidden" name="project-write" value="1" />
						<button type="submit" class="access-action" aria-label="Enable project field editing">
							Enable
						</button>
					</form>
				{/if}
			</li>
		</ul>

		<button
			type="button"
			class="auth-signout"
			disabled={signingOut}
			aria-busy={signingOut}
			onclick={() => void handleSignOut()}
		>
			{#if signingOut}<Ring size={12} />{/if}
			{signingOut ? 'Signing out…' : 'Sign out'}
		</button>
	{:else if session.loading}
		<p class="auth-status">
			<Ring size={12} />
			Checking GitHub session…
		</p>
	{:else if !session.configured}
		{#if showUnavailable}
			<p class="auth-status">GitHub sign-in is not configured on this deployment.</p>
		{/if}
	{:else}
		<div class="auth-choices">
			<label class="auth-choice" class:is-locked={includePrivate}>
				<input
					type="checkbox"
					class="auth-check"
					checked={includePrivate || allowEditing}
					disabled={includePrivate}
					onchange={(event) => (allowEditing = event.currentTarget.checked)}
				/>
				<span class="auth-choice-copy">
					<span class="auth-choice-label">Allow editing issues</span>
					<span class="auth-choice-hint">
						{includePrivate ? 'Included with private access' : 'Comment, label and close issues'}
					</span>
				</span>
			</label>

			{#if showPrivateChoice}
				<label class="auth-choice">
					<input type="checkbox" class="auth-check" bind:checked={includePrivate} />
					<span class="auth-choice-copy">
						<span class="auth-choice-label">Include private repositories</span>
						<span class="auth-choice-hint">Adds the broader repo scope</span>
					</span>
				</label>
			{/if}

			<label class="auth-choice">
				<input type="checkbox" class="auth-check" bind:checked={includeProjects} />
				<span class="auth-choice-copy">
					<span class="auth-choice-label">Show project fields</span>
					<span class="auth-choice-hint">Read-only access to GitHub Projects</span>
				</span>
			</label>

			<label class="auth-choice">
				<input type="checkbox" class="auth-check" bind:checked={manageBoards} />
				<span class="auth-choice-copy">
					<span class="auth-choice-label">Edit project fields</span>
					<span class="auth-choice-hint">Set single-select fields on issues</span>
				</span>
			</label>
		</div>

		<form class="auth-form" method="GET" action={resolve('/auth/github/start')}>
			<input type="hidden" name="next" value={target} />
			{#if includePrivate}
				<input type="hidden" name="private" value="1" />
			{/if}
			{#if allowEditing && !includePrivate}
				<input type="hidden" name="write" value="1" />
			{/if}
			{#if manageBoards}
				<input type="hidden" name="project-write" value="1" />
			{:else if includeProjects}
				<input type="hidden" name="projects" value="1" />
			{/if}
			<button type="submit" class="auth-primary">
				<Icon name="github" size={16} />
				Continue with GitHub
			</button>
			<p class="auth-note">
				Editing adds <code>public_repo</code>; private repositories add <code>repo</code>; project
				fields add <code>read:project</code>, or <code>project</code> for editing them.
			</p>
		</form>
	{/if}
</div>

<style>
	.auth-panel {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	.account-identity {
		display: flex;
		align-items: center;
		gap: 10px;
		padding-bottom: 12px;
		border-bottom: 1px solid var(--color-line);
	}

	.account-avatar {
		display: grid;
		flex: none;
		place-items: center;
		width: 34px;
		height: 34px;
		border-radius: 50%;
		background: var(--color-chip);
		object-fit: cover;
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--color-warm) 70%, transparent);
	}

	.account-avatar.is-fallback {
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 12px;
		font-weight: 500;
	}

	.account-identity-copy {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 1px;
	}

	.account-login {
		overflow: hidden;
		color: var(--color-ink);
		font-size: 13.5px;
		font-weight: 600;
		letter-spacing: -0.01em;
		line-height: 1.3;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.account-meta {
		color: var(--color-quiet);
		font-size: 11px;
		line-height: 1.35;
	}

	.access-list {
		display: flex;
		flex-direction: column;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.access-row {
		display: flex;
		min-height: 40px;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding-block: 4px;
		border-bottom: 1px solid color-mix(in oklab, var(--color-line) 72%, transparent);
	}

	.access-row:last-child {
		border-bottom: 0;
	}

	.access-row form {
		display: flex;
	}

	.access-label {
		color: var(--color-ink);
		font-size: 12.5px;
		line-height: 1.35;
	}

	.access-state {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 5px;
		color: var(--color-quiet);
		font-size: 11px;
		line-height: 1;
		white-space: nowrap;
	}

	.access-state :global(.access-check) {
		color: var(--color-positive);
	}

	.access-action {
		display: inline-flex;
		min-height: 28px;
		align-items: center;
		justify-content: center;
		padding: 0 10px;
		border: 1px solid var(--color-line);
		border-radius: 6px;
		background: var(--color-paper);
		color: var(--color-muted);
		font-family: inherit;
		font-size: 11.5px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			border-color 120ms ease,
			color 120ms ease;
	}

	.access-action:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.auth-signout {
		display: inline-flex;
		width: 100%;
		height: 38px;
		align-items: center;
		justify-content: center;
		gap: 6px;
		margin-top: 2px;
		border: 1px solid var(--color-warm);
		border-radius: 8px;
		background: transparent;
		color: var(--color-muted);
		font-family: inherit;
		font-size: 12.5px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease,
			transform 100ms ease;
	}

	.auth-signout:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.auth-signout:disabled {
		cursor: default;
		opacity: 0.6;
	}

	.auth-choices {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.auth-choice {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 7px 0;
		cursor: pointer;
	}

	.auth-choice.is-locked {
		cursor: default;
	}

	.auth-check {
		display: grid;
		flex: none;
		place-content: center;
		box-sizing: border-box;
		width: 16px;
		height: 16px;
		margin: 2px 0 0;
		padding: 0;
		appearance: none;
		border: 1px solid color-mix(in oklab, var(--color-warm) 55%, var(--color-muted));
		border-radius: 4px;
		background: var(--color-paper);
		box-shadow: inset 0 1px 1px rgb(16 16 16 / 0.03);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			border-color 120ms ease;
	}

	.auth-check::after {
		content: '';
		width: 8px;
		height: 4px;
		border-bottom: 1.6px solid var(--color-paper);
		border-left: 1.6px solid var(--color-paper);
		opacity: 0;
		transform: translateY(-1px) rotate(-45deg) scale(0.7);
		transition:
			opacity 100ms ease,
			transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.auth-check:checked {
		border-color: var(--color-ink);
		background: var(--color-ink);
	}

	.auth-check:checked::after {
		opacity: 1;
		transform: translateY(-1px) rotate(-45deg) scale(1);
	}

	.auth-check:disabled {
		cursor: default;
		opacity: 1;
	}

	.auth-check:focus-visible {
		outline: none;
	}

	.auth-choice:has(.auth-check:focus-visible) {
		border-radius: 6px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.auth-choice-copy {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 1px;
	}

	.auth-choice-label {
		color: var(--color-ink);
		font-size: 12.5px;
		font-weight: 500;
		line-height: 1.35;
	}

	.auth-choice.is-locked .auth-choice-label {
		color: var(--color-muted);
	}

	.auth-choice-hint {
		color: var(--color-quiet);
		font-size: 11px;
		line-height: 1.4;
	}

	.auth-form {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.auth-primary {
		display: inline-flex;
		width: 100%;
		height: 44px;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 0 16px;
		border: 0;
		border-radius: 8px;
		background: #0b0b0b;
		color: var(--color-paper);
		font-family: inherit;
		font-size: 13px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color 140ms ease,
			transform 100ms ease;
	}

	.auth-primary:active {
		transform: scale(0.985);
	}

	.auth-primary:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.auth-note {
		margin: 0;
		color: var(--color-quiet);
		font-size: 10.5px;
		line-height: 1.55;
	}

	.auth-note code {
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 9.5px;
	}

	.auth-status {
		display: flex;
		align-items: center;
		gap: 7px;
		margin: 0;
		color: var(--color-quiet);
		font-size: 12px;
		line-height: 1.45;
	}

	.auth-error {
		margin: 0;
		color: #a9272a;
		font-size: 12px;
		line-height: 1.45;
	}

	@media (hover: hover) and (pointer: fine) {
		.access-action:hover {
			border-color: var(--color-warm);
			background: var(--color-chip);
			color: var(--color-ink);
		}

		.auth-signout:hover:not(:disabled) {
			background: var(--color-chip);
			color: var(--color-ink);
		}

		.auth-check:hover:not(:disabled) {
			border-color: var(--color-muted);
		}

		.auth-check:checked:hover:not(:disabled) {
			border-color: #242424;
			background: #242424;
		}

		.auth-primary:hover {
			background: #242424;
		}
	}

	@media (pointer: coarse) {
		.access-row {
			min-height: 52px;
		}

		.access-action {
			min-height: 44px;
			padding-inline: 14px;
		}

		.auth-signout {
			height: 44px;
		}

		.auth-choice {
			min-height: 44px;
			padding: 8px 0;
		}

		.auth-check {
			width: 18px;
			height: 18px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.access-action,
		.auth-signout,
		.auth-check,
		.auth-check::after,
		.auth-primary {
			transition: none;
		}

		.auth-signout:active,
		.auth-primary:active {
			transform: none;
		}
	}
</style>
