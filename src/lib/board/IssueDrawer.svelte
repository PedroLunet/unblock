<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		GithubError,
		iterationKey,
		iterationRangeLabel,
		iterationStatusLabel,
		resolveRef,
		uniqueIterations,
		updateIssue
	} from '#lib/github';
	import type { DependencyRef, IssueRecord, IssueUpdate, LinkedPR, RepoData } from '#lib/github';
	import { cleanNext } from '#lib/auth/next.ts';
	import { canWriteIssues, session } from '#lib/auth/session.svelte.ts';
	import { Issue } from 'loadsv';
	import Drawer from '#lib/ui/Drawer.svelte';
	import Markdown from '#lib/ui/Markdown.svelte';
	import IssueSidebar from './IssueSidebar.svelte';

	interface Props {
		issue: IssueRecord | null;
		data: RepoData | null;
		open: boolean;
		owner: string;
		repo: string;
		/** Current board URL, used as the post-sign-in destination. */
		authNext: string;
		onclose: () => void;
		onupdated: (update: IssueUpdate) => void;
	}

	let { issue, data, open, owner, repo, authNext, onclose, onupdated }: Props = $props();

	interface StateChange {
		number: number;
		saving: boolean;
		error: string | null;
	}

	interface ResolvedRefRow {
		number: number;
		title: string;
		state: 'open' | 'closed' | 'pr' | 'missing';
		href: string | null;
	}

	const openedFormatter = new Intl.DateTimeFormat(undefined, {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	});

	let stateChange = $state<StateChange | null>(null);
	let contentRoot = $state<HTMLElement | null>(null);

	let canEdit = $derived(session.user !== null && canWriteIssues(session.user.scopes));
	let authTarget = $derived(cleanNext(authNext));
	let stateSaving = $derived(
		stateChange !== null &&
			issue !== null &&
			stateChange.number === issue.number &&
			stateChange.saving
	);
	let stateError = $derived(
		stateChange !== null && issue !== null && stateChange.number === issue.number
			? stateChange.error
			: null
	);

	async function toggleState(): Promise<void> {
		if (!issue || !canEdit || stateSaving) return;
		const number = issue.number;
		const next = issue.state === 'open' ? 'closed' : 'open';
		stateChange = { number, saving: true, error: null };
		try {
			const update = await updateIssue(issue.id, { state: next });
			stateChange = null;
			onupdated(update);
		} catch (err) {
			stateChange = {
				number,
				saving: false,
				error: err instanceof GithubError ? err.message : 'Could not update the issue on GitHub.'
			};
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
			const scroller = contentRoot?.parentElement;
			if (scroller) scroller.scrollTop = 0;
		}
	}

	function resolveRows(repoData: RepoData, refs: DependencyRef[]): ResolvedRefRow[] {
		return refs.map((ref) => {
			const resolution = resolveRef(repoData, ref.number);
			if (resolution.kind === 'issue') {
				return {
					number: ref.number,
					title: resolution.issue.title,
					state: resolution.issue.state,
					href: resolution.issue.url
				};
			}
			if (resolution.kind === 'pr') {
				return {
					number: ref.number,
					title: resolution.pr.title,
					state: 'pr',
					href: resolution.pr.url
				};
			}
			return {
				number: ref.number,
				title: 'Not available in this view',
				state: 'missing',
				href: null
			};
		});
	}

	function prStatus(pr: LinkedPR): string {
		if (pr.draft === true) return 'draft';
		if (pr.state === 'open') return 'open';
		if (pr.state === 'merged') return 'merged';
		return 'closed';
	}

	function daysAgo(iso: string): number {
		return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
	}

	function openedLabel(iso: string): string {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return 'unknown';
		return openedFormatter.format(date);
	}

	function updatedLabel(iso: string): string {
		const days = daysAgo(iso);
		if (days === 0) return 'today';
		if (days === 1) return 'yesterday';
		if (days < 30) return `${days} days ago`;
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return `${days} days ago`;
		return `${openedFormatter.format(date)} (${days}d ago)`;
	}

	let blockedBy = $derived(issue && data ? resolveRows(data, issue.blockedBy) : []);
	let blocks = $derived(issue && data ? resolveRows(data, issue.blocks) : []);

	$effect(() => {
		const number = issue?.number;
		if (number === undefined) return;
		const scroller = contentRoot?.parentElement;
		if (scroller) scroller.scrollTop = 0;
	});
</script>

{#snippet header()}
	{#if issue}
		<div class="drawer-title-block">
			<div class="drawer-eyebrow">
				<span class="font-mono text-[11px] leading-none text-quiet tabular-nums">
					#{issue.number}
				</span>
				<span class="state-pill" data-state={issue.state}>{issue.state}</span>
				{#if issue.comments > 0}
					<span class="drawer-comments">{issue.comments} comments</span>
				{/if}
			</div>
			<a
				class="drawer-title"
				href={issue.url}
				target="_blank"
				rel="external noreferrer"
				title={issue.title}
			>
				{issue.title}
			</a>
			<div class="drawer-byline">
				{#if issue.author}
					<span>
						by <a
							class="drawer-byline-link"
							href={`https://github.com/${issue.author}`}
							target="_blank"
							rel="external noreferrer"
						>
							@{issue.author}
						</a>
					</span>
					<span class="byline-dot" aria-hidden="true"></span>
				{/if}
				<span>opened {openedLabel(issue.createdAt)}</span>
				<span class="byline-dot" aria-hidden="true"></span>
				<span>updated {updatedLabel(issue.updatedAt)}</span>
			</div>
			{#each uniqueIterations(issue.iterations) as iteration (iterationKey(iteration))}
				<p class="drawer-iteration">
					iteration
					<span>{iteration.title}</span>
					{#if iterationRangeLabel(iteration)}
						· {iterationRangeLabel(iteration)}
					{/if}
					· {iterationStatusLabel(iteration)}
					{#if iteration.projectTitle}
						· {iteration.projectTitle}
					{/if}
				</p>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet actions()}
	{#if issue}
		{#if canEdit}
			<button
				type="button"
				class="secondary-action"
				disabled={stateSaving}
				aria-busy={stateSaving}
				onclick={() => void toggleState()}
			>
				{#if stateSaving}<Issue size={12} />{/if}
				{stateSaving
					? issue.state === 'open'
						? 'Closing…'
						: 'Reopening…'
					: issue.state === 'open'
						? 'Close issue'
						: 'Reopen issue'}
			</button>
		{:else if session.user}
			<form method="GET" action={resolve('/auth/github/start')} class="contents">
				<input type="hidden" name="next" value={authTarget} />
				<input type="hidden" name="write" value="1" />
				<button
					type="submit"
					class="secondary-action"
					title="Requests write access so unblock can edit issues"
				>
					Enable editing
				</button>
			</form>
		{:else if session.configured && !session.loading}
			<form method="GET" action={resolve('/auth/github/start')} class="contents">
				<input type="hidden" name="next" value={authTarget} />
				<input type="hidden" name="write" value="1" />
				<button
					type="submit"
					class="secondary-action"
					title="Sign in with write access to edit this issue"
				>
					Sign in to edit
				</button>
			</form>
		{/if}
		<a class="primary-action" href={issue.url} target="_blank" rel="external noreferrer">
			Open on GitHub
			<svg
				width="12"
				height="12"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
			>
				<path d="M7 17 17 7" />
				<path d="M7 7h10v10" />
			</svg>
		</a>
	{/if}
{/snippet}

<Drawer
	{open}
	{onclose}
	label={issue ? `Issue #${issue.number}: ${issue.title}` : 'Issue details'}
	header={issue && data ? header : undefined}
	actions={issue && data ? actions : undefined}
	width={460}
>
	{#if issue && data}
		<div bind:this={contentRoot} class="drawer-content">
			{#if stateError}
				<p class="drawer-error" role="alert">{stateError}</p>
			{/if}

			{#key issue.number}
				<IssueSidebar {issue} {owner} {repo} {canEdit} {open} {onupdated} />
			{/key}

			<section class="drawer-block">
				<h2 class="drawer-block-title">Description</h2>
				{#if issue.body.trim()}
					<Markdown source={issue.body} {owner} {repo} />
				{:else}
					<p class="drawer-empty">No description provided.</p>
				{/if}
			</section>

			<section class="drawer-block">
				<h2 class="drawer-block-title">Blocked by</h2>
				{#if blockedBy.length === 0}
					<p class="drawer-empty">No blocking issues.</p>
				{:else}
					<ul class="ref-list">
						{#each blockedBy as row (row.number)}
							<li>
								{#if row.href}
									<a
										class="ref-row"
										href={row.href}
										title={row.title}
										target="_blank"
										rel="external noreferrer"
									>
										<span class="ref-dot" data-state={row.state} aria-hidden="true"></span>
										<span class="ref-number">#{row.number}</span>
										<span class="ref-title">{row.title}</span>
									</a>
								{:else}
									<span class="ref-row is-missing">
										<span class="ref-dot" data-state={row.state} aria-hidden="true"></span>
										<span class="ref-number">#{row.number}</span>
										<span class="ref-title">{row.title}</span>
									</span>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</section>

			<section class="drawer-block">
				<h2 class="drawer-block-title">Blocks</h2>
				{#if blocks.length === 0}
					<p class="drawer-empty">Does not block other issues.</p>
				{:else}
					<ul class="ref-list">
						{#each blocks as row (row.number)}
							<li>
								{#if row.href}
									<a
										class="ref-row"
										href={row.href}
										title={row.title}
										target="_blank"
										rel="external noreferrer"
									>
										<span class="ref-dot" data-state={row.state} aria-hidden="true"></span>
										<span class="ref-number">#{row.number}</span>
										<span class="ref-title">{row.title}</span>
									</a>
								{:else}
									<span class="ref-row is-missing">
										<span class="ref-dot" data-state={row.state} aria-hidden="true"></span>
										<span class="ref-number">#{row.number}</span>
										<span class="ref-title">{row.title}</span>
									</span>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</section>

			<section class="drawer-block">
				<h2 class="drawer-block-title">Linked pull requests</h2>
				{#if issue.linkedPRs.length === 0}
					<p class="drawer-empty">No linked pull requests.</p>
				{:else}
					<ul class="ref-list">
						{#each issue.linkedPRs as pr (pr.number)}
							<li>
								<a class="ref-row pr-row" href={pr.url} target="_blank" rel="external noreferrer">
									<span class="pr-state" data-state={prStatus(pr)}>{prStatus(pr)}</span>
									<span class="ref-number">PR #{pr.number}</span>
									<span class="ref-title">{pr.title}</span>
									{#if pr.author}
										<span class="pr-author">@{pr.author}</span>
									{/if}
								</a>
								{#if pr.crossRepository || pr.mergeStateUnknown}
									<p class="pr-note">
										{pr.crossRepository ? 'Linked from another repository' : ''}
										{#if pr.crossRepository && pr.mergeStateUnknown}
											·
										{/if}
										{pr.mergeStateUnknown ? 'Merge state unavailable' : ''}
									</p>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		</div>
	{/if}
</Drawer>

<style>
	.drawer-content {
		display: flex;
		flex-direction: column;
		gap: 22px;
		color: var(--color-ink);
	}

	.drawer-title-block {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-right: 40px;
	}

	.drawer-eyebrow {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 8px;
	}

	.state-pill {
		display: inline-flex;
		align-items: center;
		height: 18px;
		padding: 0 6px;
		border: 1px solid var(--color-warm);
		border-radius: 5px;
		background: var(--color-canvas);
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 9px;
		font-weight: 500;
		letter-spacing: 0.06em;
		line-height: 1;
		text-transform: uppercase;
	}

	.state-pill[data-state='open'] {
		border-color: color-mix(in oklab, var(--color-positive) 30%, var(--color-warm));
		background: color-mix(in oklab, var(--color-positive) 7%, var(--color-paper));
		color: var(--color-positive);
	}

	.drawer-comments {
		color: var(--color-quiet);
		font-size: 11px;
	}

	.drawer-title {
		color: var(--color-ink);
		font-size: 17px;
		font-weight: 600;
		letter-spacing: -0.02em;
		line-height: 1.32;
		text-decoration: none;
		text-wrap: pretty;
	}

	.drawer-title:focus-visible {
		border-radius: 4px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 3px;
	}

	.drawer-byline {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 6px;
		color: var(--color-quiet);
		font-size: 11.5px;
		line-height: 1.4;
	}

	.drawer-byline-link {
		color: var(--color-muted);
		text-decoration: none;
	}

	.byline-dot {
		width: 2px;
		height: 2px;
		border-radius: 999px;
		background: var(--color-warm);
	}

	.drawer-iteration {
		margin: 0;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 10px;
		line-height: 1.45;
	}

	.drawer-iteration span {
		color: var(--color-muted);
	}

	.drawer-content :global(.drawer-block) {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.drawer-block-title {
		margin: 0;
		color: var(--color-quiet);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.08em;
		line-height: 1;
		text-transform: uppercase;
	}

	.drawer-empty {
		margin: 0;
		color: var(--color-quiet);
		font-size: 12.5px;
		line-height: 1.5;
	}

	.drawer-error {
		margin: 0;
		padding: 10px 12px;
		border: 1px solid color-mix(in oklab, var(--color-alert) 26%, var(--color-warm));
		border-radius: 10px;
		background: #fff2f1;
		color: #a9272a;
		font-size: 12px;
		line-height: 1.45;
	}

	.ref-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.ref-row {
		display: flex;
		align-items: baseline;
		gap: 7px;
		width: 100%;
		padding: 7px 8px;
		border-radius: 8px;
		color: var(--color-muted);
		font-size: 12.5px;
		line-height: 1.4;
		text-decoration: none;
		transition: background-color 120ms ease;
	}

	.ref-row:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.ref-row.is-missing {
		color: var(--color-quiet);
	}

	.ref-dot {
		flex: none;
		width: 7px;
		height: 7px;
		margin-top: 4px;
		border-radius: 999px;
		background: var(--color-quiet);
	}

	.ref-dot[data-state='open'] {
		background: var(--color-positive);
	}

	.ref-dot[data-state='closed'] {
		background: #a3999b;
	}

	.ref-dot[data-state='pr'] {
		background: var(--color-brand-strong);
	}

	.ref-dot[data-state='missing'] {
		background: var(--color-warm);
	}

	.ref-number {
		flex: none;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 10.5px;
		font-variant-numeric: tabular-nums;
	}

	.ref-title {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.pr-row {
		align-items: center;
		flex-wrap: wrap;
		row-gap: 3px;
	}

	.pr-state {
		display: inline-flex;
		flex: none;
		align-items: center;
		height: 17px;
		padding: 0 5px;
		border-radius: 4px;
		background: var(--color-chip);
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 8.5px;
		font-weight: 500;
		letter-spacing: 0.06em;
		line-height: 1;
		text-transform: uppercase;
	}

	.pr-state[data-state='open'] {
		background: color-mix(in oklab, var(--color-positive) 10%, var(--color-paper));
		color: var(--color-positive);
	}

	.pr-state[data-state='merged'] {
		background: color-mix(in oklab, var(--color-brand) 10%, var(--color-paper));
		color: var(--color-brand-deep);
	}

	.pr-state[data-state='draft'] {
		background: color-mix(in oklab, var(--color-launch) 10%, var(--color-paper));
		color: var(--color-launch);
	}

	.pr-row .ref-title {
		white-space: normal;
		flex: 1 1 100%;
		order: 3;
		color: var(--color-muted);
		font-size: 12px;
	}

	.pr-author {
		margin-left: auto;
		color: var(--color-quiet);
		font-size: 10.5px;
	}

	.pr-note {
		margin: 1px 0 2px 8px;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9px;
		line-height: 1.4;
	}

	.primary-action {
		display: inline-flex;
		height: 44px;
		align-items: center;
		gap: 6px;
		padding: 0 12px;
		border-radius: 8px;
		background: var(--color-brand-strong);
		color: var(--color-paper);
		font-size: 12px;
		font-weight: 600;
		line-height: 1;
		text-decoration: none;
		touch-action: manipulation;
		transition: transform 100ms ease-out;
	}

	.primary-action:active {
		transform: scale(0.97);
	}

	.primary-action:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.primary-action:disabled {
		cursor: default;
		opacity: 0.55;
	}

	.secondary-action {
		display: inline-flex;
		height: 44px;
		align-items: center;
		gap: 6px;
		padding: 0 12px;
		border: 1px solid var(--color-warm);
		border-radius: 8px;
		background: var(--color-paper);
		color: var(--color-ink);
		font-family: inherit;
		font-size: 12px;
		font-weight: 600;
		line-height: 1;
		text-decoration: none;
		cursor: pointer;
		touch-action: manipulation;
		transition:
			background-color 120ms ease-out,
			transform 100ms ease-out;
	}

	.secondary-action:active {
		transform: scale(0.97);
	}

	.secondary-action:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.secondary-action:disabled {
		cursor: default;
		opacity: 0.5;
	}

	@media (pointer: coarse) {
		.ref-row {
			min-height: 44px;
			padding-block: 10px;
		}
	}

	@media (min-width: 1024px) {
		.primary-action {
			height: 32px;
		}

		.secondary-action {
			height: 32px;
		}
	}

	@media (hover: hover) and (pointer: fine) {
		.drawer-title:hover {
			text-decoration: underline;
			text-decoration-color: var(--color-warm);
			text-underline-offset: 3px;
		}

		.drawer-byline-link:hover {
			color: var(--color-brand-deep);
			text-decoration: underline;
			text-underline-offset: 2px;
		}

		.ref-row:hover {
			background: var(--color-chip);
		}

		.primary-action:hover:not(:disabled) {
			background: var(--color-brand-deep);
		}

		.secondary-action:hover:not(:disabled) {
			background: var(--color-chip);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.primary-action {
			transition: none;
		}

		.primary-action:active {
			transform: none;
		}

		.secondary-action {
			transition: none;
		}

		.secondary-action:active {
			transform: none;
		}
	}
</style>
