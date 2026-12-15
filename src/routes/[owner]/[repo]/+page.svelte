<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { replaceState } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { Edge } from '@xyflow/svelte';
	import { SvelteFlowProvider } from '@xyflow/svelte';
	import { Issue } from 'loadsv';
	import { buildBoard, filterOptions, passesFilters } from '#lib/board/graph.ts';
	import type { BoardModel, BoardNode } from '#lib/board/graph.ts';
	import BoardCanvas from '#lib/board/BoardCanvas.svelte';
	import BoardNav from '#lib/board/BoardNav.svelte';
	import IssueDrawer from '#lib/board/IssueDrawer.svelte';
	import RefreshNotice from '#lib/board/RefreshNotice.svelte';
	import GithubCatButton from '#lib/auth/GithubCatButton.svelte';
	import { authFailureMessage } from '#lib/auth/messages.ts';
	import { cleanNext } from '#lib/auth/next.ts';
	import { session, canReadProjects } from '#lib/auth/session.svelte.ts';
	import {
		GithubError,
		buildSnapshot,
		clearOtherRepoEntries,
		diffRepo,
		loadRepo,
		readSnapshot,
		repoCacheKey,
		writeRepoCache,
		writeSnapshot
	} from '#lib/github';
	import { recents } from '#lib/github/recents.svelte.ts';
	import { clearRepoCache } from '#lib/github/storage.ts';
	import type {
		FetchScope,
		GithubErrorKind,
		IssueRecord,
		IssueUpdate,
		RepoData,
		RepoDiff
	} from '#lib/github';

	interface PageParams {
		owner: string;
		repo: string;
	}

	interface RefreshOutcome {
		diff: RepoDiff | null;
		checkedAt: string;
		note: string | null;
	}

	interface LoadError {
		message: string;
		retry: 'load' | 'refresh';
		kind: GithubErrorKind | null;
	}

	let { params }: { params: PageParams } = $props();

	let owner = $derived(params.owner);
	let repo = $derived(params.repo);
	const initialScope: FetchScope = page.url.searchParams.get('scope') === 'all' ? 'all' : 'open';

	let scope = $state<FetchScope>(initialScope);
	let data = $state<RepoData | null>(null);
	let loading = $state(true);
	let refreshing = $state(false);
	let progress = $state('Loading repository…');
	let error = $state<LoadError | null>(null);
	let refreshNotice = $state<RefreshOutcome | null>(null);
	let milestones = $state<string[]>([]);
	let iterations = $state<string[]>([]);
	let assignees = $state<string[]>([]);
	let hasOpenPR = $state(false);
	let nodes = $state.raw<BoardNode[]>([]);
	let edges = $state.raw<Edge[]>([]);
	let counts = $state<BoardModel['counts'] | null>(null);
	let selectedNumber = $state<number | null>(null);
	let drawerIssue = $state<IssueRecord | null>(null);
	let drawerOpen = $state(false);
	let layoutRevision = $state(0);
	let canvas = $state<{
		fitView: () => void;
		focusIssue: (issueNumber: number) => void;
		selectIssue: (issueNumber: number) => void;
		compensateRailChange: (nextFloating: boolean) => void;
	} | null>(null);

	let options = $derived(
		data ? filterOptions(data) : { milestones: [], assignees: [], iterations: [] }
	);
	let issueIndex = $derived(
		data
			? data.issues.map((issue) => ({
					number: issue.number,
					title: issue.title,
					state: issue.state
				}))
			: []
	);
	let projectIterations = $derived(data?.meta.projectIterations ?? 'no-access');
	let authNext = $derived(page.url.pathname + page.url.search);
	let authFailed = $state(page.url.searchParams.get('auth') === 'error');
	let authFailReason = $state(page.url.searchParams.get('reason'));
	let authFailureText = $derived(authFailureMessage(authFailReason));
	let errorTitle = $derived.by(() => {
		if (!error) return '';
		if (error.kind === 'rate-limit') return 'GitHub is limiting requests';
		if (error.kind === 'not-found') return 'Repository not found';
		if (error.kind === 'auth') return 'GitHub sign-in needed';
		return error.retry === 'refresh' ? 'Could not refresh the board' : 'Could not load the board';
	});
	let signInAction = $derived(
		!!error &&
			session.configured &&
			!session.loading &&
			(error.kind === 'auth' || (error.kind === 'rate-limit' && !session.user))
	);
	let signInLabel = $derived(session.user ? 'Sign in again' : 'Sign in with GitHub');
	let privateAccessAction = $derived(
		!!error &&
			error.kind === 'not-found' &&
			session.configured &&
			!session.loading &&
			!(session.user?.scopes.includes('repo') ?? false)
	);
	let privateAccessLabel = $derived(
		session.user ? 'Enable private access' : 'Sign in for private access'
	);
	let filtersActive = $derived(
		milestones.length > 0 || iterations.length > 0 || assignees.length > 0 || hasOpenPR
	);

	let requestId = 0;
	let rebuildId = 0;
	let filterTimer: ReturnType<typeof setTimeout> | null = null;

	// Checkbox lists can change several times in a row. Coalesce them so ELK
	// lays the board out once after the last toggle instead of once per click.
	function scheduleRebuild(): void {
		if (filterTimer !== null) clearTimeout(filterTimer);
		filterTimer = setTimeout(() => {
			filterTimer = null;
			void rebuild();
		}, 140);
	}

	function cancelScheduledRebuild(): void {
		if (filterTimer !== null) {
			clearTimeout(filterTimer);
			filterTimer = null;
		}
	}

	onDestroy(cancelScheduledRebuild);

	$effect(() => {
		const targetScope = scope;
		void load(targetScope);
	});

	function currentAuth(): 'github' | 'anonymous' {
		return session.user ? 'github' : 'anonymous';
	}

	/** Projects v2 iterations need the `read:project` OAuth scope. */
	function shouldLoadIterations(): boolean {
		return session.user !== null && canReadProjects(session.user.scopes);
	}

	function cacheKeyFor(result: RepoData, auth: 'github' | 'anonymous'): string {
		return repoCacheKey(
			owner,
			repo,
			result.scope,
			auth,
			result.meta.projectIterations !== 'no-access'
		);
	}

	/** Keep the compact diff baseline in localStorage with the full cache. */
	function remember(result: RepoData, auth: 'github' | 'anonymous'): void {
		writeSnapshot(cacheKeyFor(result, auth), buildSnapshot(result));
	}

	/**
	 * A fetch that finishes after sign-out must not resurrect private data:
	 * clear any cache it just wrote and discard the result.
	 */
	function discardSignedOutResult(auth: 'github' | 'anonymous'): boolean {
		if (auth !== 'github' || session.user) return false;
		clearRepoCache();
		return true;
	}

	function handleError(err: unknown, retry: LoadError['retry']): void {
		if (err instanceof GithubError) {
			if (err.kind === 'auth') void session.reauthNeeded();
			error = { message: err.message, retry, kind: err.kind };
			return;
		}
		console.error(err);
		error = {
			message:
				retry === 'refresh'
					? 'Something went wrong while refreshing the repository.'
					: 'Something went wrong while loading the repository.',
			retry,
			kind: null
		};
	}

	function dismissAuthFailure(): void {
		authFailed = false;
		if (!page.url.searchParams.has('auth') && !page.url.searchParams.has('reason')) return;
		void replaceState(resolve(`/[owner]/[repo]?scope=${scope}`, { owner, repo }), page.state);
	}

	async function load(targetScope: FetchScope): Promise<void> {
		const id = ++requestId;
		rebuildId += 1;
		cancelScheduledRebuild();
		loading = true;
		refreshing = false;
		progress = 'Loading repository…';
		error = null;
		refreshNotice = null;
		try {
			await session.ensure();
			if (id !== requestId) return;
			const auth = currentAuth();
			const includeProjectIterations = shouldLoadIterations();
			const result = await loadRepo(owner, repo, {
				auth,
				scope: targetScope,
				refresh: false,
				includeProjectIterations,
				progress: (message) => {
					if (id === requestId) progress = message;
				}
			});
			if (id !== requestId) {
				discardSignedOutResult(auth);
				return;
			}
			if (discardSignedOutResult(auth)) return;
			data = result;
			recents.record(owner, repo, result.scope);
			remember(result, auth);
			await rebuild();
		} catch (err) {
			if (id !== requestId) return;
			handleError(err, 'load');
		} finally {
			if (id === requestId) loading = false;
		}
	}

	async function refresh(): Promise<void> {
		if (loading || refreshing) return;

		const targetScope = scope;
		const previousData = data;
		const id = ++requestId;
		cancelScheduledRebuild();
		refreshing = true;
		progress = 'Checking GitHub for updates…';
		error = null;
		refreshNotice = null;
		try {
			await session.ensure();
			if (id !== requestId) return;
			const auth = currentAuth();
			const includeProjectIterations = shouldLoadIterations();
			const key = repoCacheKey(owner, repo, targetScope, auth, includeProjectIterations);
			const before = previousData ? buildSnapshot(previousData) : readSnapshot(key);
			const result = await loadRepo(owner, repo, {
				auth,
				scope: targetScope,
				refresh: true,
				includeProjectIterations,
				progress: (message) => {
					if (id === requestId) progress = message;
				}
			});
			if (id !== requestId) {
				discardSignedOutResult(auth);
				return;
			}
			if (discardSignedOutResult(auth)) return;

			let diff: RepoDiff | null = null;
			let note: string | null = null;
			if (!before) {
				note = 'No earlier snapshot was available to compare.';
			} else if (before.source !== result.meta.source || before.scope !== result.scope) {
				note = 'The data source changed, so change details are unavailable.';
			} else {
				try {
					diff = diffRepo(before, result);
				} catch (err) {
					console.error(err);
					note = 'The saved comparison snapshot was unreadable, so change details are unavailable.';
				}
			}

			data = result;
			remember(result, auth);
			syncDrawerIssue(result);
			if (!diff || diff.hasChanges) await rebuild();
			// Sign-out or a scope change may have landed during the ELK rebuild.
			if (id !== requestId || discardSignedOutResult(auth)) return;
			refreshNotice = { diff, checkedAt: result.meta.fetchedAt, note };
		} catch (err) {
			if (id !== requestId) return;
			handleError(err, 'refresh');
		} finally {
			if (id === requestId) refreshing = false;
		}
	}

	function retry(): void {
		if (!error) return;
		if (error.retry === 'refresh') void refresh();
		else void load(scope);
	}

	async function rebuild(): Promise<void> {
		if (!data) return;
		const id = ++rebuildId;
		const model = await buildBoard(data, { milestones, assignees, iterations, hasOpenPR });
		if (id !== rebuildId) return;
		nodes = model.nodes;
		edges = model.edges;
		counts = model.counts;
		layoutRevision += 1;
		await tick();
		canvas?.fitView();
	}

	function findIssueIn(source: RepoData, issueNumber: number): IssueRecord | null {
		return (
			source.issues.find((issue) => issue.number === issueNumber) ??
			source.referencedIssues.find((issue) => issue.number === issueNumber) ??
			null
		);
	}

	function findIssue(issueNumber: number): IssueRecord | null {
		return data ? findIssueIn(data, issueNumber) : null;
	}

	/** Keep an open drawer on the fresh record, or close it if the issue vanished. */
	function syncDrawerIssue(source: RepoData): void {
		if (selectedNumber === null) return;
		const issue = findIssueIn(source, selectedNumber);
		if (!issue) {
			closeDrawer();
			return;
		}
		drawerIssue = issue;
	}

	function handleIssueClick(issueNumber: number): void {
		const issue = findIssue(issueNumber);
		if (!issue) return;
		selectedNumber = issueNumber;
		drawerIssue = issue;
		drawerOpen = true;
	}

	function selectFromSearch(issueNumber: number): void {
		handleIssueClick(issueNumber);
		canvas?.selectIssue(issueNumber);
		canvas?.focusIssue(issueNumber);
	}

	function closeDrawer(): void {
		drawerOpen = false;
		selectedNumber = null;
	}

	function handleFloatModeChange(nextFloating: boolean): void {
		canvas?.compensateRailChange(nextFloating);
	}

	/**
	 * Fold a successful edit into the board without refetching. The mutated
	 * fields come back from GitHub; dependency data is unaffected.
	 */
	function applyIssueUpdate(update: IssueUpdate): void {
		if (!data) return;
		const existing = findIssueIn(data, update.number);
		if (!existing) return;

		const merged: IssueRecord = { ...existing, ...update };
		if (update.assignees !== undefined) {
			const keptSomeone = update.assignees.some((user) =>
				existing.assignees.some((previous) => previous.login === user.login)
			);
			if (update.assignees.length === 0) merged.assignedAt = null;
			else if (!keptSomeone) merged.assignedAt = update.updatedAt;
		}
		const belongsInScope = data.scope === 'all' || merged.state === 'open';
		merged.inScope = belongsInScope;

		// Editing a field the current view filters on can move the issue on or
		// off the board. State edits also change other cards' blocker counts.
		const filters = { milestones, assignees, iterations, hasOpenPR };
		const wasVisible =
			data.issues.some((issue) => issue.number === merged.number) &&
			passesFilters(existing, filters);
		const willBeVisible = belongsInScope && passesFilters(merged, filters);
		const needsLayout = update.state !== undefined || wasVisible !== willBeVisible;

		let issues: IssueRecord[];
		let referenced: IssueRecord[];

		if (belongsInScope) {
			issues = data.issues.some((issue) => issue.number === merged.number)
				? data.issues.map((issue) => (issue.number === merged.number ? merged : issue))
				: [...data.issues, merged];
			referenced = data.referencedIssues.filter((issue) => issue.number !== merged.number);
		} else {
			issues = data.issues.filter((issue) => issue.number !== merged.number);
			referenced = data.referencedIssues.some((issue) => issue.number === merged.number)
				? data.referencedIssues.map((issue) => (issue.number === merged.number ? merged : issue))
				: [...data.referencedIssues, merged];
		}

		const next: RepoData = { ...data, issues, referencedIssues: referenced };
		data = next;
		// A slow save for the issue that was open a moment ago must not pull the
		// drawer back after the user has selected another card.
		if (drawerIssue?.number === merged.number) drawerIssue = merged;
		const auth = currentAuth();
		const key = cacheKeyFor(next, auth);
		writeSnapshot(key, buildSnapshot(next));
		writeRepoCache(key, next);
		clearOtherRepoEntries(owner, repo, auth, key);

		if (needsLayout) {
			void rebuild();
			return;
		}
		// An assignee, label, milestone or title edit leaves every card where it
		// is, so patch the payload in place instead of re-running ELK and
		// refitting the camera while the drawer is open.
		refreshIssueNode(merged);
	}

	/** Update one card's issue without replacing the board or moving the view. */
	function refreshIssueNode(issue: IssueRecord): void {
		const nodeId = `issue-${issue.number}`;
		nodes = nodes.map((node) =>
			node.id === nodeId && node.type === 'issue'
				? { ...node, data: { ...node.data, issue } }
				: node
		);
	}

	async function handleSignOut(): Promise<void> {
		rebuildId += 1;
		data = null;
		nodes = [];
		edges = [];
		counts = null;
		selectedNumber = null;
		drawerIssue = null;
		drawerOpen = false;
		layoutRevision += 1;
		await load(scope);
	}

	function changeScope(value: FetchScope): void {
		scope = value;
	}

	function changeMilestones(value: string[]): void {
		milestones = value;
		scheduleRebuild();
	}

	function changeIterations(value: string[]): void {
		iterations = value;
		scheduleRebuild();
	}

	function changeAssignees(value: string[]): void {
		assignees = value;
		scheduleRebuild();
	}

	function changeHasOpenPR(value: boolean): void {
		hasOpenPR = value;
		scheduleRebuild();
	}

	function clearFilters(): void {
		milestones = [];
		iterations = [];
		assignees = [];
		hasOpenPR = false;
		scheduleRebuild();
	}
</script>

<svelte:head>
	<title>{owner}/{repo} · unblock</title>
	<meta name="theme-color" content="#0b0b0b" />
	<meta
		name="description"
		content={`Issue dependency board for ${owner}/${repo}: blocking relationships, linked pull requests and issue detail.`}
	/>
</svelte:head>

<a class="skip-link" href="#board-canvas">Skip to the board</a>

<div class="board-shell">
	<h1 class="sr-only">{owner}/{repo} issue dependency board</h1>

	<BoardNav
		{owner}
		{repo}
		{scope}
		onscopechange={changeScope}
		{milestones}
		onmilestoneschange={changeMilestones}
		{iterations}
		oniterationschange={changeIterations}
		{assignees}
		onassigneeschange={changeAssignees}
		{hasOpenPR}
		onhasprchange={changeHasOpenPR}
		{options}
		{projectIterations}
		{counts}
		{issueIndex}
		onissueselect={selectFromSearch}
		warnings={data?.meta.warnings ?? []}
		{loading}
		{refreshing}
		{progress}
		updatedAt={data?.meta.fetchedAt ?? null}
		{authNext}
		onrefresh={() => void refresh()}
		onsignout={handleSignOut}
		onfloatmodechange={handleFloatModeChange}
	/>

	<main id="board-canvas" class="relative h-full" tabindex="-1" aria-label="Issue board">
		{#key layoutRevision}
			<SvelteFlowProvider>
				<BoardCanvas
					bind:this={canvas}
					bind:nodes
					bind:edges
					highlightNodeId={selectedNumber}
					rightInset={drawerOpen ? 476 : 0}
					onissueclick={handleIssueClick}
					onpaneclick={closeDrawer}
				/>
			</SvelteFlowProvider>
		{/key}

		{#if loading}
			<div class="board-loading" role="status" aria-busy="true" aria-live="polite">
				<span class="board-loading-mark">
					<Issue size={20} color="var(--color-muted)" />
				</span>
				<div class="board-loading-copy">
					<p class="board-loading-title">Loading repository</p>
					<p class="board-loading-step">{progress || 'Fetching issues from GitHub…'}</p>
				</div>
			</div>
		{/if}

		{#if error || authFailed}
			<div class="board-alert-stack">
				{#if error}
					<div class="board-error" role="alert">
						<p class="board-error-title">{errorTitle}</p>
						<p class="board-error-copy">{error.message}</p>
						<div class="board-error-actions">
							{#if error.kind === 'not-found'}
								{#if privateAccessAction}
									<form method="GET" action={resolve('/auth/github/start')}>
										<input type="hidden" name="next" value={cleanNext(authNext)} />
										<input type="hidden" name="private" value="1" />
										<GithubCatButton
											type="submit"
											variant="compact"
											size={14}
											label={privateAccessLabel}
										/>
									</form>
								{/if}
								<a class="board-action" href={resolve('/')}>Try another repository</a>
							{:else}
								{#if signInAction}
									<form method="GET" action={resolve('/auth/github/start')}>
										<input type="hidden" name="next" value={cleanNext(authNext)} />
										<input type="hidden" name="reauth" value="1" />
										<GithubCatButton
											type="submit"
											variant="compact"
											size={14}
											label={signInLabel}
										/>
									</form>
								{/if}
								<button type="button" class="board-action" onclick={retry}>Retry</button>
							{/if}
							{#if error.retry === 'refresh'}
								<button type="button" class="board-action" onclick={() => (error = null)}>
									Dismiss
								</button>
							{/if}
						</div>
					</div>
				{/if}

				{#if authFailed}
					<div class="board-auth-notice" role="alert">
						<div class="board-auth-notice-copy">
							<p class="board-auth-notice-title">GitHub sign-in didn’t complete</p>
							<p class="board-auth-notice-text">{authFailureText}</p>
						</div>
						<div class="board-auth-notice-actions">
							{#if session.configured}
								<form method="GET" action={resolve('/auth/github/start')}>
									<input type="hidden" name="next" value={cleanNext(authNext)} />
									<input type="hidden" name="reauth" value="1" />
									<GithubCatButton type="submit" variant="compact" size={14} label="Try again" />
								</form>
							{/if}
							<button type="button" class="board-action" onclick={dismissAuthFailure}>
								Dismiss
							</button>
						</div>
					</div>
				{/if}
			</div>
		{/if}

		{#if !loading && !error && counts && counts.issues === 0}
			<div class="board-empty">
				<div class="board-empty-card">
					<p class="board-empty-title">
						{filtersActive ? 'No issues match this view.' : 'No issues in this repository.'}
					</p>
					<p class="board-empty-copy">
						{#if filtersActive}
							The current filters hide every issue on the board.
						{:else if scope === 'open'}
							This repository has no open issues. It may still have closed ones.
						{:else}
							GitHub returned no issues for this repository.
						{/if}
					</p>
					{#if filtersActive}
						<button type="button" class="board-action is-primary" onclick={clearFilters}>
							Clear filters
						</button>
					{:else if scope === 'open'}
						<button
							type="button"
							class="board-action is-primary"
							onclick={() => changeScope('all')}
						>
							Show all issues
						</button>
					{:else}
						<button type="button" class="board-action is-primary" onclick={() => void refresh()}>
							Refresh board
						</button>
					{/if}
				</div>
			</div>
		{/if}

		<div class="board-notice-stack">
			<RefreshNotice
				{refreshing}
				{progress}
				diff={refreshNotice?.diff ?? null}
				checkedAt={refreshNotice?.checkedAt ?? null}
				note={refreshNotice?.note ?? null}
				ondismiss={() => (refreshNotice = null)}
			/>
		</div>
	</main>

	<IssueDrawer
		issue={drawerIssue}
		{data}
		open={drawerOpen}
		{owner}
		{repo}
		{authNext}
		onclose={closeDrawer}
		onupdated={applyIssueUpdate}
	/>
</div>

<style>
	.board-shell {
		height: 100dvh;
		overflow: hidden;
		background: var(--color-canvas);
		transition: padding-left 280ms cubic-bezier(0.32, 0.72, 0, 1);
	}

	/* The rail is a real column, not an overlay. */
	@media (min-width: 768px) and (min-height: 541px) {
		.board-shell {
			padding-left: var(--rail-width);
		}

		:global(html.rail-floating) .board-shell {
			padding-left: 0;
		}

		/* Centre board overlays in the strip left clear by a floating rail on
		   the left half; BoardNav publishes that edge as --rail-float-chrome-left. */
		:global(html.rail-floating) .board-alert-stack,
		:global(html.rail-floating) .board-notice-stack {
			left: calc(50% + var(--rail-float-chrome-left, 0px) / 2);
		}

		:global(html.rail-floating) .board-loading {
			padding-left: calc(24px + var(--rail-float-chrome-left, 0px));
		}

		:global(html.rail-floating) .board-empty {
			padding-left: calc(24px + var(--rail-float-chrome-left, 0px));
		}

		@media (prefers-reduced-motion: no-preference) {
			:global(html.rail-collapsed) .board-shell {
				transition-duration: 220ms;
			}
		}
	}

	.board-notice-stack {
		position: absolute;
		bottom: max(1.25rem, calc(env(safe-area-inset-bottom, 0px) + 0.75rem));
		left: 50%;
		z-index: 30;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 8px;
		width: min(440px, calc(100vw - 2rem));
		transform: translateX(-50%);
		pointer-events: none;
	}

	.board-notice-stack > :global(*) {
		pointer-events: auto;
	}

	.board-loading {
		position: absolute;
		inset: 0;
		z-index: 20;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 14px;
		padding: 24px;
		background: color-mix(in oklab, var(--color-canvas) 78%, transparent);
		-webkit-backdrop-filter: blur(3px);
		backdrop-filter: blur(3px);
	}

	.board-loading-mark {
		display: grid;
		place-items: center;
		color: var(--color-muted);
	}

	.board-loading-copy {
		text-align: center;
	}

	.board-loading-title {
		margin: 0;
		color: var(--color-ink);
		font-size: 13px;
		font-weight: 600;
		line-height: 1.3;
	}

	.board-loading-step {
		max-width: 34ch;
		margin: 3px 0 0;
		color: var(--color-muted);
		font-size: 12px;
		line-height: 1.45;
	}

	.board-alert-stack {
		position: absolute;
		top: max(1rem, calc(env(safe-area-inset-top, 0px) + 0.5rem));
		left: 50%;
		z-index: 40;
		display: flex;
		flex-direction: column;
		gap: 8px;
		width: min(440px, calc(100vw - 2rem));
		transform: translateX(-50%);
		pointer-events: none;
	}

	.board-alert-stack > :global(*) {
		pointer-events: auto;
	}

	.board-error {
		padding: 12px 14px;
		border: 1px solid color-mix(in oklab, var(--color-alert) 20%, var(--color-line));
		border-radius: 10px;
		background: var(--color-paper);
		box-shadow: 0 1px 2px rgb(29 29 29 / 0.04);
	}

	.board-error-title {
		margin: 0;
		color: #a9272a;
		font-size: 13px;
		font-weight: 600;
		line-height: 1.35;
	}

	.board-error-copy {
		margin: 4px 0 0;
		color: var(--color-muted);
		font-size: 12px;
		line-height: 1.45;
	}

	.board-error-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-top: 12px;
	}

	.board-action {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		height: 32px;
		padding: 0 12px;
		border: 1px solid var(--color-warm);
		border-radius: 8px;
		background: var(--color-paper);
		color: var(--color-ink);
		font-family: inherit;
		font-size: 12px;
		font-weight: 500;
		text-decoration: none;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			border-color 120ms ease,
			transform 100ms ease;
	}

	.board-action:active {
		transform: scale(0.98);
	}

	.board-action:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.board-action.is-primary {
		border-color: var(--color-brand-strong);
		background: var(--color-brand-strong);
		color: var(--color-paper);
	}

	@media (hover: hover) and (pointer: fine) {
		.board-action:hover {
			background: var(--color-chip);
		}

		.board-action.is-primary:hover {
			background: var(--color-brand-deep);
		}
	}

	.board-auth-notice {
		padding: 12px 14px;
		border: 1px solid var(--color-line);
		border-radius: 10px;
		background: var(--color-paper);
		box-shadow: 0 1px 2px rgb(29 29 29 / 0.04);
	}

	.board-auth-notice-title {
		margin: 0;
		color: var(--color-ink);
		font-size: 13px;
		font-weight: 600;
		line-height: 1.35;
	}

	.board-auth-notice-text {
		margin: 3px 0 0;
		color: var(--color-muted);
		font-size: 12px;
		line-height: 1.45;
	}

	.board-auth-notice-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-top: 12px;
	}

	.board-empty {
		position: absolute;
		inset: 0;
		z-index: 22;
		display: grid;
		padding: 24px;
		place-items: center;
		pointer-events: none;
	}

	.board-empty-card {
		width: min(360px, 100%);
		padding: 22px;
		border: 1px solid var(--color-line);
		border-radius: 12px;
		background: var(--color-paper);
		box-shadow: 0 1px 2px rgb(29 29 29 / 0.04);
		text-align: center;
		pointer-events: auto;
	}

	.board-empty-title {
		margin: 0;
		color: var(--color-ink);
		font-size: 16px;
		font-weight: 600;
		letter-spacing: -0.01em;
		line-height: 1.3;
	}

	.board-empty-copy {
		margin: 6px 0 16px;
		color: var(--color-muted);
		font-size: 12px;
		line-height: 1.5;
	}

	@media (max-width: 767px), (max-height: 540px) {
		.board-alert-stack {
			top: calc(max(12px, env(safe-area-inset-top, 0px)) + 72px);
		}

		.board-empty {
			padding: 16px;
		}

		.board-empty-card {
			padding: 20px;
		}

		.board-action {
			height: 44px;
		}
	}

	@media (pointer: coarse) {
		.board-action {
			height: 44px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.board-shell {
			transition: none;
		}

		.board-action {
			transition: none;
		}

		.board-action:active {
			transform: none;
		}
	}
</style>
