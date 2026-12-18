<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import { SvelteMap, SvelteURLSearchParams } from 'svelte/reactivity';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { Edge } from '@xyflow/svelte';
	import { SvelteFlowProvider } from '@xyflow/svelte';
	import { buildBoard, filterOptions, passesFilters } from '#lib/board/graph.ts';
	import type { BoardModel, BoardNode } from '#lib/board/graph.ts';
	import BoardCanvas from '#lib/board/BoardCanvas.svelte';
	import BoardNav from '#lib/board/BoardNav.svelte';
	import IssueDrawer from '#lib/board/IssueDrawer.svelte';
	import LoadingState from '#lib/board/LoadingState.svelte';
	import RefreshNotice from '#lib/board/RefreshNotice.svelte';
	import { authFailureMessage } from '#lib/auth/messages.ts';
	import { cleanNext } from '#lib/auth/next.ts';
	import { canReadProjects, canWriteProjects, session } from '#lib/auth/session.svelte.ts';
	import {
		GithubError,
		addIssueToProject,
		buildSnapshot,
		clearOtherRepoEntries,
		clearProjectItemOption,
		diffRepo,
		loadIssueProject,
		loadRepo,
		readSnapshot,
		removeProjectItem,
		repoCacheKey,
		setProjectItemOption,
		writeRepoCache,
		writeSnapshot
	} from '#lib/github';
	import { recents } from '#lib/github/recents.svelte.ts';
	import { clearRepoCache } from '#lib/github/storage.ts';
	import Icon from '#lib/ui/Icon.svelte';
	import type {
		FetchScope,
		GithubErrorKind,
		IssueRecord,
		IssueProjectState,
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
	let canvas = $state<{ fitView: () => void; focusIssue: (issueNumber: number) => void } | null>(
		null
	);

	let options = $derived(
		data ? filterOptions(data) : { milestones: [], assignees: [], iterations: [] }
	);
	let issueIndex = $derived(
		(data?.issues ?? []).map((issue) => ({
			number: issue.number,
			title: issue.title,
			state: issue.state
		}))
	);
	let boardAccess = $derived(session.user !== null && canReadProjects(session.user.scopes));
	let canManageProject = $derived(session.user !== null && canWriteProjects(session.user.scopes));

	/* --- project fields in the issue drawer --- */

	let projectState = $state.raw<IssueProjectState | null>(null);
	let projectStateIssue = $state<number | null>(null);
	let projectStateLoading = $state(false);
	let projectStateError = $state<string | null>(null);
	let projectStateTicket = 0;
	const projectStateCache = new SvelteMap<number, IssueProjectState>();

	let drawerProject = $derived(
		projectStateIssue === drawerIssue?.number ? (projectState?.current ?? null) : null
	);
	let drawerProjects = $derived(
		projectStateIssue === drawerIssue?.number ? (projectState?.projects ?? []) : []
	);
	let drawerProjectVisible = $derived(boardAccess && drawerIssue !== null);
	let drawerProjectLoading = $derived(
		projectStateIssue === drawerIssue?.number && projectStateLoading
	);
	let drawerProjectError = $derived(
		projectStateIssue === drawerIssue?.number ? projectStateError : null
	);

	async function ensureProjectContext(issueNumber: number, force = false): Promise<void> {
		if (!force && projectStateCache.has(issueNumber)) {
			projectStateTicket += 1;
			projectStateIssue = issueNumber;
			projectState = projectStateCache.get(issueNumber) ?? null;
			projectStateLoading = false;
			projectStateError = null;
			return;
		}
		const ticket = ++projectStateTicket;
		projectStateIssue = issueNumber;
		projectState = null;
		projectStateLoading = true;
		projectStateError = null;
		try {
			const state = await loadIssueProject(owner, repo, issueNumber);
			if (ticket !== projectStateTicket || !alive) return;
			projectStateCache.set(issueNumber, state);
			projectState = state;
		} catch (err) {
			if (ticket !== projectStateTicket || !alive) return;
			projectStateError =
				err instanceof GithubError ? err.message : 'Could not load project fields.';
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
		} finally {
			if (ticket === projectStateTicket) projectStateLoading = false;
		}
	}

	function resetProjectContext(): void {
		projectStateTicket += 1;
		projectStateIssue = null;
		projectState = null;
		projectStateLoading = false;
		projectStateError = null;
	}

	function retryDrawerProject(): void {
		const issue = drawerIssue;
		if (!issue || !boardAccess) return;
		projectStateCache.delete(issue.number);
		void ensureProjectContext(issue.number, true);
	}

	$effect(() => {
		const issueNumber = drawerOpen ? (drawerIssue?.number ?? null) : null;
		const login = session.user?.login ?? null;
		const readable = boardAccess;
		if (issueNumber === null || !login || !readable) {
			untrack(() => resetProjectContext());
			return;
		}
		untrack(() => void ensureProjectContext(issueNumber));
	});

	function storeProjectState(issueNumber: number, state: IssueProjectState): void {
		projectStateCache.set(issueNumber, state);
		if (projectStateIssue === issueNumber) projectState = state;
	}

	async function changeDrawerProjectField(fieldId: string, optionId: string | null): Promise<void> {
		const state = projectState;
		const issueNumber = projectStateIssue;
		const context = state?.current;
		if (!state || !context || issueNumber === null) return;
		const field = context.fields.find((entry) => entry.id === fieldId);
		if (!field) return;
		const option = optionId ? (field.options.find((entry) => entry.id === optionId) ?? null) : null;
		if (option) {
			await setProjectItemOption(context.projectId, context.itemId, fieldId, option.id);
		} else {
			await clearProjectItemOption(context.projectId, context.itemId, fieldId);
		}
		if (projectStateIssue !== issueNumber || projectState?.current?.itemId !== context.itemId)
			return;
		const current = projectState ?? state;
		const values = { ...context.values };
		if (option) {
			values[fieldId] = {
				fieldId,
				fieldName: field.name,
				optionId: option.id,
				optionName: option.name,
				optionColor: option.color
			};
		} else {
			delete values[fieldId];
		}
		storeProjectState(issueNumber, {
			...current,
			current: { ...context, values }
		});
	}

	async function changeDrawerProject(targetProjectId: string | null): Promise<void> {
		const state = projectState;
		const issue = drawerIssue;
		const issueNumber = projectStateIssue;
		if (!state || !issue || issueNumber === null) return;
		const current = state.current;
		if ((current?.projectId ?? null) === targetProjectId) return;

		if (targetProjectId === null) {
			if (!current) return;
			await removeProjectItem(current.projectId, current.itemId);
			const fresh = await loadIssueProject(owner, repo, issue.number);
			storeProjectState(issueNumber, fresh);
			return;
		}

		const target = state.projects.find((entry) => entry.id === targetProjectId);
		if (!target) {
			throw new Error(
				'That project is no longer linked to this repository. Refresh and try again.'
			);
		}
		if (!issue.id) {
			throw new Error(
				'Refresh the graph to load this issue’s GitHub ID before assigning a project.'
			);
		}

		const newItemId = await addIssueToProject(target.id, issue.id);
		if (current && current.projectId !== target.id) {
			try {
				await removeProjectItem(current.projectId, current.itemId);
			} catch (err) {
				// Roll the new membership back so the drawer keeps showing what is
				// still on GitHub if the old project item could not be removed.
				try {
					await removeProjectItem(target.id, newItemId);
				} catch {
					// Reloading below reflects whatever is actually on GitHub.
				}
				const fresh = await loadIssueProject(owner, repo, issue.number).catch(() => null);
				if (fresh) storeProjectState(issueNumber, fresh);
				throw err;
			}
		}

		const fresh = await loadIssueProject(owner, repo, issue.number);
		storeProjectState(issueNumber, fresh);
	}

	let projectIterations = $derived(data?.meta.projectIterations ?? 'no-access');
	let currentUrl = $derived(page.shallow?.url ?? page.url);
	let authNext = $derived(currentUrl.pathname + currentUrl.search);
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
	let navUpdatedAt = $derived(data?.meta.fetchedAt ?? null);

	let requestId = 0;
	let rebuildId = 0;
	let filterTimer: ReturnType<typeof setTimeout> | null = null;
	let alive = true;

	// Checkbox lists can change several times in a row. Coalesce them so ELK
	// lays the graph out once after the last toggle instead of once per click.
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

	onDestroy(() => {
		alive = false;
		cancelScheduledRebuild();
	});

	$effect(() => {
		const targetScope = scope;
		void load(targetScope);
	});

	function updateUrlState(): void {
		if (!alive) return;
		const params = new SvelteURLSearchParams(currentUrl.search);
		params.delete('auth');
		params.delete('reason');
		params.delete('view');
		params.delete('project');
		params.delete('pview');
		params.set('scope', scope);
		const search = params.toString();
		const next = `${currentUrl.pathname}${search ? `?${search}` : ''}`;
		const current = `${currentUrl.pathname}${currentUrl.search}`;
		// The URL is built from the route's own pathname, so it is already base-aware.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		if (next !== current) void goto(next, { state: page.state, shallow: true, replace: true });
	}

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
	async function discardSignedOutResult(auth: 'github' | 'anonymous'): Promise<boolean> {
		if (auth !== 'github' || session.user) return false;
		await clearRepoCache();
		return true;
	}

	function handleError(err: unknown, retry: LoadError['retry']): void {
		if (err instanceof GithubError) {
			if (err.kind === 'auth') void session.refresh();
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
		if (!currentUrl.searchParams.has('auth') && !currentUrl.searchParams.has('reason')) return;
		updateUrlState();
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
				await discardSignedOutResult(auth);
				return;
			}
			if (await discardSignedOutResult(auth)) return;
			data = result;
			recents.record(owner, repo, result.scope);
			remember(result, auth);
			await rebuild();
			syncDrawerIssue(result);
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
				await discardSignedOutResult(auth);
				return;
			}
			if (await discardSignedOutResult(auth)) return;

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
			projectStateCache.clear();
			if (drawerOpen && drawerIssue && boardAccess) {
				void ensureProjectContext(drawerIssue.number, true);
			}
			if (!diff || diff.hasChanges) await rebuild();
			// Sign-out or a scope change may have landed during the ELK rebuild.
			if (id !== requestId || (await discardSignedOutResult(auth))) return;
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
		const base = findIssueIn(source, selectedNumber);
		if (!base) {
			clearFocus();
			return;
		}
		drawerIssue = base;
	}

	function handleIssueClick(issueNumber: number): void {
		const issue = findIssue(issueNumber);
		if (!issue) return;
		selectedNumber = issueNumber;
		drawerIssue = issue;
		drawerOpen = true;
	}

	/** Open an issue and bring its card into focus on the graph. */
	function focusIssueEverywhere(issueNumber: number): void {
		handleIssueClick(issueNumber);
		canvas?.focusIssue(issueNumber);
	}

	function closeDrawer(): void {
		drawerOpen = false;
	}

	/**
	 * Closing details is not the same as losing the place. The issue stays in
	 * focus until another issue is chosen or the canvas is cleared.
	 */
	function clearFocus(): void {
		closeDrawer();
		selectedNumber = null;
		drawerIssue = null;
	}

	/**
	 * Fold a successful edit into the board without refetching. The mutated
	 * fields come back from GitHub; dependency data is unaffected.
	 */
	function applyIssueUpdate(update: IssueUpdate): void {
		const dataIssue = data ? findIssueIn(data, update.number) : null;
		if (!data || !dataIssue) return;

		const merged: IssueRecord = { ...dataIssue, ...update };
		merged.inScope = data.scope === 'all' || merged.state === 'open';

		const filters = { milestones, assignees, iterations, hasOpenPR };
		const wasVisible =
			data.issues.some((issue) => issue.number === merged.number) &&
			passesFilters(dataIssue, filters);
		const willBeVisible = merged.inScope && passesFilters(merged, filters);
		const needsLayout = update.state !== undefined || wasVisible !== willBeVisible;

		let issues: IssueRecord[];
		let referenced: IssueRecord[];
		if (merged.inScope) {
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
		const auth = currentAuth();
		const key = cacheKeyFor(next, auth);
		writeSnapshot(key, buildSnapshot(next));
		void writeRepoCache(key, next);
		void clearOtherRepoEntries(owner, repo, auth, key);

		if (needsLayout) void rebuild();
		else refreshIssueNode(merged);

		// A slow save for the issue that was open a moment ago must not pull the
		// drawer back after the user has selected another card.
		if (drawerIssue?.number === merged.number) drawerIssue = merged;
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
		projectStateCache.clear();
		resetProjectContext();
		updateUrlState();
		await load(scope);
	}

	function changeScope(value: FetchScope): void {
		scope = value;
		updateUrlState();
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
		content={`Issue dependency graph for ${owner}/${repo} with GitHub project field controls.`}
	/>
</svelte:head>

{#snippet authFailureNotice()}
	<div class="board-auth-notice" role="alert">
		<div class="board-auth-notice-copy">
			<p class="board-auth-notice-title">GitHub sign-in didn’t complete</p>
			<p class="board-auth-notice-text">{authFailureText}</p>
		</div>
		<div class="board-auth-notice-actions">
			{#if session.configured}
				<form method="GET" action={resolve('/auth/github/start')}>
					<input type="hidden" name="next" value={cleanNext(authNext)} />
					<button type="submit" class="board-action is-github">
						<Icon name="github" size={13} />
						Try again
					</button>
				</form>
			{/if}
			<button type="button" class="board-action" onclick={dismissAuthFailure}> Dismiss </button>
		</div>
	</div>
{/snippet}

<a class="skip-link" href="#board-canvas">Skip to the board</a>

<div class="board-shell">
	<h1 class="sr-only">{owner}/{repo} issue dependency graph</h1>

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
		onissueselect={focusIssueEverywhere}
		warnings={data?.meta.warnings ?? []}
		{loading}
		{refreshing}
		{progress}
		updatedAt={navUpdatedAt}
		{authNext}
		onrefresh={() => void refresh()}
		onsignout={handleSignOut}
	/>

	<main id="board-canvas" class="workspace" tabindex="-1" aria-label="Issue workspace">
		<section class="pane graph-pane" aria-label="Dependency graph">
			{#key layoutRevision}
				<SvelteFlowProvider>
					<BoardCanvas
						bind:this={canvas}
						bind:nodes
						bind:edges
						highlightNodeId={selectedNumber}
						onissueclick={handleIssueClick}
						onpaneclick={clearFocus}
					/>
				</SvelteFlowProvider>
			{/key}

			{#if loading}
				<LoadingState
					title="Loading repository"
					step={progress || 'Fetching issues from GitHub…'}
				/>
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
											<button type="submit" class="board-action is-github">
												<Icon name="github" size={13} />
												{privateAccessLabel}
											</button>
										</form>
									{/if}
									<a class="board-action" href={resolve('/')}>Try another repository</a>
								{:else}
									{#if signInAction}
										<form method="GET" action={resolve('/auth/github/start')}>
											<input type="hidden" name="next" value={cleanNext(authNext)} />
											<button type="submit" class="board-action is-github">
												<Icon name="github" size={13} />
												{signInLabel}
											</button>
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
						{@render authFailureNotice()}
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
		</section>
	</main>

	<IssueDrawer
		issue={drawerIssue}
		{data}
		open={drawerOpen}
		{owner}
		{repo}
		{authNext}
		projectVisible={drawerProjectVisible}
		project={drawerProject}
		projects={drawerProjects}
		projectLoading={drawerProjectLoading}
		projectError={drawerProjectError}
		{canManageProject}
		onclose={closeDrawer}
		onupdated={applyIssueUpdate}
		onprojectfieldchange={changeDrawerProjectField}
		onprojectchange={changeDrawerProject}
		onretryproject={retryDrawerProject}
	/>
</div>

<style>
	.board-shell {
		--frame-pad: clamp(10px, 1.2vw, 18px);
		height: 100dvh;
		overflow: hidden;
		background: var(--color-canvas);
		transition: padding-left 280ms cubic-bezier(0.32, 0.72, 0, 1);
	}

	.workspace {
		position: relative;
		display: grid;
		box-sizing: border-box;
		height: 100%;
		min-height: 0;
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr);
	}

	.pane {
		position: relative;
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}

	.graph-pane {
		background: var(--color-canvas);
	}

	@media (min-width: 768px) and (min-height: 541px) {
		.board-shell {
			padding-left: var(--rail-width);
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

	.board-action.is-github {
		border-color: #0b0b0b;
		background: #0b0b0b;
		color: var(--color-paper);
	}

	@media (hover: hover) and (pointer: fine) {
		.board-action:hover {
			background: var(--color-chip);
		}

		.board-action.is-primary:hover {
			background: var(--color-brand-deep);
		}

		.board-action.is-github:hover {
			border-color: #242424;
			background: #242424;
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
