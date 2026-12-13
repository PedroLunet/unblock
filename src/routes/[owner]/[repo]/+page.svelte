<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { MediaQuery, SvelteURLSearchParams } from 'svelte/reactivity';
	import { fade, fly } from 'svelte/transition';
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
	import ProjectBoardView from '#lib/board/ProjectBoard.svelte';
	import RefreshNotice from '#lib/board/RefreshNotice.svelte';
	import { authFailureMessage } from '#lib/auth/messages.ts';
	import { cleanNext } from '#lib/auth/next.ts';
	import {
		canReadProjects,
		canWriteIssues,
		canWriteProjects,
		session
	} from '#lib/auth/session.svelte.ts';
	import {
		GithubError,
		addIssueToProject,
		buildSnapshot,
		clearOtherRepoEntries,
		clearProjectBoardCache,
		clearProjectItemOption,
		clearProjectListingCache,
		createIssueInProject,
		diffRepo,
		groupFieldForView,
		loadProjectBoard,
		loadProjectItems,
		loadRepo,
		loadRepoProjects,
		orderProjectViews,
		projectFieldById,
		readProjectSelection,
		readProjectViewOrder,
		readSnapshot,
		removeProjectItem,
		repoCacheKey,
		setProjectItemOption,
		withItemOption,
		withProjectItem,
		withoutProjectItem,
		writeProjectBoardCache,
		writeProjectSelection,
		writeProjectViewOrder,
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
		IssueUpdate,
		ProjectBoard,
		ProjectField,
		ProjectFieldOption,
		ProjectItemContext,
		ProjectItemRecord,
		ProjectSummary,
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

	/**
	 * The graph is the workspace. The project board is an optional companion
	 * pane, never a destination of its own: the same issue stays in focus on
	 * both sides so the dependency and the project context read together.
	 */
	type WorkspaceLayout = 'graph' | 'split';

	const SPLIT_KEY = 'unblock:workspace-split:v1';
	const DEFAULT_SPLIT = 0.54;
	const MIN_GRAPH_PX = { split: 380, stacked: 240 };
	const MIN_BOARD_PX = { split: 360, stacked: 260 };

	function readSplitRatio(): number {
		try {
			if (typeof localStorage === 'undefined') return DEFAULT_SPLIT;
			const value = Number(localStorage.getItem(SPLIT_KEY));
			return Number.isFinite(value) && value >= 0.25 && value <= 0.75 ? value : DEFAULT_SPLIT;
		} catch {
			return DEFAULT_SPLIT;
		}
	}

	let { params }: { params: PageParams } = $props();

	let owner = $derived(params.owner);
	let repo = $derived(params.repo);
	const initialScope: FetchScope = page.url.searchParams.get('scope') === 'all' ? 'all' : 'open';
	const requestedLayout = page.url.searchParams.get('view');
	const initialLayout: WorkspaceLayout =
		requestedLayout === 'split' || requestedLayout === 'board' ? 'split' : 'graph';
	const requestedProjectNumber = Number(page.url.searchParams.get('project')) || null;
	const requestedViewNumber = Number(page.url.searchParams.get('pview')) || null;
	let pendingRequestedProject: number | null = requestedProjectNumber;
	let pendingRequestedView: number | null = requestedViewNumber;
	const storedProject = readProjectSelection(page.params.owner ?? '', page.params.repo ?? '');

	let layout = $state<WorkspaceLayout>(initialLayout);
	let scope = $state<FetchScope>(initialScope);
	// Layout switches keep the graph mounted instead of swapping documents; only
	// the companion board pane enters and leaves.
	const viewMotion = new MediaQuery('(prefers-reduced-motion: reduce)', false);
	// Must match the CSS split breakpoint: in a stacked split the desktop drawer
	// still covers the graph's right edge.
	const stackedSplit = new MediaQuery('(max-width: 900px)', false);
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

	let projects = $state.raw<ProjectSummary[]>([]);
	let repositoryId = $state('');
	let projectBoard = $state.raw<ProjectBoard | null>(null);
	let selectedProjectId = $state(storedProject?.projectId ?? '');
	let projectViewNumber = $state<number | null>(
		requestedViewNumber ?? storedProject?.viewNumber ?? null
	);
	let projectsLoading = $state(false);
	let boardLoading = $state(false);
	let boardRefreshing = $state(false);
	// A saved board is on screen and the network copy is being refreshed.
	let boardRevalidating = $state(false);
	let boardProgress = $state('');
	let boardError = $state<string | null>(null);
	let projectsFor: string | null = null;
	let projectsRequestId = 0;
	let boardRequestId = 0;
	let loadingBoardKey: string | null = null;
	let warmupHandle: number | null = null;
	let warmupIsIdle = false;
	let warmupFor: string | null = null;

	let options = $derived(
		data ? filterOptions(data) : { milestones: [], assignees: [], iterations: [] }
	);
	let issueIndex = $derived.by(() => {
		const map: Record<number, { number: number; title: string; state: 'open' | 'closed' }> = {};
		for (const issue of data?.issues ?? []) {
			map[issue.number] = { number: issue.number, title: issue.title, state: issue.state };
		}
		// The board can hold closed items outside the open-scope graph; search
		// covers both panes so a project-only issue is still reachable.
		if (layout === 'split') {
			for (const item of projectBoard?.items ?? []) {
				if (!item.issue || map[item.issue.number]) continue;
				map[item.issue.number] = {
					number: item.issue.number,
					title: item.issue.title,
					state: item.issue.state
				};
			}
		}
		return Object.values(map);
	});
	let boardAccess = $derived(session.user !== null && canReadProjects(session.user.scopes));
	let canWriteBoard = $derived(session.user !== null && canWriteProjects(session.user.scopes));
	let canCreateIssues = $derived(session.user !== null && canWriteIssues(session.user.scopes));

	/**
	 * A board item carries its own issue payload, but the repository fetch has
	 * the richer dependency/linked-PR data. Prefer the repository record and
	 * overlay fresh board fields.
	 */
	function mergeBoardIssue(base: IssueRecord, incoming: IssueRecord): IssueRecord {
		const useIncoming = incoming.updatedAt >= base.updatedAt;
		const newer = useIncoming
			? incoming
			: {
					...base,
					// The repository fetch has the richer dependency/PR data; only
					// the fields both sources carry are taken from the newer record.
					blockedBy: base.blockedBy,
					blocks: base.blocks,
					linkedPRs: base.linkedPRs,
					inScope: base.inScope,
					prScan: base.prScan
				};
		return {
			...base,
			title: newer.title || base.title,
			state: newer.state,
			body: newer.body,
			updatedAt: newer.updatedAt,
			closedAt: newer.closedAt,
			assignees: newer.assignees,
			labels: newer.labels,
			milestone: newer.milestone,
			iterations: newer.iterations,
			comments: Math.max(incoming.comments, base.comments),
			reactions: newer.reactions ?? base.reactions,
			blockedBy: base.blockedBy,
			blocks: base.blocks,
			linkedPRs: base.linkedPRs,
			inScope: base.inScope,
			prScan: base.prScan
		};
	}

	let boardIssueMap = $derived.by(() => {
		const map: Record<number, IssueRecord> = {};
		if (data) {
			for (const issue of data.issues) map[issue.number] = issue;
			for (const issue of data.referencedIssues) map[issue.number] = issue;
		}
		for (const item of projectBoard?.items ?? []) {
			if (!item.issue) continue;
			const base = map[item.issue.number];
			map[item.issue.number] = base ? mergeBoardIssue(base, item.issue) : item.issue;
		}
		return map;
	});
	let drawerData = $derived.by((): RepoData | null => {
		const values = Object.values(boardIssueMap);
		if (!data) {
			if (!projectBoard || values.length === 0) return null;
			// The project can finish loading before the repository fetch. Board
			// items already carry everything the drawer needs, so let it open
			// instead of making the first card click a no-op.
			return {
				owner,
				repo,
				scope,
				issues: values,
				referencedIssues: [],
				edges: [],
				prs: {},
				meta: {
					nameWithOwner: `${owner}/${repo}`,
					scope,
					source: 'graphql',
					requestCount: 0,
					rateLimit: null,
					totalIssues: values.length,
					truncatedIssues: false,
					prLinkDetection: 'Project board item data',
					nativeRelationships: 'used',
					projectIterations: 'used',
					warnings: [],
					fetchDurationMs: 0,
					fetchedAt: projectBoard.fetchedAt,
					fromCache: projectBoard.fromCache
				}
			};
		}
		if (values.length === 0) return data;
		return { ...data, issues: values };
	});
	let boardCardIssues = $derived(
		(projectBoard?.items ?? []).flatMap((item) =>
			item.issue ? [boardIssueMap[item.issue.number] ?? item.issue] : []
		)
	);
	let boardDialogIssues = $derived.by(() => {
		const map: Record<number, IssueRecord> = {};
		if (data) {
			for (const issue of data.issues) map[issue.number] = issue;
			for (const issue of data.referencedIssues) map[issue.number] = issue;
		}
		for (const item of projectBoard?.items ?? []) {
			if (item.issue) map[item.issue.number] = item.issue;
		}
		return Object.values(map).sort((a, b) => b.number - a.number);
	});
	let boardCounts = $derived.by(() => {
		if (!projectBoard) return null;
		return {
			items: projectBoard.items.length,
			views: projectBoard.views.length
		};
	});
	let drawerProject = $derived.by((): ProjectItemContext | null => {
		if (!projectBoard || !drawerIssue) return null;
		const item = projectBoard.items.find((entry) => entry.issue?.number === drawerIssue?.number);
		if (!item) return null;
		return {
			projectId: projectBoard.id,
			projectTitle: projectBoard.title,
			projectUrl: projectBoard.url,
			itemId: item.id,
			fields: projectBoard.fields,
			values: item.fields
		};
	});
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
	let splitBoardLoading = $derived(layout === 'split' && (projectsLoading || boardLoading));
	let navLoading = $derived(loading || splitBoardLoading);
	let navRefreshing = $derived(refreshing || (layout === 'split' && boardRefreshing));
	let navProgress = $derived.by(() => {
		if (loading) return progress;
		if (layout === 'split' && (projectsLoading || boardLoading)) {
			return boardProgress || 'Loading project board…';
		}
		if (refreshing) return progress;
		if (layout === 'split' && boardRefreshing) return boardProgress || progress;
		return progress;
	});
	// The rail reports the oldest source on screen: refreshing should not claim
	// fresh data while one of the two panes is still from an earlier fetch.
	let navUpdatedAt = $derived.by(() => {
		const times = [
			data?.meta.fetchedAt ?? null,
			layout === 'split' ? (projectBoard?.fetchedAt ?? null) : null
		].filter((value): value is string => value !== null);
		if (times.length === 0) return null;
		return times.reduce((oldest, value) =>
			new Date(value).getTime() < new Date(oldest).getTime() ? value : oldest
		);
	});
	// The drawer sits over the board in a side-by-side split, but over the graph
	// when the split stacks. Leave the card clear of it in the latter case.
	let graphFocusInsetRight = $derived(layout === 'split' && !stackedSplit.current ? 0 : 220);
	let split = $state(readSplitRatio());
	let workspaceEl = $state<HTMLElement | null>(null);
	let resizing = $state(false);
	let dragPointerId: number | null = null;
	let dragMetrics: { start: number; available: number; vertical: boolean } | null = null;
	let splitHandleEl: HTMLElement | null = null;
	let liveSplit = DEFAULT_SPLIT;
	let lastPointerX = 0;
	let lastPointerY = 0;

	// The committed ratio lives on the workspace itself; during a drag the grid
	// track is written directly, so Svelte never re-renders per pointer move.
	$effect(() => {
		const el = workspaceEl;
		if (!el) return;
		el.style.setProperty('--split', String(split));
	});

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
		cancelBoardWarmup();
	});

	/* --- split pane: the black gutter is the resize control --- */

	function splitMetrics(): { start: number; available: number; vertical: boolean } | null {
		const el = workspaceEl;
		if (!el) return null;
		const rect = el.getBoundingClientRect();
		const style = getComputedStyle(el);
		const vertical = stackedSplit.current;
		const handle = el.querySelector<HTMLElement>('.split-handle');
		const handleRect = handle?.getBoundingClientRect();
		const gap = handleRect ? (vertical ? handleRect.height : handleRect.width) : 18;
		const paddingStart = parseFloat(vertical ? style.paddingTop : style.paddingLeft) || 0;
		const paddingEnd = parseFloat(vertical ? style.paddingBottom : style.paddingRight) || 0;
		const total = (vertical ? rect.height : rect.width) - paddingStart - paddingEnd;
		return {
			start: (vertical ? rect.top : rect.left) + paddingStart + gap / 2,
			available: Math.max(1, total - gap),
			vertical
		};
	}

	function clampRatio(
		value: number,
		metrics: { start: number; available: number; vertical: boolean } | null = splitMetrics()
	): number {
		if (!metrics) return Math.min(0.75, Math.max(0.25, value));
		const graphMin = metrics.vertical ? MIN_GRAPH_PX.stacked : MIN_GRAPH_PX.split;
		const boardMin = metrics.vertical ? MIN_BOARD_PX.stacked : MIN_BOARD_PX.split;
		const min = Math.min(0.5, graphMin / metrics.available);
		const max = Math.max(0.5, 1 - boardMin / metrics.available);
		return Math.min(max, Math.max(min, value));
	}

	function splitRatioFromPoint(
		x: number,
		y: number,
		metrics: { start: number; available: number; vertical: boolean }
	): number {
		const pointer = metrics.vertical ? y : x;
		return clampRatio((pointer - metrics.start) / metrics.available, metrics);
	}

	/**
	 * The pointer writes the grid track directly, in the same task as the move,
	 * so the seam never waits a frame to catch up. The browser already paints at
	 * most once per frame, so extra style writes are coalesced for free. The
	 * committed `split` state is only written on release.
	 */
	function setLiveSplit(ratio: number): void {
		liveSplit = ratio;
		const el = workspaceEl;
		const metrics = dragMetrics;
		if (!el || !metrics) return;
		const track = Math.max(0, metrics.available * ratio);
		if (metrics.vertical) {
			el.style.gridTemplateRows = `minmax(0, ${track}px) var(--split-gap) minmax(0, 1fr)`;
		} else {
			el.style.gridTemplateColumns = `minmax(0, ${track}px) var(--split-gap) minmax(0, 1fr)`;
		}
	}

	function startSplitDrag(event: PointerEvent): void {
		if (resizing) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		const metrics = splitMetrics();
		if (!metrics) return;
		event.preventDefault();
		const handle = event.currentTarget as HTMLElement;
		handle.setPointerCapture(event.pointerId);
		splitHandleEl = handle;
		dragPointerId = event.pointerId;
		dragMetrics = metrics;
		liveSplit = split;
		lastPointerX = event.clientX;
		lastPointerY = event.clientY;
		resizing = true;
		setLiveSplit(splitRatioFromPoint(lastPointerX, lastPointerY, metrics));
	}

	function moveSplitDrag(event: PointerEvent): void {
		if (!resizing || event.pointerId !== dragPointerId || !dragMetrics) return;
		event.preventDefault();
		lastPointerX = event.clientX;
		lastPointerY = event.clientY;
		const next = splitRatioFromPoint(lastPointerX, lastPointerY, dragMetrics);
		if (Math.abs(next - liveSplit) < 0.0001) return;
		setLiveSplit(next);
	}

	function finishSplitDrag(point?: { x: number; y: number }): void {
		if (!resizing) return;
		if (point) {
			lastPointerX = point.x;
			lastPointerY = point.y;
		}
		if (dragMetrics) {
			liveSplit = splitRatioFromPoint(lastPointerX, lastPointerY, dragMetrics);
		}
		const finalSplit = liveSplit;
		const handle = splitHandleEl;
		const pointerId = dragPointerId;
		resizing = false;
		dragPointerId = null;
		dragMetrics = null;
		splitHandleEl = null;
		split = finalSplit;
		persistSplit();
		if (workspaceEl) {
			workspaceEl.style.setProperty('--split', String(finalSplit));
			workspaceEl.style.removeProperty('grid-template-columns');
			workspaceEl.style.removeProperty('grid-template-rows');
		}
		// The pane takes the committed size; BoardCanvas refits once on release.
		if (handle && pointerId !== null && handle.hasPointerCapture(pointerId)) {
			try {
				handle.releasePointerCapture(pointerId);
			} catch {
				// The browser may have released it already.
			}
		}
	}

	/** A release outside the captured gutter still ends the drag. */
	function handleWindowPointerUp(event: PointerEvent): void {
		if (!resizing || (dragPointerId !== null && event.pointerId !== dragPointerId)) return;
		finishSplitDrag({ x: event.clientX, y: event.clientY });
	}

	function endSplitDrag(event: PointerEvent): void {
		if (!resizing || (dragPointerId !== null && event.pointerId !== dragPointerId)) return;
		finishSplitDrag({ x: event.clientX, y: event.clientY });
	}

	function cancelSplitDrag(): void {
		finishSplitDrag();
	}

	function persistSplit(): void {
		try {
			localStorage.setItem(SPLIT_KEY, split.toFixed(4));
		} catch {
			// A blocked storage API should not block resizing.
		}
	}

	function handleSplitKeydown(event: KeyboardEvent): void {
		const metrics = splitMetrics();
		if (!metrics) return;
		const step = event.shiftKey ? 0.08 : 0.02;
		let next = split;
		if (
			(!metrics.vertical && event.key === 'ArrowLeft') ||
			(metrics.vertical && event.key === 'ArrowUp')
		) {
			next -= step;
		} else if (
			(!metrics.vertical && event.key === 'ArrowRight') ||
			(metrics.vertical && event.key === 'ArrowDown')
		) {
			next += step;
		} else if (event.key === 'Home') {
			next = 0.25;
		} else if (event.key === 'End') {
			next = 0.75;
		} else {
			return;
		}
		event.preventDefault();
		split = clampRatio(next, metrics);
		persistSplit();
	}

	function resetSplit(): void {
		split = clampRatio(DEFAULT_SPLIT);
		persistSplit();
	}

	onMount(() => {
		const el = workspaceEl;
		if (!el || typeof ResizeObserver === 'undefined') return;
		split = clampRatio(split);
		const observer = new ResizeObserver(() => {
			if (resizing) return;
			const next = clampRatio(split);
			if (Math.abs(next - split) > 0.001) split = next;
		});
		observer.observe(el);
		return () => observer.disconnect();
	});

	function cancelBoardWarmup(): void {
		if (warmupHandle === null) return;
		if (warmupIsIdle && typeof window.cancelIdleCallback === 'function') {
			window.cancelIdleCallback(warmupHandle);
		} else {
			window.clearTimeout(warmupHandle);
		}
		warmupHandle = null;
		warmupIsIdle = false;
	}

	/**
	 * Prefetching saves a click's worth of latency but should not run on a
	 * metered or very slow connection, where it is just background cost.
	 */
	function shouldPrefetchBoard(): boolean {
		const connection = (
			navigator as Navigator & {
				connection?: { saveData?: boolean; effectiveType?: string };
			}
		).connection;
		if (connection?.saveData) return false;
		return connection?.effectiveType !== 'slow-2g' && connection?.effectiveType !== '2g';
	}

	function scheduleBoardWarmup(login: string): void {
		const key = `${login}|${owner}/${repo}`;
		if (warmupFor === key) return;
		warmupFor = key;
		const run = (): void => {
			warmupHandle = null;
			warmupIsIdle = false;
			if (!alive || layout !== 'graph' || session.user?.login !== login) return;
			// Only warm repositories where this browser has already opened a
			// board; first-time graph visitors should not pay for a full board
			// they may never look at.
			if (!readProjectSelection(owner, repo)) return;
			void ensureProjects(true);
		};
		// Give the graph's own first requests a head start, then warm in idle
		// time. `warmupHandle` covers both the delay and the idle callback.
		warmupIsIdle = false;
		warmupHandle = window.setTimeout(() => {
			warmupHandle = null;
			if (typeof window.requestIdleCallback === 'function') {
				warmupIsIdle = true;
				warmupHandle = window.requestIdleCallback(run, { timeout: 1500 });
			} else {
				run();
			}
		}, 300);
	}

	/** Warm a tab on hover/focus so clicking it is a cache hit, not a fetch. */
	async function prefetchProjectView(viewNumber: number): Promise<void> {
		const board = projectBoard;
		if (!board || board.activeView.number === viewNumber) return;
		const target = board.views.find((entry) => entry.number === viewNumber);
		if (!target) return;
		await loadProjectItems(board.id, owner, repo, target);
	}

	$effect(() => {
		const login = session.user?.login ?? null;
		if (layout !== 'split' || !login || !boardAccess) return;
		untrack(() => void ensureProjects());
	});

	// While the graph is alone, quietly prepare the project board. Opening the
	// split then paints from cache instead of starting with three round trips.
	$effect(() => {
		const login = session.user?.login ?? null;
		if (layout !== 'graph' || !login || !boardAccess || !shouldPrefetchBoard()) return;
		untrack(() => scheduleBoardWarmup(login));
	});

	$effect(() => {
		const targetScope = scope;
		void load(targetScope);
	});

	function boardErrorMessage(err: unknown, fallback: string): string {
		return err instanceof GithubError ? err.message : fallback;
	}

	function updateUrlState(): void {
		if (!alive) return;
		const params = new SvelteURLSearchParams(currentUrl.search);
		params.delete('auth');
		params.delete('reason');
		params.set('scope', scope);
		if (layout === 'split') {
			params.set('view', 'split');
			if (projects.length > 0) {
				const project = projects.find((entry) => entry.id === selectedProjectId);
				if (project) params.set('project', String(project.number));
				else params.delete('project');
			}
			if (projectViewNumber !== null && projectViewNumber > 0) {
				params.set('pview', String(projectViewNumber));
			} else {
				params.delete('pview');
			}
		} else {
			params.delete('view');
			params.delete('project');
			params.delete('pview');
		}
		const search = params.toString();
		const next = `${currentUrl.pathname}${search ? `?${search}` : ''}`;
		const current = `${currentUrl.pathname}${currentUrl.search}`;
		// The URL is built from the route's own pathname, so it is already base-aware.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		if (next !== current) void goto(next, { state: page.state, shallow: true, replace: true });
	}

	function changeLayout(next: WorkspaceLayout): void {
		if (next === layout) return;
		layout = next;
		updateUrlState();
		if (next === 'graph') return;
		void tick().then(() => (split = clampRatio(split)));
		// If the graph-view warm-up is already fetching the board, let it land
		// instead of starting a duplicate request.
		if (selectedProjectId && projectBoard?.id !== selectedProjectId && loadingBoardKey === null) {
			void loadSelectedProject(selectedProjectId, false);
		}
	}

	async function ensureProjects(prefetch = false, force = false): Promise<void> {
		const login = session.user?.login ?? null;
		if (!login) return;
		if (projectsLoading && projectsFor === login && !force) return;
		if (projectsFor === login && !force) {
			// Warm-up already resolved the listing; make sure a board request is
			// running when the user explicitly opens the board view.
			if (!prefetch && !projectBoard && selectedProjectId && loadingBoardKey === null) {
				void loadSelectedProject(selectedProjectId, false, projectViewNumber);
			}
			return;
		}
		projectsFor = login;
		const id = ++projectsRequestId;
		projectsLoading = true;
		if (!prefetch) boardError = null;
		boardProgress = prefetch ? 'Preparing the project board…' : 'Loading GitHub projects…';
		try {
			const listing = await loadRepoProjects(owner, repo, { refresh: force && !prefetch });
			if (!alive || id !== projectsRequestId || session.user?.login !== login) return;
			projects = listing.projects;
			repositoryId = listing.repositoryId;
			pendingRequestedProject = null;
			if (listing.projects.length === 0) {
				selectedProjectId = '';
				projectBoard = null;
				return;
			}
			const requested =
				pendingRequestedProject !== null
					? listing.projects.find((project) => project.number === pendingRequestedProject)
					: undefined;
			const stored = readProjectSelection(owner, repo);
			const preferred =
				requested?.id ??
				(selectedProjectId && listing.projects.some((project) => project.id === selectedProjectId)
					? selectedProjectId
					: undefined) ??
				stored?.projectId;
			const nextProject =
				listing.projects.find((project) => project.id === preferred)?.id ?? listing.projects[0].id;
			if (nextProject !== selectedProjectId) {
				selectedProjectId = nextProject;
				projectViewNumber =
					pendingRequestedView ?? (stored?.projectId === nextProject ? stored.viewNumber : null);
			} else if (pendingRequestedView !== null) {
				projectViewNumber = pendingRequestedView;
			}
			pendingRequestedView = null;
			// Resolve project and view together; the project-change effect would
			// otherwise start before the URL's view number is applied.
			void loadSelectedProject(nextProject, false, projectViewNumber, prefetch);
		} catch (err) {
			if (!alive || id !== projectsRequestId) return;
			projectsFor = null;
			if (prefetch) {
				// A failed warm-up must not put an error card over the graph. If
				// the user has already opened the split, retry visibly.
				if (layout === 'split') void ensureProjects();
				return;
			}
			boardError = boardErrorMessage(err, 'Could not load the repository projects.');
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
		} finally {
			if (id === projectsRequestId) projectsLoading = false;
		}
	}

	/**
	 * A local move/edit wins over a load that started before it. Cancelling the
	 * in-flight request keeps an old network snapshot from repainting the board
	 * over the user's change; the tab selection falls back to what is on screen.
	 */
	function cancelBoardLoad(): void {
		if (loadingBoardKey === null) return;
		boardRequestId += 1;
		loadingBoardKey = null;
		boardLoading = false;
		boardRevalidating = false;
		boardRefreshing = false;
		if (projectBoard) {
			projectViewNumber =
				projectBoard.activeView.number > 0 ? projectBoard.activeView.number : null;
		}
	}

	function applyProjectBoard(board: ProjectBoard): void {
		projectBoard = {
			...board,
			views: orderProjectViews(board.views, readProjectViewOrder(board.id))
		};
		projectViewNumber = board.activeView.number > 0 ? board.activeView.number : null;
		writeProjectSelection(owner, repo, {
			projectId: board.id,
			viewNumber: projectViewNumber
		});
		syncDrawerIssueFromBoard();
		updateUrlState();
	}

	async function loadSelectedProject(
		projectId: string,
		refresh: boolean,
		viewNumber: number | null = projectViewNumber,
		prefetch = false
	): Promise<void> {
		const targetKey = `${projectId}:${viewNumber ?? 'auto'}`;
		if (!refresh && loadingBoardKey === targetKey) return;
		const ticket = ++boardRequestId;
		loadingBoardKey = targetKey;
		const showingSavedCopy = projectBoard?.id === projectId;
		boardLoading = !showingSavedCopy;
		boardRefreshing = refresh;
		boardRevalidating = false;
		if (!prefetch || layout === 'split') boardError = null;
		boardProgress = refresh ? 'Refreshing project view…' : 'Loading project view…';
		try {
			const board = await loadProjectBoard(projectId, owner, repo, {
				viewNumber,
				refresh,
				progress: (message) => {
					if (ticket === boardRequestId) boardProgress = message;
				},
				onCached: (cached) => {
					if (ticket !== boardRequestId || projectId !== selectedProjectId || !alive) return;
					applyProjectBoard(cached);
					boardLoading = false;
					boardRevalidating = true;
				}
			});
			if (ticket !== boardRequestId || projectId !== selectedProjectId || !alive) return;
			applyProjectBoard(board);
			boardRevalidating = false;
		} catch (err) {
			if (ticket !== boardRequestId || !alive) return;
			const hasCached = projectBoard?.id === projectId;
			const targetViewNumber = viewNumber ?? projectViewNumber;
			// Background work never takes over the screen: a saved board (or the
			// graph during warm-up) is better than an error card. A view switch
			// that had nothing saved is different: keep the old tab selected and
			// say why, instead of leaving the new tab under a permanent sweep.
			if (!refresh && hasCached) {
				if (
					projectBoard &&
					targetViewNumber !== null &&
					targetViewNumber !== projectBoard.activeView.number
				) {
					projectViewNumber =
						projectBoard.activeView.number > 0 ? projectBoard.activeView.number : null;
					boardError = boardErrorMessage(err, 'Could not load the project view.');
				} else {
					console.warn('Could not refresh the project view; keeping the saved copy.', err);
				}
				boardRevalidating = false;
				return;
			}
			if (prefetch && layout !== 'split') {
				console.warn('Could not prepare the project board.', err);
				return;
			}
			boardRevalidating = false;
			boardError = boardErrorMessage(err, 'Could not load the project view.');
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
		} finally {
			if (ticket === boardRequestId) {
				boardLoading = false;
				boardRefreshing = false;
				boardRevalidating = false;
				loadingBoardKey = null;
			}
		}
	}

	function syncDrawerIssueFromBoard(): void {
		if (!drawerIssue || !projectBoard) return;
		const item = projectBoard.items.find((entry) => entry.issue?.number === drawerIssue?.number);
		if (!item?.issue) return;
		const base = data ? findIssueIn(data, drawerIssue.number) : null;
		drawerIssue = base ? mergeBoardIssue(base, item.issue) : item.issue;
	}

	function changeProject(projectId: string): void {
		if (!projectId || projectId === selectedProjectId) return;
		selectedProjectId = projectId;
		projectViewNumber = null;
		projectBoard = null;
		boardError = null;
		writeProjectSelection(owner, repo, { projectId, viewNumber: null });
		updateUrlState();
		void loadSelectedProject(projectId, false, null);
	}

	function changeProjectView(viewNumber: number): void {
		if (!selectedProjectId || !projectBoard || viewNumber === projectViewNumber) return;
		if (!projectBoard.views.some((view) => view.number === viewNumber)) return;
		projectViewNumber = viewNumber;
		writeProjectSelection(owner, repo, {
			projectId: selectedProjectId,
			viewNumber
		});
		updateUrlState();
		void loadSelectedProject(selectedProjectId, false, viewNumber);
	}

	function reorderProjectViews(order: number[]): void {
		if (!projectBoard) return;
		const views = orderProjectViews(projectBoard.views, order);
		projectBoard = { ...projectBoard, views };
		writeProjectViewOrder(
			projectBoard.id,
			views.map((view) => view.number)
		);
	}

	function refreshBoard(): void {
		if (!selectedProjectId || boardLoading) return;
		void loadSelectedProject(selectedProjectId, true, projectViewNumber);
	}

	function retryBoard(): void {
		boardError = null;
		projectsFor = null;
		projectsRequestId += 1;
		boardRequestId += 1;
		loadingBoardKey = null;
		projectsLoading = false;
		boardLoading = false;
		boardRevalidating = false;
		// A retry is a full recovery: refresh the project listing too, so a
		// deleted/relinked project or a newly added one is picked up.
		void ensureProjects(false, true);
	}

	async function moveBoardItem(
		item: ProjectItemRecord,
		field: ProjectField,
		option: ProjectFieldOption | null
	): Promise<void> {
		const board = projectBoard;
		if (!board) return;
		cancelBoardLoad();
		const next = withItemOption(board, item.id, field, option);
		projectBoard = next;
		writeProjectBoardCache(next);
		try {
			if (option) {
				await setProjectItemOption(board.id, item.id, field.id, option.id);
			} else {
				await clearProjectItemOption(board.id, item.id, field.id);
			}
		} catch (err) {
			if (projectBoard === next) {
				projectBoard = board;
				writeProjectBoardCache(board);
			}
			throw err;
		}
	}

	async function changeDrawerProjectField(fieldId: string, optionId: string | null): Promise<void> {
		const board = projectBoard;
		const context = drawerProject;
		if (!board || !context) return;
		const field = projectFieldById(board.fields, fieldId);
		if (!field) return;
		const option = optionId ? (field.options.find((entry) => entry.id === optionId) ?? null) : null;
		const item = board.items.find((entry) => entry.id === context.itemId);
		if (!item) return;
		await moveBoardItem(item, field, option);
	}

	async function removeDrawerFromProject(): Promise<void> {
		const board = projectBoard;
		const context = drawerProject;
		if (!board || !context) return;
		cancelBoardLoad();
		await removeProjectItem(board.id, context.itemId);
		if (projectBoard !== board) return;
		const next = withoutProjectItem(board, context.itemId);
		projectBoard = next;
		writeProjectBoardCache(next);
	}

	function resolveBoardColumn(optionId: string | null): {
		field: ProjectField | null;
		option: ProjectFieldOption | null;
	} {
		const board = projectBoard;
		if (!board) throw new Error('Open a project board first.');
		const field = groupFieldForView(board.fields, board.activeView);
		if (optionId === null) return { field, option: null };
		if (!field) throw new Error('This project has no single-select field to place the issue in.');
		const option = field.options.find((entry) => entry.id === optionId);
		if (!option) throw new Error('That column is no longer on the board. Refresh and try again.');
		return { field, option };
	}

	function projectItemFor(
		issue: IssueRecord,
		itemId: string,
		field: ProjectField | null,
		option: ProjectFieldOption | null
	): ProjectItemRecord {
		const fields =
			option && field
				? {
						[field.id]: {
							fieldId: field.id,
							fieldName: field.name,
							optionId: option.id,
							optionName: option.name,
							optionColor: option.color
						}
					}
				: {};
		const displayValues =
			option && field
				? {
						[field.id]: {
							fieldId: field.id,
							fieldName: field.name,
							kind: 'singleSelect' as const,
							option
						}
					}
				: {};
		return {
			id: itemId,
			kind: 'issue',
			issue,
			draftTitle: null,
			draftBody: null,
			fields,
			displayValues
		};
	}

	function addCreatedIssue(issue: IssueRecord): void {
		if (!data) return;
		if (data.scope === 'open' && issue.state === 'closed') return;
		const exists = data.issues.some((entry) => entry.number === issue.number);
		const issues = exists
			? data.issues.map((entry) => (entry.number === issue.number ? issue : entry))
			: [...data.issues, issue];
		const next: RepoData = {
			...data,
			issues,
			referencedIssues: data.referencedIssues.filter((entry) => entry.number !== issue.number)
		};
		data = next;
		const auth = currentAuth();
		const key = cacheKeyFor(next, auth);
		writeSnapshot(key, buildSnapshot(next));
		void writeRepoCache(key, next);
		void clearOtherRepoEntries(owner, repo, auth, key);
	}

	async function createOnBoard(input: {
		title: string;
		body: string;
		optionId: string | null;
	}): Promise<void> {
		const board = projectBoard;
		if (!board || !repositoryId) throw new Error('Open a project board first.');
		cancelBoardLoad();
		const { field, option } = resolveBoardColumn(input.optionId);
		const created = await createIssueInProject({
			repositoryId,
			projectId: board.id,
			owner,
			repo,
			title: input.title,
			body: input.body,
			fieldId: field?.id ?? null,
			optionId: option?.id ?? null
		});
		const item = projectItemFor(created.issue, created.itemId, field, option);
		const current = projectBoard;
		if (current && current.id === board.id) {
			projectBoard = withProjectItem(current, item);
			writeProjectBoardCache(projectBoard);
		}
		addCreatedIssue(created.issue);
		focusIssueEverywhere(created.issue.number);
	}

	async function addExistingToBoard(issueNumber: number, optionId: string | null): Promise<void> {
		const board = projectBoard;
		if (!board) throw new Error('Open a project board first.');
		cancelBoardLoad();
		const issue = boardDialogIssues.find((entry) => entry.number === issueNumber);
		if (!issue) throw new Error('That issue is not available in this view.');
		const { field, option } = resolveBoardColumn(optionId);
		const existing = board.items.find((entry) => entry.issue?.number === issueNumber);
		if (existing) {
			// In table/roadmap views there is no column target, so selecting an
			// existing item must not clear its grouping value.
			if (board.activeView.layout === 'BOARD_LAYOUT' && field) {
				await moveBoardItem(existing, field, option);
			}
			return;
		}
		if (!issue.id) {
			throw new Error('This issue has no GitHub node ID. Refresh the board and try again.');
		}
		const itemId = await addIssueToProject(board.id, issue.id);
		if (option && field) {
			try {
				await setProjectItemOption(board.id, itemId, field.id, option.id);
			} catch (err) {
				throw new Error(
					`Issue #${issueNumber} was added to the project, but its column could not be set. ${boardErrorMessage(err, '')}`,
					{ cause: err }
				);
			}
		}
		const item = projectItemFor(issue, itemId, field, option);
		const current = projectBoard;
		if (current && current.id === board.id) {
			projectBoard = withProjectItem(current, item);
			writeProjectBoardCache(projectBoard);
		}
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
			if (!diff || diff.hasChanges) await rebuild();
			if (layout === 'split' && selectedProjectId) {
				void loadSelectedProject(selectedProjectId, true);
			}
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
		return drawerData ? findIssueIn(drawerData, issueNumber) : null;
	}

	/** Keep an open drawer on the fresh record, or close it if the issue vanished. */
	function syncDrawerIssue(source: RepoData): void {
		if (selectedNumber === null) return;
		const base = findIssueIn(source, selectedNumber);
		const projectItem = projectBoard?.items.find((entry) => entry.issue?.number === selectedNumber);
		if (!base && !projectItem?.issue) {
			clearFocus();
			return;
		}
		drawerIssue =
			base && projectItem?.issue
				? mergeBoardIssue(base, projectItem.issue)
				: (base ?? projectItem?.issue ?? null);
	}

	function handleIssueClick(issueNumber: number): void {
		const issue = findIssue(issueNumber);
		if (!issue) return;
		selectedNumber = issueNumber;
		drawerIssue = issue;
		drawerOpen = true;
	}

	/** Open an issue and put the same card in focus on both panes. */
	function focusIssueEverywhere(issueNumber: number): void {
		handleIssueClick(issueNumber);
		canvas?.focusIssue(issueNumber);
	}

	function closeDrawer(): void {
		drawerOpen = false;
	}

	/**
	 * Closing details is not the same as losing the place. The issue stays in
	 * focus on both panes until another issue is chosen or the canvas is cleared.
	 */
	function clearFocus(): void {
		closeDrawer();
		selectedNumber = null;
		drawerIssue = null;
	}

	/**
	 * Fold a successful edit into the board without refetching. The mutated
	 * fields come back from GitHub; dependency data is unaffected. Board-only
	 * issues (for example a closed item while the board is in open scope) are
	 * updated in the project cache instead of the repository cache.
	 */
	function applyIssueUpdate(update: IssueUpdate): void {
		cancelBoardLoad();
		const dataIssue = data ? findIssueIn(data, update.number) : null;
		const boardItem =
			projectBoard?.items.find((item) => item.issue?.number === update.number) ?? null;
		if (!dataIssue && !boardItem?.issue) return;

		let updatedIssue: IssueRecord | null = null;

		if (data && dataIssue) {
			const merged: IssueRecord = { ...dataIssue, ...update };
			const belongsInScope = data.scope === 'all' || merged.state === 'open';
			merged.inScope = belongsInScope;

			// Editing a field the current view filters on can move the issue on
			// or off the board. State edits also change other cards' blocker counts.
			const filters = { milestones, assignees, iterations, hasOpenPR };
			const wasVisible =
				data.issues.some((issue) => issue.number === merged.number) &&
				passesFilters(dataIssue, filters);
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
			updatedIssue = merged;
			const auth = currentAuth();
			const key = cacheKeyFor(next, auth);
			writeSnapshot(key, buildSnapshot(next));
			void writeRepoCache(key, next);
			void clearOtherRepoEntries(owner, repo, auth, key);
			// A title/state/assignee edit can appear on any project board the issue
			// belongs to; cached boards are cheap to refetch, stale cards are not.
			clearProjectBoardCache();

			if (needsLayout) void rebuild();
			else refreshIssueNode(merged);
		} else if (boardItem?.issue) {
			updatedIssue = { ...boardItem.issue, ...update };
		}

		if (boardItem && updatedIssue && projectBoard) {
			const nextBoard: ProjectBoard = {
				...projectBoard,
				items: projectBoard.items.map((item) =>
					item.id === boardItem.id ? { ...item, issue: updatedIssue } : item
				)
			};
			projectBoard = nextBoard;
			writeProjectBoardCache(nextBoard);
		}

		// A slow save for the issue that was open a moment ago must not pull the
		// drawer back after the user has selected another card.
		if (updatedIssue && drawerIssue?.number === updatedIssue.number) {
			drawerIssue = updatedIssue;
		}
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
		projectsRequestId += 1;
		boardRequestId += 1;
		loadingBoardKey = null;
		projects = [];
		projectBoard = null;
		selectedProjectId = '';
		projectViewNumber = null;
		pendingRequestedView = null;
		projectsFor = null;
		projectsLoading = false;
		boardLoading = false;
		boardRefreshing = false;
		boardRevalidating = false;
		boardError = null;
		clearProjectBoardCache();
		clearProjectListingCache();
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
		content={`Issue dependency graph and GitHub project board for ${owner}/${repo}.`}
	/>
</svelte:head>

<svelte:window onpointerup={handleWindowPointerUp} onpointercancel={handleWindowPointerUp} />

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

<div class="board-shell" class:is-split={layout === 'split'} class:is-resizing={resizing}>
	<h1 class="sr-only">{owner}/{repo} issue and project board</h1>

	<BoardNav
		{owner}
		{repo}
		{layout}
		onlayoutchange={changeLayout}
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
		boardCounts={layout === 'split' ? boardCounts : null}
		{issueIndex}
		onissueselect={focusIssueEverywhere}
		warnings={data?.meta.warnings ?? []}
		loading={navLoading}
		refreshing={navRefreshing}
		progress={navProgress}
		updatedAt={navUpdatedAt}
		{authNext}
		onrefresh={() => void refresh()}
		onsignout={handleSignOut}
	/>

	<main
		id="board-canvas"
		bind:this={workspaceEl}
		class="workspace"
		class:is-split={layout === 'split'}
		class:is-resizing={resizing}
		tabindex="-1"
		aria-label="Issue workspace"
	>
		<section class="pane graph-pane" aria-label="Dependency graph">
			{#key layoutRevision}
				<SvelteFlowProvider>
					<BoardCanvas
						bind:this={canvas}
						bind:nodes
						bind:edges
						highlightNodeId={selectedNumber}
						focusInsetRight={graphFocusInsetRight}
						isResizing={resizing}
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

		{#if layout === 'split'}
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
			<div
				class="split-handle"
				role="separator"
				aria-label="Resize graph and board panels"
				aria-orientation={stackedSplit.current ? 'horizontal' : 'vertical'}
				aria-valuemin={30}
				aria-valuemax={70}
				aria-valuenow={Math.round(split * 100)}
				aria-valuetext={`${Math.round(split * 100)}% graph, ${Math.round((1 - split) * 100)}% board`}
				tabindex="0"
				title="Drag to resize · double-click to reset"
				onpointerdown={startSplitDrag}
				onpointermove={moveSplitDrag}
				onpointerup={endSplitDrag}
				onpointercancel={cancelSplitDrag}
				onlostpointercapture={cancelSplitDrag}
				onkeydown={handleSplitKeydown}
				ondblclick={resetSplit}
			>
				<span class="split-grip" aria-hidden="true"></span>
			</div>

			<aside
				class="pane board-pane"
				aria-label="Project board"
				in:fly={{
					x: stackedSplit.current ? 0 : 22,
					y: stackedSplit.current ? 14 : 0,
					duration: viewMotion.current ? 0 : 220,
					easing: cubicOut
				}}
				out:fade={{ duration: viewMotion.current ? 0 : 110, easing: cubicOut }}
			>
				<ProjectBoardView
					{owner}
					{repo}
					{projects}
					board={projectBoard}
					{selectedProjectId}
					activeViewNumber={projectViewNumber}
					loading={projectsLoading || boardLoading}
					refreshing={boardRefreshing}
					revalidating={boardRevalidating}
					progress={boardProgress}
					error={boardError}
					configured={session.configured}
					signedIn={session.user !== null}
					sessionLoading={session.loading}
					canReadProjects={boardAccess}
					canWriteProjects={canWriteBoard}
					{canCreateIssues}
					{authNext}
					issues={boardCardIssues}
					allIssues={boardDialogIssues}
					focusedIssueNumber={selectedNumber}
					onprojectchange={changeProject}
					onviewchange={changeProjectView}
					onprefetchview={prefetchProjectView}
					onreorderviews={reorderProjectViews}
					onretry={retryBoard}
					onrefresh={refreshBoard}
					onissueselect={focusIssueEverywhere}
					onmove={moveBoardItem}
					oncreate={createOnBoard}
					onadd={addExistingToBoard}
				/>
			</aside>
		{/if}
	</main>

	<IssueDrawer
		issue={drawerIssue}
		data={drawerData}
		open={drawerOpen}
		{owner}
		{repo}
		{authNext}
		project={drawerProject}
		canManageProject={canWriteBoard}
		onclose={closeDrawer}
		onupdated={applyIssueUpdate}
		onprojectfieldchange={changeDrawerProjectField}
		onremovefromproject={removeDrawerFromProject}
	/>
</div>

<style>
	.board-shell {
		--frame-pad: clamp(10px, 1.2vw, 18px);
		--split-gap: clamp(8px, 1vw, 15px);
		height: 100dvh;
		overflow: hidden;
		background: var(--color-canvas);
		transition: padding-left 280ms cubic-bezier(0.32, 0.72, 0, 1);
	}

	/* The graph is the workspace. The board is a companion pane, so switching
	   layouts resizes this surface instead of swapping documents. */
	.workspace {
		--split: 0.54;
		position: relative;
		display: grid;
		box-sizing: border-box;
		height: 100%;
		min-height: 0;
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr);
	}

	.workspace.is-split {
		grid-template-columns:
			minmax(0, calc((100% - var(--split-gap)) * var(--split)))
			var(--split-gap)
			minmax(0, 1fr);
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

	.board-pane {
		background: color-mix(in oklab, var(--color-paper) 52%, var(--color-canvas));
		/* Keep the pane's size independent of the board contents without
		   re-enabling container queries (which WebKit recalculates per frame). */
		contain: inline-size;
	}

	/* The gutter is the control. Its grip is invisible at rest and appears on
	   hover/focus/drag, like a quiet seam between two sheets. */
	.split-handle {
		position: relative;
		z-index: 1;
		display: grid;
		place-items: center;
		user-select: none;
		outline: none;
		cursor: col-resize;
		touch-action: none;
	}

	/* The gap is visually tight; the grab target is wider than it looks. */
	.split-handle::before {
		content: '';
		position: absolute;
		inset: 0 -6px;
	}

	.split-grip {
		width: 2px;
		height: 42px;
		border-radius: 999px;
		background: rgb(255 253 250 / 0.18);
		opacity: 0.7;
		transition: opacity 160ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.split-handle:hover .split-grip,
	.split-handle:focus-visible .split-grip,
	.workspace.is-resizing .split-grip {
		opacity: 1;
	}

	.split-handle:focus-visible {
		border-radius: 8px;
		outline: 2px solid #aab5ff;
		outline-offset: -6px;
	}

	.workspace.is-resizing {
		user-select: none;
		cursor: col-resize;
	}

	.workspace.is-resizing .pane {
		pointer-events: none;
	}

	/* Below a comfortable two-pane width the split stacks: the graph stays on
	   top, the board keeps its full width underneath. */
	@media (max-width: 900px) {
		.workspace.is-split {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows:
				minmax(0, calc((100% - var(--split-gap)) * var(--split)))
				var(--split-gap)
				minmax(0, 1fr);
		}

		.split-handle {
			cursor: row-resize;
		}

		.split-handle::before {
			inset: -6px 0;
		}

		.split-grip {
			width: 42px;
			height: 2px;
		}

		.workspace.is-resizing {
			cursor: row-resize;
		}
	}

	/* Desktop: a black table with two warm sheets floating on it. Only the
	   split layout gets the frame; graph-only keeps the canvas edge to edge. */
	@media (min-width: 768px) and (min-height: 541px) {
		.board-shell {
			padding-left: var(--rail-width);
		}

		.board-shell.is-split {
			background: #0b0b0b;
		}

		.board-shell.is-split .workspace {
			padding: var(--frame-pad);
		}

		.board-shell.is-split .pane {
			border: 2px solid color-mix(in oklab, var(--color-warm) 40%, #6e6964);
			border-radius: 16px;
			box-shadow: 0 24px 54px -34px rgb(0 0 0 / 0.72);
			contain: layout;
		}

		/* Side by side, the rail is already the table's left edge: the graph
		   sheet sits flush against it with no second inset. Stacked keeps the
		   full frame because the rail is not beside it. */
		@media (min-width: 901px) {
			.board-shell.is-split .workspace {
				padding-left: 0;
			}
		}

		@media (prefers-reduced-motion: no-preference) {
			:global(html.rail-collapsed) .board-shell {
				transition-duration: 220ms;
			}
		}
	}

	/* Painting is the expensive part of a live resize on large boards, especially
	   in WebKit. Content containment keeps the board's contents on their own
	   layer so only the seam's edge is repainted. It is scoped to the drag
	   because a card cannot be dragged while the gutter owns the pointer; the
	   drag ghosts themselves are portalled to <body>. It sits after the
	   framed-pane rule so the drag wins over that block's layout containment. */
	.workspace.is-resizing .board-pane {
		contain: content;
	}

	@media (max-width: 767px), (max-height: 540px) {
		.board-shell {
			--split-gap: 10px;
		}

		.split-grip {
			background: color-mix(in oklab, var(--color-ink) 18%, transparent);
		}

		.split-handle:focus-visible {
			outline-color: var(--color-brand-strong);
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
