<script lang="ts">
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import {
		GithubError,
		addIssueComment,
		loadIssueComments,
		type IssueComment,
		type IssueRecord
	} from '#lib/github';
	import { canWriteIssues, session } from '#lib/auth/session.svelte.ts';
	import { Issue } from 'loadsv';
	import Markdown from '#lib/ui/Markdown.svelte';
	import Icon from '#lib/ui/Icon.svelte';

	interface Props {
		issue: IssueRecord;
		owner: string;
		repo: string;
		open: boolean;
		canEdit: boolean;
		authNext: string;
	}

	let { issue, owner, repo, open, canEdit, authNext }: Props = $props();

	const dateFormatter = new Intl.DateTimeFormat(undefined, {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	});

	let comments = $state<IssueComment[]>([]);
	let total = $state(0);
	let loading = $state(false);
	let loadingMore = $state(false);
	let error = $state<string | null>(null);
	let hasNextPage = $state(false);
	let endCursor = $state<string | null>(null);
	let requestId = 0;
	let loadedIssue = 0;

	let draft = $state('');
	let posting = $state(false);
	let postError = $state<string | null>(null);

	let canComment = $derived(
		canEdit && session.user !== null && canWriteIssues(session.user.scopes)
	);
	let displayedCount = $derived(Math.max(total, comments.length, issue.comments));

	$effect(() => {
		const isOpen = open;
		const number = issue.number;
		if (!isOpen) {
			requestId += 1;
			loadedIssue = 0;
			return;
		}
		if (!session.user || loadedIssue === number) return;
		loadedIssue = number;
		untrack(() => void loadFirst());
	});

	async function loadFirst(): Promise<void> {
		const id = ++requestId;
		comments = [];
		total = 0;
		hasNextPage = false;
		endCursor = null;
		error = null;
		if (issue.comments === 0) return;
		loading = true;
		try {
			const page = await loadIssueComments(issue.id);
			if (id !== requestId) return;
			comments = page.comments;
			total = page.totalCount;
			hasNextPage = page.hasNextPage;
			endCursor = page.endCursor;
		} catch (err) {
			if (id !== requestId) return;
			error = messageFor(err, 'Could not load comments from GitHub.');
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
		} finally {
			if (id === requestId) loading = false;
		}
	}

	async function loadMore(): Promise<void> {
		if (loadingMore || !hasNextPage) return;
		const id = requestId;
		loadingMore = true;
		error = null;
		try {
			const page = await loadIssueComments(issue.id, endCursor);
			if (id !== requestId) return;
			comments = [...comments, ...page.comments];
			total = page.totalCount;
			hasNextPage = page.hasNextPage;
			endCursor = page.endCursor;
		} catch (err) {
			if (id !== requestId) return;
			error = messageFor(err, 'Could not load more comments.');
		} finally {
			if (id === requestId) loadingMore = false;
		}
	}

	async function submit(): Promise<void> {
		if (!canComment || posting || !draft.trim()) return;
		const sourceNumber = issue.number;
		posting = true;
		postError = null;
		try {
			const comment = await addIssueComment(issue.id, draft);
			if (issue.number !== sourceNumber) return;
			comments = [...comments, comment];
			total = Math.max(total + 1, comments.length);
			draft = '';
			hasNextPage = false;
		} catch (err) {
			if (issue.number !== sourceNumber) return;
			postError = messageFor(err, 'Could not post the comment on GitHub.');
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
		} finally {
			posting = false;
		}
	}

	function handleComposerKeydown(event: KeyboardEvent): void {
		if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			void submit();
		}
	}

	function messageFor(err: unknown, fallback: string): string {
		return err instanceof GithubError ? err.message : fallback;
	}

	function dateLabel(iso: string): string {
		const date = new Date(iso);
		return Number.isNaN(date.getTime()) ? 'unknown' : dateFormatter.format(date);
	}

	function hideBrokenAvatar(event: Event): void {
		const image = event.currentTarget as HTMLImageElement | null;
		if (image) image.hidden = true;
	}
</script>

<section class="comments">
	<div class="comments-head">
		<h2 class="comments-title">Comments</h2>
		<span class="comments-count">{displayedCount}</span>
	</div>

	{#if !session.user}
		<div class="comments-note">
			{#if session.loading}
				Checking your GitHub session…
			{:else if session.configured}
				<form method="GET" action={resolve('/auth/github/start')} class="comments-form">
					<input type="hidden" name="next" value={authNext} />
					<button type="submit" class="comments-link">Sign in</button>
				</form>
				to load the conversation.
			{:else}
				Comments are available when GitHub sign-in is configured.
			{/if}
		</div>
	{:else if loading}
		<p class="comments-loading" role="status">
			<Issue size={12} color="var(--color-brand-strong)" />
			Loading comments…
		</p>
	{:else}
		{#if error}
			<div class="comments-error" role="alert">
				<span>{error}</span>
				<button type="button" class="comments-retry" onclick={() => void loadFirst()}>
					Retry
				</button>
			</div>
		{:else if comments.length === 0 && issue.comments > 0}
			<p class="comments-note">No comments were returned.</p>
		{:else if comments.length === 0}
			<p class="comments-note">No comments yet.</p>
		{/if}

		{#if comments.length > 0}
			<ol class="comment-list">
				{#each comments as comment (comment.id)}
					<li class="comment">
						<div class="comment-meta">
							{#if comment.author}
								<span class="comment-avatar" aria-hidden="true">
									{comment.author.login.slice(0, 1).toUpperCase()}
									{#if comment.author.avatarUrl}
										<img
											src={comment.author.avatarUrl}
											alt=""
											loading="lazy"
											referrerpolicy="no-referrer"
											onerror={hideBrokenAvatar}
										/>
									{/if}
								</span>
								<span class="comment-author">@{comment.author.login}</span>
							{:else}
								<span class="comment-author">ghost</span>
							{/if}
							<span class="comment-dot" aria-hidden="true"></span>
							<span class="comment-date">{dateLabel(comment.createdAt)}</span>
							{#if comment.databaseId}
								<a
									class="comment-link"
									href={`https://github.com/${owner}/${repo}/issues/${issue.number}#issuecomment-${comment.databaseId}`}
									target="_blank"
									rel="external noreferrer"
									aria-label="Open this comment on GitHub"
									title="Open on GitHub"
								>
									<Icon name="external" size={11} />
								</a>
							{/if}
						</div>
						<div class="comment-body">
							<Markdown source={comment.body} {owner} {repo} />
						</div>
					</li>
				{/each}
			</ol>

			{#if hasNextPage}
				<button
					type="button"
					class="comments-more"
					disabled={loadingMore}
					aria-busy={loadingMore}
					onclick={() => void loadMore()}
				>
					{#if loadingMore}<Issue size={11} />{/if}
					{loadingMore ? 'Loading…' : 'Load more comments'}
				</button>
			{/if}
		{/if}

		{#if canComment}
			<form
				class="comment-composer"
				onsubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<label class="sr-only" for={`comment-${issue.number}`}>Add a comment</label>
				<textarea
					id={`comment-${issue.number}`}
					class="comment-input"
					rows="3"
					placeholder="Leave a comment…"
					bind:value={draft}
					onkeydown={handleComposerKeydown}
					disabled={posting}></textarea>
				{#if postError}
					<p class="comments-error" role="alert">{postError}</p>
				{/if}
				<div class="comment-actions">
					<span class="comment-hint">⌘↵ to post</span>
					<button
						type="submit"
						class="comment-submit"
						disabled={posting || !draft.trim()}
						aria-busy={posting}
					>
						{#if posting}<Issue size={11} />{/if}
						{posting ? 'Commenting…' : 'Comment'}
					</button>
				</div>
			</form>
		{:else}
			<div class="comments-note">
				Your GitHub sign-in has read-only access.
				<form method="GET" action={resolve('/auth/github/start')} class="comments-form">
					<input type="hidden" name="next" value={authNext} />
					<input type="hidden" name="write" value="1" />
					<button type="submit" class="comments-link">Enable editing</button>
				</form>
				to join the conversation.
			</div>
		{/if}
	{/if}
</section>

<style>
	.comments {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.comments-head {
		display: flex;
		align-items: baseline;
		gap: 8px;
	}

	.comments-title {
		margin: 0;
		color: var(--color-quiet);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.08em;
		line-height: 1;
		text-transform: uppercase;
	}

	.comments-count {
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-variant-numeric: tabular-nums;
	}

	.comments-note,
	.comments-loading {
		margin: 0;
		color: var(--color-quiet);
		font-size: 12.5px;
		line-height: 1.5;
	}

	.comments-loading {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.comments-link {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-brand-deep);
		font-family: inherit;
		font-size: inherit;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.comments-link:focus-visible {
		border-radius: 3px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.comments-form {
		display: inline;
	}

	.comments-error {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 6px;
		margin: 0;
		padding: 8px 10px;
		border: 1px solid color-mix(in oklab, var(--color-alert) 26%, var(--color-warm));
		border-radius: 8px;
		background: #fff2f1;
		color: #a9272a;
		font-size: 11.5px;
		line-height: 1.45;
	}

	.comments-retry {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-brand-deep);
		font-family: inherit;
		font-size: 11.5px;
		font-weight: 600;
		text-decoration: underline;
		cursor: pointer;
	}

	.comment-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.comment {
		padding: 10px 0;
		border-bottom: 1px solid color-mix(in oklab, var(--color-line) 72%, transparent);
	}

	.comment:first-child {
		padding-top: 2px;
	}

	.comment:last-child {
		border-bottom: 0;
		padding-bottom: 2px;
	}

	.comment-meta {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 5px;
	}

	.comment-avatar {
		position: relative;
		display: grid;
		width: 20px;
		height: 20px;
		flex: none;
		place-items: center;
		overflow: hidden;
		border-radius: 50%;
		background: var(--color-warm);
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 8px;
		font-weight: 500;
	}

	.comment-avatar img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.comment-author {
		color: var(--color-ink);
		font-size: 12px;
		font-weight: 600;
		line-height: 1.3;
	}

	.comment-dot {
		width: 2px;
		height: 2px;
		border-radius: 999px;
		background: var(--color-warm);
	}

	.comment-date {
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
	}

	.comment-link {
		display: inline-flex;
		margin-left: auto;
		color: var(--color-quiet);
		text-decoration: none;
	}

	.comment-link:focus-visible {
		border-radius: 3px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.comment-body {
		padding-left: 26px;
	}

	.comment-body :global(.md) {
		font-size: 12.5px;
		line-height: 1.58;
	}

	.comments-more {
		align-self: flex-start;
		display: inline-flex;
		height: 30px;
		align-items: center;
		gap: 5px;
		padding: 0 9px;
		border: 1px solid var(--color-warm);
		border-radius: 6px;
		background: var(--color-paper);
		color: var(--color-muted);
		font-family: inherit;
		font-size: 11.5px;
		cursor: pointer;
	}

	.comments-more:disabled {
		cursor: default;
		opacity: 0.6;
	}

	.comments-more:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.comment-composer {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin-top: 2px;
	}

	.comment-input {
		box-sizing: border-box;
		width: 100%;
		min-height: 76px;
		padding: 9px 10px;
		resize: vertical;
		border: 1px solid var(--color-warm);
		border-radius: 8px;
		background: var(--color-paper);
		color: var(--color-ink);
		font-family: inherit;
		font-size: 12.5px;
		line-height: 1.5;
	}

	.comment-input:focus {
		outline: 2px solid color-mix(in oklab, var(--color-brand) 30%, transparent);
		outline-offset: 0;
	}

	.comment-input::placeholder {
		color: var(--color-quiet);
	}

	.comment-actions {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 10px;
	}

	.comment-hint {
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9px;
	}

	.comment-submit {
		display: inline-flex;
		height: 32px;
		align-items: center;
		gap: 5px;
		padding: 0 12px;
		border: 0;
		border-radius: 7px;
		background: var(--color-brand-strong);
		color: var(--color-paper);
		font-family: inherit;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			transform 100ms ease;
	}

	.comment-submit:disabled {
		cursor: default;
		opacity: 0.55;
	}

	.comment-submit:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	@media (hover: hover) and (pointer: fine) {
		.comment-submit:hover:not(:disabled) {
			background: var(--color-brand-deep);
		}

		.comment-link:hover {
			color: var(--color-ink);
		}

		.comments-more:hover:not(:disabled) {
			background: var(--color-chip);
		}
	}

	@media (pointer: coarse) {
		.comments-more,
		.comment-submit {
			height: 44px;
		}

		.comment-input {
			font-size: 16px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.comment-submit {
			transition: none;
		}

		.comment-submit:active {
			transform: none;
		}
	}
</style>
