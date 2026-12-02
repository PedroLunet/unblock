<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { cubicOut, linear } from 'svelte/easing';
	import { MediaQuery } from 'svelte/reactivity';
	import { fade } from 'svelte/transition';
	import type { TransitionConfig } from 'svelte/transition';
	import { Issue, Ring } from 'loadsv';
	import { resolve } from '$app/paths';
	import AuthControls from '#lib/auth/AuthControls.svelte';
	import { session } from '#lib/auth/session.svelte.ts';
	import mark from '#lib/assets/unblock-mark.svg';
	import { NO_ITERATION } from '#lib/board/graph.ts';
	import type { BoardCounts, FilterOptions } from '#lib/board/graph.ts';
	import type { FetchScope, ProjectIterations } from '#lib/github';
	import Drawer from '#lib/ui/Drawer.svelte';
	import Icon from '#lib/ui/Icon.svelte';

	type MenuId =
		'search' | 'layout' | 'scope' | 'milestone' | 'iteration' | 'assignee' | 'stats' | 'account';

	interface BoardViewCounts {
		items: number;
		views: number;
	}

	interface Props {
		owner: string;
		repo: string;
		layout: 'graph' | 'split';
		scope: FetchScope;
		milestones: string[];
		iterations: string[];
		assignees: string[];
		hasOpenPR: boolean;
		options: FilterOptions;
		projectIterations: ProjectIterations;
		counts: BoardCounts | null;
		boardCounts?: BoardViewCounts | null;
		warnings: string[];
		loading: boolean;
		refreshing: boolean;
		progress: string;
		updatedAt: string | null;
		authNext: string;
		onscopechange: (scope: FetchScope) => void;
		onlayoutchange: (layout: 'graph' | 'split') => void;
		onmilestoneschange: (value: string[]) => void;
		oniterationschange: (value: string[]) => void;
		onassigneeschange: (value: string[]) => void;
		onhasprchange: (value: boolean) => void;
		onrefresh: () => void;
		onsignout: () => void | Promise<void>;
		/** In-scope issues for quick search. */
		issueIndex?: { number: number; title: string; state: 'open' | 'closed' }[];
		onissueselect?: (issueNumber: number) => void;
	}

	let {
		owner,
		repo,
		layout,
		scope,
		milestones,
		iterations,
		assignees,
		hasOpenPR,
		options,
		projectIterations,
		counts,
		boardCounts = null,
		warnings,
		loading,
		refreshing,
		progress,
		updatedAt,
		authNext,
		onscopechange,
		onmilestoneschange,
		oniterationschange,
		onassigneeschange,
		onhasprchange,
		onrefresh,
		onsignout,
		issueIndex = [],
		onissueselect,
		onlayoutchange
	}: Props = $props();

	const MENU_GAP = 14;
	const VIEWPORT_PAD = 12;
	const RAIL_COLLAPSED_KEY = 'unblock:rail-collapsed';
	const motion = new MediaQuery('(prefers-reduced-motion: reduce)', false);
	const compact = new MediaQuery('(max-width: 767px), (max-height: 540px)', false);
	const updatedTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
	const updatedDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
	let isMobile = $derived(compact.current);

	/** The graph keeps the old collapsible rail. */
	function readCollapsed(): boolean {
		try {
			return (
				typeof localStorage !== 'undefined' && localStorage.getItem(RAIL_COLLAPSED_KEY) === '1'
			);
		} catch {
			return false;
		}
	}

	let collapsed = $state(readCollapsed());
	/**
	 * The split view owns its width budget and always uses the icon strip; the
	 * graph view keeps the user's expand/collapse choice.
	 */
	let railCollapsed = $derived(!isMobile && (layout === 'split' || collapsed));
	let panelOpen = $state(false);
	let menu = $state<MenuId | null>(null);
	let railHint = $derived(railCollapsed && menu === null);
	let shownMenu = $state<MenuId | null>(null);
	let menuTrigger = $state<HTMLElement | null>(null);
	let menuEl = $state<HTMLElement | null>(null);
	let menuStyle = $state('left:-9999px;top:-9999px;');
	let railEl = $state<HTMLElement | null>(null);
	let panelToggleEl = $state<HTMLButtonElement | null>(null);
	let searchInputEl = $state<HTMLInputElement | null>(null);
	let menuSearchInputEl = $state<HTMLInputElement | null>(null);

	// The shell and rail widths are CSS-driven by this class. Split forces it;
	// graph restores the stored preference after any layout switch.
	$effect(() => {
		const effective = !isMobile && (layout === 'split' || collapsed);
		document.documentElement.classList.toggle('rail-collapsed', effective);
		document.documentElement.dataset.workspaceLayout = layout === 'split' ? 'split' : 'graph';
	});

	onMount(() => {
		const sync = (event: StorageEvent) => {
			if (event.key !== null && event.key !== RAIL_COLLAPSED_KEY) return;
			collapsed = readCollapsed();
		};
		window.addEventListener('storage', sync);
		return () => window.removeEventListener('storage', sync);
	});

	let wasMobile = false;
	$effect(() => {
		if (isMobile && !wasMobile) panelOpen = false;
		wasMobile = isMobile;
	});

	function selectionSummary(
		values: string[],
		list: { value: string; label: string }[],
		allLabel: string,
		plural: string
	): string {
		if (values.length === 0) return allLabel;
		if (values.length === 1) {
			return list.find((option) => option.value === values[0])?.label ?? values[0];
		}
		return `${values.length} ${plural}`;
	}

	function formatUpdated(iso: string): string {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return '';
		const now = new Date();
		return date.toDateString() === now.toDateString()
			? updatedTime.format(date)
			: updatedDate.format(date);
	}

	let scopeValue = $derived(scope === 'open' ? 'Open issues' : 'All issues');
	let layoutValue = $derived(layout === 'split' ? 'Graph + board' : 'Graph');
	let overviewStats = $derived(
		layout === 'split'
			? [
					{ label: 'Issues', value: counts?.issues ?? '—' },
					{ label: 'Dependencies', value: counts?.edges ?? '—' },
					{ label: 'Board items', value: boardCounts?.items ?? '—' },
					{ label: 'Views', value: boardCounts?.views ?? '—' }
				]
			: [
					{ label: 'Issues', value: counts?.issues ?? '—' },
					{ label: 'Dependencies', value: counts?.edges ?? '—' },
					{ label: 'Chains', value: counts?.chains ?? '—' },
					{ label: 'Independent', value: counts?.independent ?? '—' }
				]
	);
	let milestoneValue = $derived(
		selectionSummary(milestones, options.milestones, 'All milestones', 'milestones')
	);
	let iterationValue = $derived(
		selectionSummary(iterations, options.iterations, 'All iterations', 'iterations')
	);
	let assigneeValue = $derived(
		selectionSummary(assignees, options.assignees, 'All assignees', 'assignees')
	);
	let hasIterationOptions = $derived(
		options.iterations.some((option) => option.value !== NO_ITERATION)
	);
	let accountValue = $derived(
		session.user
			? `@${session.user.login}`
			: session.loading
				? 'Checking session…'
				: session.configured
					? 'Sign in'
					: 'Sign-in unavailable'
	);
	let refreshValue = $derived.by(() => {
		if (loading) return 'Waiting';
		if (refreshing) return 'Checking…';
		if (updatedAt) return formatUpdated(updatedAt);
		return 'Fetch';
	});
	let refreshLabel = $derived.by(() => {
		if (loading) return 'Refresh will be available once the board has loaded';
		if (refreshing) return progress || 'Checking GitHub for updates…';
		return `Refresh data from GitHub${
			updatedAt ? ` · last fetched ${formatUpdated(updatedAt)}` : ''
		}`;
	});
	let filtersActive = $derived(
		scope !== 'open' ||
			milestones.length > 0 ||
			iterations.length > 0 ||
			assignees.length > 0 ||
			hasOpenPR
	);
	let notesValue = $derived(
		warnings.length > 0
			? `${warnings.length} data ${warnings.length === 1 ? 'note' : 'notes'}`
			: 'Data notes'
	);

	let searchQuery = $state('');
	let searchOpen = $state(false);
	let searchEl = $state<HTMLElement | null>(null);
	let searchMatches = $derived.by(() => {
		const query = searchQuery.trim().toLowerCase();
		if (!query) return [];
		const numeric = /^#?\d+$/.test(query) ? Number(query.replace(/^#/, '')) : null;
		const scored = issueIndex
			.map((issue) => {
				const title = issue.title.toLowerCase();
				let score = 99;
				if (numeric !== null && issue.number === numeric) score = 0;
				else if (numeric !== null && String(issue.number).startsWith(query.replace(/^#/, '')))
					score = 1;
				else if (title.startsWith(query)) score = 2;
				else if (title.includes(query)) score = 3;
				else if (numeric !== null && String(issue.number).includes(String(numeric))) score = 4;
				return { issue, score };
			})
			.filter((entry) => entry.score < 99)
			.sort((a, b) => a.score - b.score)
			.slice(0, 6);
		return scored.map((entry) => entry.issue);
	});

	function chooseSearchIssue(issue: { number: number; title: string }): void {
		searchQuery = '';
		searchOpen = false;
		closeMenu(false);
		if (isMobile) panelOpen = false;
		onissueselect?.(issue.number);
	}

	function handleSearchKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			searchQuery = '';
			searchOpen = false;
			return;
		}
		if (event.key === 'Enter' && searchMatches.length > 0) {
			event.preventDefault();
			chooseSearchIssue(searchMatches[0]);
		}
	}
	let menuTitle = $derived.by(() => {
		switch (shownMenu) {
			case 'search':
				return 'Search';
			case 'layout':
				return 'Layout';
			case 'scope':
				return 'Scope';
			case 'milestone':
				return 'Milestones';
			case 'iteration':
				return 'Iterations';
			case 'assignee':
				return 'Assignees';
			case 'stats':
				return 'Data notes';
			case 'account':
				return 'GitHub account';
			default:
				return 'Menu';
		}
	});
	let menuSelectionCount = $derived.by(() => {
		switch (shownMenu) {
			case 'milestone':
				return milestones.length;
			case 'iteration':
				return iterations.length;
			case 'assignee':
				return assignees.length;
			default:
				return 0;
		}
	});
	let isMultiFilterMenu = $derived(
		shownMenu === 'milestone' || shownMenu === 'iteration' || shownMenu === 'assignee'
	);

	// A damped spring, not a fixed bezier: the panel leaves the rail quickly,
	// then settles through a small overshoot. Normalised so the transition
	// lands exactly on scale 1 instead of snapping from a residual bounce.
	const SPRING_ENTER_MS = 300;
	const SPRING_DAMPING = 0.55;
	const SPRING_FREQUENCY = 8.5;

	function springOut(t: number): number {
		const damped = SPRING_FREQUENCY * Math.sqrt(1 - SPRING_DAMPING ** 2);
		const response = (time: number) =>
			1 -
			Math.exp(-SPRING_DAMPING * SPRING_FREQUENCY * time) *
				(Math.cos(damped * time) +
					((SPRING_DAMPING * SPRING_FREQUENCY) / damped) * Math.sin(damped * time));
		const residual = response(1) - 1;
		const settle = t * t * (3 - 2 * t);
		return response(t) - residual * settle;
	}

	// Svelte always passes the transitioning node; these are property-only.
	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	function popIn(node: Element): TransitionConfig {
		return {
			duration: motion.current ? 0 : SPRING_ENTER_MS,
			easing: linear,
			// `t` stays linear here so the geometry can spring while the surface
			// fades on its own ease. Coupling opacity to the spring would make it
			// flicker through the tiny undershoot at the end of the settle.
			css: (t) => {
				const spring = springOut(t);
				const fade = cubicOut(Math.min(1, t / 0.45));
				return `opacity:${fade};transform:translateX(${-10 * (1 - spring)}px) scale(${0.94 + 0.06 * spring})`;
			}
		};
	}

	// eslint-disable-next-line @typescript-eslint/no-unused-vars
	function popOut(node: Element): TransitionConfig {
		return {
			duration: motion.current ? 0 : 120,
			easing: cubicOut,
			css: (t) => `opacity:${t};transform:translateX(${-4 * (1 - t)}px) scale(${0.99 + 0.01 * t})`
		};
	}

	function togglePanel(): void {
		closeMenu(false);
		const next = !panelOpen;
		panelOpen = next;
		if (next) focusPanelStart();
	}

	function applyCollapsed(value: boolean, persist = true): void {
		collapsed = value;
		if (!persist) return;
		try {
			localStorage.setItem(RAIL_COLLAPSED_KEY, value ? '1' : '0');
		} catch {
			// A blocked storage API should not block collapsing the rail.
		}
	}

	function toggleCollapsed(): void {
		closeMenu(false);
		searchOpen = false;
		applyCollapsed(!collapsed);
	}

	/** Open the floating search menu from the split view's icon rail. */
	function openSearchMenu(trigger: HTMLElement): void {
		if (menu !== 'search') searchQuery = '';
		toggleMenu('search', trigger);
	}

	function expandForSearch(): void {
		if (isMobile || !collapsed) {
			searchInputEl?.focus({ preventScroll: true });
			return;
		}
		applyCollapsed(false, false);
		void tick().then(() => searchInputEl?.focus({ preventScroll: true }));
	}

	function handleMenuSearchKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' || searchMatches.length === 0) return;
		event.preventDefault();
		chooseSearchIssue(searchMatches[0]);
	}

	function focusPanelStart(): void {
		void tick().then(() => {
			if (!panelOpen || !isMobile) return;
			const first = railEl?.querySelector<HTMLElement>(
				'.rail-sections-inner .rail-group .rail-item:not([disabled])'
			);
			first?.focus({ preventScroll: true });
		});
	}

	function closePanel(restoreFocus = false): void {
		if (!panelOpen) return;
		panelOpen = false;
		closeMenu(false);
		if (restoreFocus) panelToggleEl?.focus({ preventScroll: true });
	}

	function toggleMenu(id: MenuId, trigger: HTMLElement): void {
		if (menu === id) {
			closeMenu();
			return;
		}

		searchOpen = false;
		if (menu === null) {
			menuEl = null;
			menuStyle = 'left:-9999px;top:-9999px;';
		}

		shownMenu = id;
		menuTrigger = trigger;
		menu = id;
	}

	function closeMenu(restoreFocus = true): void {
		const trigger = menuTrigger;
		if (shownMenu === 'search') searchQuery = '';
		menu = null;
		menuTrigger = null;
		if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
	}

	function chooseScope(value: FetchScope): void {
		onscopechange(value);
		closeMenu();
	}

	function chooseLayout(value: 'graph' | 'split'): void {
		onlayoutchange(value);
		closeMenu();
	}

	function toggleValue(values: string[], value: string): string[] {
		return values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value];
	}

	function toggleMilestone(value: string): void {
		onmilestoneschange(toggleValue(milestones, value));
	}

	function toggleIteration(value: string): void {
		oniterationschange(toggleValue(iterations, value));
	}

	function toggleAssignee(value: string): void {
		onassigneeschange(toggleValue(assignees, value));
	}

	function clearCurrentFilter(): void {
		switch (shownMenu) {
			case 'milestone':
				onmilestoneschange([]);
				break;
			case 'iteration':
				oniterationschange([]);
				break;
			case 'assignee':
				onassigneeschange([]);
				break;
		}
	}

	function handleSignedOut(): void {
		closeMenu(false);
		void onsignout();
	}

	function positionMenu(): void {
		if (isMobile) return;
		if (!menuTrigger || !menuEl) return;

		const triggerRect = menuTrigger.getBoundingClientRect();
		const railRect = railEl?.getBoundingClientRect();
		const width = menuEl.offsetWidth;
		const height = menuEl.offsetHeight;
		const viewportWidth = window.innerWidth;
		const viewportHeight = window.innerHeight;
		// The popover leaves the black column with a real gutter instead of
		// sitting flush against its edge, so the rail reads as the anchor.
		const anchorRight = railRect?.right ?? triggerRect.right;
		const left = Math.max(
			VIEWPORT_PAD,
			Math.min(anchorRight + MENU_GAP, viewportWidth - width - VIEWPORT_PAD)
		);
		const centeredTop = triggerRect.top + triggerRect.height / 2 - height / 2;
		const top = Math.max(
			VIEWPORT_PAD,
			Math.min(centeredTop, viewportHeight - height - VIEWPORT_PAD)
		);

		const originY = Math.max(
			8,
			Math.min(triggerRect.top + triggerRect.height / 2 - top, height - 8)
		);
		menuEl.style.setProperty('--menu-origin-y', `${Math.round(originY)}px`);

		menuStyle = `left:${Math.round(left)}px;top:${Math.round(top)}px;`;
	}

	function handlePointerDown(event: PointerEvent): void {
		const target = event.target;
		if (!(target instanceof Node)) return;
		if (menu === null) {
			if (searchOpen && searchEl && !searchEl.contains(target)) searchOpen = false;
			return;
		}
		// On compact screens the Drawer owns the scrim and outside dismissal.
		if (isMobile) return;
		if (railEl?.contains(target) || menuEl?.contains(target)) return;
		closeMenu(false);
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (menu !== null) {
			// Mobile focus trapping and Escape belong to the Drawer shell.
			if (!isMobile && event.key === 'Escape') {
				event.preventDefault();
				closeMenu();
			}
			return;
		}

		if (event.key === 'Escape' && searchOpen) {
			event.preventDefault();
			searchQuery = '';
			searchOpen = false;
			return;
		}
		if (isMobile && panelOpen && event.key === 'Escape') {
			event.preventDefault();
			closePanel(true);
		}
	}

	function handleFocusIn(event: FocusEvent): void {
		if (menu === null || isMobile) return;
		const target = event.target;
		if (!(target instanceof Node)) return;
		if (railEl?.contains(target) || menuEl?.contains(target)) return;
		closeMenu(false);
	}

	function handleResize(): void {
		if (menu !== null) positionMenu();
	}

	$effect(() => {
		const current = menu;
		const mobile = isMobile;
		// The Drawer shell focuses its own panel on compact screens.
		if (current === null || mobile) return;

		void tick().then(() => {
			if (menu !== current || !menuEl) return;
			positionMenu();
			if (current === 'search') menuSearchInputEl?.focus({ preventScroll: true });
			else menuEl.focus({ preventScroll: true });
		});
	});

	$effect(() => {
		const el = railEl;
		if (!el || isMobile) return;

		// The rail width can change when the viewport crosses a breakpoint;
		// keep a popover that is open across that change on the same gutter.
		const observer = new ResizeObserver(() => positionMenu());
		observer.observe(el);
		return () => observer.disconnect();
	});

	$effect(() => {
		const el = menuEl;
		if (!el || isMobile) return;

		const observer = new ResizeObserver(() => positionMenu());
		observer.observe(el);
		return () => observer.disconnect();
	});
</script>

<nav
	bind:this={railEl}
	class="rail"
	class:is-panel-open={panelOpen}
	class:has-menu={menu !== null}
	aria-label="Board controls"
>
	<div class="rail-main">
		<div class="rail-head">
			<a
				class="rail-brand"
				href={resolve('/')}
				aria-label="unblock home"
				title={railHint ? 'unblock home' : undefined}
			>
				<span class="brand-mark" aria-hidden="true">
					<img src={mark} alt="" width="19" height="19" draggable="false" />
				</span>
				<span class="brand-title">unblock</span>
			</a>

			<a
				class="rail-repo"
				href={`https://github.com/${owner}/${repo}`}
				target="_blank"
				rel="external noreferrer"
				aria-label={`Open ${owner}/${repo} on GitHub`}
				title={railHint ? `${owner}/${repo} on GitHub` : undefined}
			>
				<span class="rail-icon"><Icon name="github" size={15} /></span>
				<span class="repo-name">{owner}/{repo}</span>
				<span class="rail-trailing"><Icon name="external" size={12} /></span>
			</a>
		</div>

		<div class="rail-sections" id="board-controls-panel" inert={isMobile && !panelOpen}>
			<div class="rail-sections-inner">
				<div class="rail-overview-wrap" inert={railCollapsed}>
					<div class="rail-overview" role="region" aria-label="Board summary">
						<dl class="overview-grid">
							{#each overviewStats as stat (stat.label)}
								<div class="overview-stat">
									<dt>{stat.label}</dt>
									<dd>{stat.value}</dd>
								</div>
							{/each}
						</dl>
						<button
							type="button"
							class="overview-notes"
							class:is-warning={warnings.length > 0}
							aria-haspopup="dialog"
							aria-expanded={menu === 'stats'}
							onclick={(event) => toggleMenu('stats', event.currentTarget)}
						>
							<Icon name={warnings.length > 0 ? 'alert' : 'info'} size={12} />
							{notesValue}
							<Icon name="chevron-right" size={12} />
						</button>
					</div>
				</div>

				<div class="rail-search" bind:this={searchEl} role="search">
					<button
						type="button"
						class="rail-item rail-search-trigger"
						class:is-open={menu === 'search'}
						aria-label="Find an issue"
						aria-haspopup={layout === 'split' ? 'dialog' : undefined}
						aria-expanded={layout === 'split' ? menu === 'search' : undefined}
						title={railHint ? 'Find an issue' : undefined}
						tabindex={railCollapsed ? undefined : -1}
						onclick={(event) => {
							if (layout === 'split') openSearchMenu(event.currentTarget);
							else expandForSearch();
						}}
					>
						<span class="rail-icon"><Icon name="search" size={15} /></span>
					</button>
					<div class="rail-search-field">
						<span class="rail-search-icon" aria-hidden="true">
							<Icon name="search" size={13} />
						</span>
						<input
							bind:this={searchInputEl}
							type="search"
							class="rail-search-input"
							placeholder="Find an issue…"
							aria-label="Find an issue by number or title"
							aria-controls="rail-search-results"
							tabindex={railCollapsed ? -1 : undefined}
							autocomplete="off"
							autocapitalize="none"
							autocorrect="off"
							spellcheck="false"
							bind:value={searchQuery}
							onfocus={() => (searchOpen = true)}
							oninput={() => (searchOpen = true)}
							onkeydown={handleSearchKeydown}
						/>
						{#if searchQuery}
							<button
								type="button"
								class="rail-search-clear"
								aria-label="Clear search"
								onclick={() => {
									searchQuery = '';
									searchOpen = false;
								}}
							>
								<Icon name="x" size={12} />
							</button>
						{/if}
					</div>
					{#if searchOpen && searchQuery.trim() !== ''}
						<div id="rail-search-results" class="rail-search-results" aria-live="polite">
							{#if searchMatches.length > 0}
								{#each searchMatches as issue (issue.number)}
									<button
										type="button"
										class="rail-search-result"
										title={issue.title}
										onpointerdown={(event) => event.preventDefault()}
										onclick={() => chooseSearchIssue(issue)}
									>
										<span class="rail-search-number">#{issue.number}</span>
										<span class="rail-search-title">{issue.title}</span>
										{#if issue.state === 'closed'}
											<span class="rail-search-state">closed</span>
										{/if}
									</button>
								{/each}
							{:else}
								<p class="rail-search-empty">No matching issues in this view.</p>
							{/if}
						</div>
					{/if}
				</div>

				<div class="rail-group">
					<h2 class="rail-section">Layout</h2>

					<button
						type="button"
						class="rail-item"
						class:is-open={menu === 'layout'}
						aria-haspopup="dialog"
						aria-expanded={menu === 'layout'}
						aria-label={`Layout: ${layoutValue}. Change layout`}
						title={railHint ? `Layout · ${layoutValue}` : undefined}
						onclick={(event) => toggleMenu('layout', event.currentTarget)}
					>
						<span class="rail-icon">
							<Icon name={layout === 'split' ? 'board' : 'network'} />
						</span>
						<span class="rail-label">Layout</span>
						<span class="rail-value">{layoutValue}</span>
						<span class="rail-trailing"><Icon name="chevron-right" size={13} /></span>
					</button>
				</div>

				<div class="rail-group">
					<h2 class="rail-section">Filters</h2>

					<button
						type="button"
						class="rail-item"
						class:is-open={menu === 'scope'}
						aria-haspopup="dialog"
						aria-expanded={menu === 'scope'}
						aria-label={`Issues shown: ${scopeValue}. Change scope`}
						title={railHint ? `Scope · ${scopeValue}` : undefined}
						onclick={(event) => toggleMenu('scope', event.currentTarget)}
					>
						<span class="rail-icon">
							<Icon name="circle-dot" />
							<span class="rail-dot" class:is-on={scope === 'all'}></span>
						</span>
						<span class="rail-label">Scope</span>
						<span class="rail-value">{scopeValue}</span>
						<span class="rail-trailing"><Icon name="chevron-right" size={13} /></span>
					</button>

					<button
						type="button"
						class="rail-item"
						class:is-open={menu === 'milestone'}
						aria-haspopup="dialog"
						aria-expanded={menu === 'milestone'}
						aria-label={`Milestone: ${milestoneValue}. Change milestone filter`}
						title={railHint ? `Milestone · ${milestoneValue}` : undefined}
						onclick={(event) => toggleMenu('milestone', event.currentTarget)}
					>
						<span class="rail-icon">
							<Icon name="flag" />
							<span class="rail-dot" class:is-on={milestones.length > 0}></span>
						</span>
						<span class="rail-label">Milestone</span>
						<span class="rail-value">{milestoneValue}</span>
						<span class="rail-trailing"><Icon name="chevron-right" size={13} /></span>
					</button>

					<button
						type="button"
						class="rail-item"
						class:is-open={menu === 'iteration'}
						aria-haspopup="dialog"
						aria-expanded={menu === 'iteration'}
						aria-label={`Iteration: ${iterationValue}. Change iteration filter`}
						title={railHint ? `Iteration · ${iterationValue}` : undefined}
						onclick={(event) => toggleMenu('iteration', event.currentTarget)}
					>
						<span class="rail-icon">
							<Icon name="iteration" />
							<span class="rail-dot" class:is-on={iterations.length > 0}></span>
						</span>
						<span class="rail-label">Iteration</span>
						<span class="rail-value">{iterationValue}</span>
						<span class="rail-trailing"><Icon name="chevron-right" size={13} /></span>
					</button>

					<button
						type="button"
						class="rail-item"
						class:is-open={menu === 'assignee'}
						aria-haspopup="dialog"
						aria-expanded={menu === 'assignee'}
						aria-label={`Assignee: ${assigneeValue}. Change assignee filter`}
						title={railHint ? `Assignee · ${assigneeValue}` : undefined}
						onclick={(event) => toggleMenu('assignee', event.currentTarget)}
					>
						<span class="rail-icon">
							<Icon name="user" />
							<span class="rail-dot" class:is-on={assignees.length > 0}></span>
						</span>
						<span class="rail-label">Assignee</span>
						<span class="rail-value">{assigneeValue}</span>
						<span class="rail-trailing"><Icon name="chevron-right" size={13} /></span>
					</button>

					<button
						type="button"
						class="rail-item"
						aria-pressed={hasOpenPR}
						aria-label={`Only issues with open pull requests: ${hasOpenPR ? 'on' : 'off'}`}
						title={railHint ? `Pull requests · ${hasOpenPR ? 'Only open' : 'Any'}` : undefined}
						onclick={() => onhasprchange(!hasOpenPR)}
					>
						<span class="rail-icon">
							<Icon name="git-pull-request" />
							<span class="rail-dot" class:is-on={hasOpenPR}></span>
						</span>
						<span class="rail-label">Pull requests</span>
						<span class="rail-value">{hasOpenPR ? 'Only open' : 'Any'}</span>
						<span class="rail-switch" class:is-on={hasOpenPR} aria-hidden="true">
							<span></span>
						</span>
					</button>
				</div>

				<div class="rail-actions">
					<button
						type="button"
						class="rail-item"
						class:is-busy={refreshing}
						aria-busy={refreshing}
						aria-label={refreshLabel}
						title={railHint ? refreshLabel : undefined}
						disabled={loading || refreshing}
						onclick={onrefresh}
					>
						<span class="rail-icon">
							{#if refreshing}
								<Issue size={15} />
							{:else}
								<Icon name="refresh" />
							{/if}
						</span>
						<span class="rail-label">{refreshing ? 'Refreshing…' : 'Refresh'}</span>
						<span class="rail-value">{refreshValue}</span>
					</button>

					<button
						type="button"
						class="rail-item rail-notes"
						class:is-open={menu === 'stats'}
						class:is-warning={warnings.length > 0}
						aria-haspopup="dialog"
						aria-expanded={menu === 'stats'}
						aria-label={warnings.length > 0 ? notesValue : 'Data notes'}
						title={railHint ? (warnings.length > 0 ? notesValue : 'Data notes') : undefined}
						tabindex={railCollapsed ? undefined : -1}
						onclick={(event) => toggleMenu('stats', event.currentTarget)}
					>
						<span class="rail-icon">
							<Icon name={warnings.length > 0 ? 'alert' : 'info'} size={15} />
						</span>
					</button>
				</div>

				<div class="rail-group rail-mobile-extras">
					<button
						type="button"
						class="rail-item"
						class:is-open={menu === 'account'}
						aria-haspopup="dialog"
						aria-expanded={menu === 'account'}
						aria-label={`GitHub account. ${accountValue}`}
						title={railHint ? `GitHub account · ${accountValue}` : undefined}
						onclick={(event) => toggleMenu('account', event.currentTarget)}
					>
						{#if session.loading}
							<span class="rail-icon"><Ring size={15} /></span>
						{:else if session.user?.avatarUrl}
							<img
								class="rail-avatar"
								src={session.user.avatarUrl}
								alt=""
								referrerpolicy="no-referrer"
							/>
						{:else}
							<span class="rail-icon"><Icon name="user" /></span>
						{/if}
						<span class="rail-label">Account</span>
						<span class="rail-value">{accountValue}</span>
						<span class="rail-trailing"><Icon name="chevron-right" size={13} /></span>
					</button>
				</div>
			</div>
		</div>
	</div>

	<div class="rail-foot">
		<button
			type="button"
			class="rail-item rail-account"
			class:is-open={menu === 'account'}
			aria-haspopup="dialog"
			aria-expanded={menu === 'account'}
			aria-label={`GitHub account. ${accountValue}`}
			title={railHint ? `GitHub account · ${accountValue}` : undefined}
			onclick={(event) => toggleMenu('account', event.currentTarget)}
		>
			{#if session.loading}
				<span class="rail-icon"><Ring size={15} /></span>
			{:else if session.user?.avatarUrl}
				<img class="rail-avatar" src={session.user.avatarUrl} alt="" referrerpolicy="no-referrer" />
			{:else}
				<span class="rail-icon"><Icon name="user" /></span>
			{/if}
			<span class="rail-label">Account</span>
			<span class="rail-value">{accountValue}</span>
			<span class="rail-trailing"><Icon name="chevron-right" size={13} /></span>
		</button>

		{#if layout === 'graph'}
			<button
				type="button"
				class="rail-item rail-collapse"
				aria-controls="board-controls-panel"
				aria-expanded={!railCollapsed}
				aria-label={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
				title={railHint ? 'Expand sidebar' : undefined}
				onclick={toggleCollapsed}
			>
				<span class="rail-icon">
					<Icon name={railCollapsed ? 'chevrons-right' : 'chevrons-left'} size={15} />
				</span>
				<span class="rail-label">Collapse sidebar</span>
			</button>
		{/if}

		<button
			type="button"
			class="rail-item rail-panel-toggle"
			bind:this={panelToggleEl}
			aria-expanded={panelOpen}
			aria-controls="board-controls-panel"
			aria-label={panelOpen ? 'Close board controls' : 'Open board controls'}
			onclick={togglePanel}
		>
			<span class="rail-icon">
				<Icon name="sliders" size={17} />
				{#if filtersActive}
					<span class="rail-dot is-on"></span>
				{/if}
			</span>
		</button>
	</div>
</nav>

{#if isMobile && panelOpen}
	<button
		type="button"
		class="rail-panel-scrim"
		aria-label="Close board controls"
		tabindex="-1"
		onpointerdown={(event) => {
			event.stopPropagation();
			const focusWasInside = railEl?.contains(document.activeElement) ?? false;
			panelOpen = false;
			closeMenu(false);
			if (focusWasInside) panelToggleEl?.focus({ preventScroll: true });
		}}
		in:fade={{ duration: motion.current ? 0 : 160 }}
		out:fade={{ duration: motion.current ? 0 : 120 }}
	></button>
{/if}

{#snippet menuOptions()}
	{#if shownMenu === 'search'}
		<div class="menu-body search-menu">
			<div class="menu-search-field">
				<Icon name="search" size={14} />
				<input
					bind:this={menuSearchInputEl}
					type="search"
					class="menu-search-input"
					placeholder="Find an issue by number or title…"
					aria-label="Find an issue by number or title"
					autocomplete="off"
					autocapitalize="none"
					autocorrect="off"
					spellcheck="false"
					bind:value={searchQuery}
					onkeydown={handleMenuSearchKeydown}
				/>
				{#if searchQuery}
					<button
						type="button"
						class="menu-search-clear"
						aria-label="Clear search"
						onclick={() => {
							searchQuery = '';
							menuSearchInputEl?.focus({ preventScroll: true });
						}}
					>
						<Icon name="x" size={12} />
					</button>
				{/if}
			</div>
			{#if searchQuery.trim() === ''}
				<p class="menu-note">Type a number or part of a title.</p>
			{:else if searchMatches.length === 0}
				<p class="menu-note">No matching issues in this view.</p>
			{:else}
				<div class="menu-search-results" aria-live="polite">
					{#each searchMatches as issue (issue.number)}
						<button
							type="button"
							class="menu-search-result"
							title={issue.title}
							onclick={() => chooseSearchIssue(issue)}
						>
							<span class="menu-search-number">#{issue.number}</span>
							<span class="menu-search-title">{issue.title}</span>
							{#if issue.state === 'closed'}
								<span class="menu-search-state">closed</span>
							{/if}
						</button>
					{/each}
				</div>
			{/if}
		</div>
	{:else if shownMenu === 'layout'}
		<div class="menu-list" role="radiogroup" aria-label="Layout options">
			<label class="menu-option">
				<input
					type="radio"
					class="menu-check menu-check-radio"
					name="board-layout"
					checked={layout === 'graph'}
					onchange={() => chooseLayout('graph')}
				/>
				<span class="option-copy">
					<span class="option-label">Graph</span>
					<span class="option-hint">Dependencies, chains and linked pull requests</span>
				</span>
			</label>
			<label class="menu-option">
				<input
					type="radio"
					class="menu-check menu-check-radio"
					name="board-layout"
					checked={layout === 'split'}
					onchange={() => chooseLayout('split')}
				/>
				<span class="option-copy">
					<span class="option-label">Graph + board</span>
					<span class="option-hint">The same issue, in its project view</span>
				</span>
			</label>
		</div>
	{:else if shownMenu === 'scope'}
		<div class="menu-list" role="radiogroup" aria-label="Scope options">
			<label class="menu-option">
				<input
					type="radio"
					class="menu-check menu-check-radio"
					name="board-scope"
					checked={scope === 'open'}
					onchange={() => chooseScope('open')}
				/>
				<span class="option-copy">
					<span class="option-label">Open issues</span>
					<span class="option-hint">Hide closed issues</span>
				</span>
			</label>
			<label class="menu-option">
				<input
					type="radio"
					class="menu-check menu-check-radio"
					name="board-scope"
					checked={scope === 'all'}
					onchange={() => chooseScope('all')}
				/>
				<span class="option-copy">
					<span class="option-label">All issues</span>
					<span class="option-hint">Include closed issues</span>
				</span>
			</label>
		</div>
	{:else if shownMenu === 'milestone'}
		<div class="menu-list" role="group" aria-label="Milestone filter">
			{#each options.milestones as option (option.value)}
				<label class="menu-option">
					<input
						type="checkbox"
						class="menu-check"
						checked={milestones.includes(option.value)}
						onchange={() => toggleMilestone(option.value)}
					/>
					<span class="option-copy">
						<span class="option-label">{option.label}</span>
					</span>
				</label>
			{:else}
				<p class="menu-note">No milestones in this view.</p>
			{/each}
		</div>
	{:else if shownMenu === 'iteration'}
		{#if projectIterations === 'no-access'}
			<div class="menu-list">
				<p class="menu-note">
					Iterations come from GitHub Projects (v2) and need read access to your projects.
				</p>
				{#if session.user}
					<form method="GET" action={resolve('/auth/github/start')}>
						<input type="hidden" name="next" value={authNext} />
						<input type="hidden" name="projects" value="1" />
						<button type="submit" class="menu-option">
							<span class="option-copy">
								<span class="option-label">Enable iterations</span>
								<span class="option-hint">Read-only access to GitHub Projects</span>
							</span>
						</button>
					</form>
				{:else if session.configured && !session.loading}
					<form method="GET" action={resolve('/auth/github/start')}>
						<input type="hidden" name="next" value={authNext} />
						<input type="hidden" name="projects" value="1" />
						<button type="submit" class="menu-option">
							<span class="option-copy">
								<span class="option-label">Sign in to see iterations</span>
								<span class="option-hint">Needs read access to GitHub Projects</span>
							</span>
						</button>
					</form>
				{:else if session.loading}
					<p class="menu-note menu-loading">
						<Ring size={11} />
						Checking GitHub session…
					</p>
				{:else}
					<p class="menu-note">GitHub sign-in is not configured on this deployment.</p>
				{/if}
			</div>
		{:else if projectIterations === 'unavailable'}
			<div class="menu-body">
				<p class="menu-note">
					Iteration data could not be read from GitHub Projects. Refresh the board to retry.
				</p>
			</div>
		{:else}
			<div class="menu-list" role="group" aria-label="Iteration filter">
				{#each options.iterations as option (option.value)}
					<label class="menu-option">
						<input
							type="checkbox"
							class="menu-check"
							checked={iterations.includes(option.value)}
							onchange={() => toggleIteration(option.value)}
						/>
						<span class="option-copy">
							<span class="option-label">{option.label}</span>
							{#if option.hint}
								<span class="option-hint">{option.hint}</span>
							{/if}
						</span>
					</label>
				{/each}
				{#if !hasIterationOptions}
					<p class="menu-note">No iteration values found in this repository's projects.</p>
				{/if}
			</div>
		{/if}
	{:else if shownMenu === 'assignee'}
		<div class="menu-list" role="group" aria-label="Assignee filter">
			{#each options.assignees as option (option.value)}
				<label class="menu-option">
					<input
						type="checkbox"
						class="menu-check"
						checked={assignees.includes(option.value)}
						onchange={() => toggleAssignee(option.value)}
					/>
					<span class="option-copy">
						<span class="option-label">{option.label}</span>
					</span>
				</label>
			{:else}
				<p class="menu-note">No assignees in this view.</p>
			{/each}
		</div>
	{:else if shownMenu === 'stats'}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="menu-body" role="region" tabindex="0" aria-label="Data notes details">
			{#if loading}
				<p class="menu-status">
					<Issue size={12} color="var(--color-brand-strong)" />
					{progress || 'Loading repository…'}
				</p>
			{/if}

			{#if warnings.length > 0}
				<div class="notes">
					<p class="notes-title">
						<Icon name="alert" size={13} />
						Data notes ({warnings.length})
					</p>
					<ul class="notes-list">
						{#each warnings as warning, index (index)}
							<li>{warning}</li>
						{/each}
					</ul>
				</div>
			{:else}
				<p class="menu-note">No data notes for this view.</p>
			{/if}
			<p class="menu-note">
				Dependencies come from GitHub’s native issue Relationships attribute only. Nothing is parsed
				from issue text.
			</p>
		</div>
	{:else if shownMenu === 'account'}
		<div class="menu-body account-body">
			<AuthControls next={authNext} showPrivateChoice showUnavailable onsignout={handleSignedOut} />
		</div>
	{/if}
{/snippet}

{#snippet sheetHeader()}
	<div class="sheet-head">
		<span class="menu-title">{menuTitle}</span>
		{#if menuSelectionCount > 0}
			<span class="menu-count">{menuSelectionCount} selected</span>
			<button type="button" class="sheet-clear" onclick={clearCurrentFilter}>Clear</button>
		{:else if isMultiFilterMenu}
			<span class="menu-count">All</span>
		{/if}
	</div>
{/snippet}

{#if menu !== null && !isMobile}
	<div class="rail-menu-anchor" style={menuStyle}>
		<div
			bind:this={menuEl}
			class="rail-menu"
			role="dialog"
			aria-label={menuTitle}
			tabindex="-1"
			in:popIn
			out:popOut
		>
			<div class="menu-head">
				<span class="menu-title">{menuTitle}</span>
				{#if menuSelectionCount > 0}
					<span class="menu-count">{menuSelectionCount} selected</span>
					<button type="button" class="menu-reset" onclick={clearCurrentFilter}>Clear</button>
				{:else if isMultiFilterMenu}
					<span class="menu-count">All</span>
				{/if}
				<button
					type="button"
					class="menu-close"
					aria-label="Close menu"
					onclick={() => closeMenu()}
				>
					<Icon name="x" size={14} />
				</button>
			</div>

			{@render menuOptions()}
		</div>
	</div>
{/if}

{#if isMobile}
	<Drawer
		open={menu !== null}
		onclose={() => closeMenu()}
		label={menuTitle}
		width={380}
		sheet
		header={sheetHeader}
	>
		<div class="sheet-menu">
			{@render menuOptions()}
		</div>
	</Drawer>
{/if}

<svelte:window
	onpointerdown={handlePointerDown}
	onkeydown={handleKeydown}
	onfocusin={handleFocusIn}
	onresize={handleResize}
/>

<style>
	.rail {
		--rail-ease: cubic-bezier(0.32, 0.72, 0, 1);
		--rail-out: cubic-bezier(0.23, 1, 0.32, 1);
		position: fixed;
		top: 0;
		bottom: 0;
		left: 0;
		z-index: 50;
		display: flex;
		flex-direction: column;
		width: var(--rail-width);
		border-right: 1px solid var(--color-line);
		background: var(--color-paper);
		color: var(--color-ink);
		/* Collapsing leaves faster than it arrives: the board should feel
		   immediate when it reclaims the column. */
		transition: width 220ms var(--rail-ease);
	}

	@media (prefers-reduced-motion: no-preference) {
		:global(html:not(.rail-collapsed)) .rail {
			transition-duration: 280ms;
		}
	}

	.rail-main {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		padding: 10px 10px 6px;
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		scrollbar-color: var(--color-warm) transparent;
	}

	.rail-head {
		display: flex;
		flex: none;
		flex-direction: column;
		gap: 2px;
		padding-bottom: 10px;
	}

	.rail-brand {
		display: flex;
		align-items: center;
		gap: 9px;
		height: 38px;
		padding: 0 6px;
		overflow: clip;
		border-radius: 6px;
		color: var(--color-ink);
		text-decoration: none;
	}

	.brand-mark {
		display: grid;
		flex: none;
		place-items: center;
		width: 20px;
		height: 20px;
	}

	.brand-mark img {
		display: block;
		width: 19px;
		height: 19px;
	}

	.brand-title {
		color: var(--color-ink);
		font-size: 13.5px;
		font-weight: 600;
		letter-spacing: -0.015em;
		line-height: 1.2;
	}

	.rail-repo {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 32px;
		padding: 0 6px;
		overflow: clip;
		border-radius: 6px;
		color: var(--color-muted);
		text-decoration: none;
		transition:
			background-color 130ms ease,
			color 130ms ease;
	}

	.repo-name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		font-family: var(--font-mono);
		font-size: 10.5px;
		letter-spacing: -0.01em;
		line-height: 1.3;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rail-overview-wrap {
		display: grid;
		flex: none;
		grid-template-rows: 1fr;
		overflow: hidden;
		transition: grid-template-rows 180ms var(--rail-ease);
	}

	@media (prefers-reduced-motion: no-preference) {
		:global(html:not(.rail-collapsed)) .rail-overview-wrap {
			transition-duration: 260ms;
		}
	}

	.rail-overview {
		display: flex;
		flex-direction: column;
		gap: 7px;
		min-height: 0;
		margin: 0 2px;
		padding: 11px 6px 7px;
		overflow: hidden;
		border-top: 1px solid var(--color-line);
		opacity: 1;
		visibility: visible;
		transition:
			opacity 110ms var(--rail-out) 70ms,
			visibility 0s linear 0s;
	}

	.overview-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 7px 14px;
		margin: 0;
	}

	.overview-stat {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
	}

	.overview-stat dt {
		overflow: hidden;
		color: var(--color-quiet);
		font-size: 10px;
		line-height: 1.2;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.overview-stat dd {
		margin: 0;
		color: var(--color-ink);
		font-family: var(--font-mono);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		font-weight: 500;
		letter-spacing: -0.03em;
		line-height: 1.1;
	}

	.overview-notes {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 22px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: transparent;
		color: var(--color-quiet);
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 500;
		text-align: left;
		cursor: pointer;
		transition: color 120ms ease;
	}

	.overview-notes.is-warning {
		color: color-mix(in oklab, var(--color-launch) 72%, var(--color-ink));
	}

	.overview-notes :global(svg:last-child) {
		margin-left: auto;
		opacity: 0.55;
	}

	.overview-notes:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.rail-search {
		position: relative;
		display: grid;
		margin: 2px 2px 0;
	}

	.rail-search .rail-search-trigger {
		grid-area: 1 / 1;
		height: 34px;
		opacity: 0;
		visibility: hidden;
		pointer-events: none;
		transition:
			opacity 110ms var(--rail-out),
			visibility 0s linear 110ms,
			background-color 130ms ease,
			color 130ms ease;
	}

	.rail-search-field {
		display: flex;
		grid-area: 1 / 1;
		align-items: center;
		gap: 7px;
		box-sizing: border-box;
		height: 34px;
		padding: 0 9px;
		border: 1px solid var(--color-line);
		border-radius: 7px;
		background: var(--color-canvas);
		opacity: 1;
		visibility: visible;
		transition:
			border-color 130ms ease,
			background-color 130ms ease,
			box-shadow 130ms ease,
			opacity 110ms var(--rail-out),
			visibility 0s linear 0s;
	}

	.rail-search-field:focus-within {
		border-color: color-mix(in oklab, var(--color-brand) 45%, transparent);
		background: var(--color-paper);
		box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-brand) 11%, transparent);
	}

	.rail-search-icon {
		display: grid;
		flex: none;
		place-items: center;
		color: var(--color-quiet);
	}

	.rail-search-input {
		width: 100%;
		min-width: 0;
		height: 100%;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-ink);
		font-family: var(--font-sans);
		font-size: 12px;
		outline: none;
	}

	.rail-search-input::placeholder {
		color: var(--color-quiet);
	}

	.rail-search-input::-webkit-search-cancel-button {
		display: none;
	}

	.rail-search-clear {
		display: grid;
		flex: none;
		place-items: center;
		width: 20px;
		height: 20px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: transparent;
		color: var(--color-quiet);
		cursor: pointer;
	}

	.rail-search-clear:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.rail-search-results {
		position: absolute;
		top: calc(100% + 5px);
		right: 0;
		left: 0;
		z-index: 6;
		max-height: 272px;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 4px;
		border: 1px solid var(--color-line);
		border-radius: 8px;
		background: var(--color-paper);
		box-shadow:
			0 16px 32px -26px rgb(29 29 29 / 0.3),
			0 6px 14px -12px rgb(29 29 29 / 0.12);
	}

	.rail-search-result {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: baseline;
		gap: 7px;
		width: 100%;
		padding: 7px;
		border: 0;
		border-radius: 5px;
		background: transparent;
		color: var(--color-ink);
		font-family: inherit;
		text-align: left;
		cursor: pointer;
	}

	.rail-search-result:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.rail-search-number {
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}

	.rail-search-title {
		overflow: hidden;
		font-size: 12px;
		line-height: 1.35;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rail-search-state {
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 8.5px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.rail-search-empty {
		margin: 0;
		padding: 9px 7px;
		color: var(--color-quiet);
		font-size: 11px;
		line-height: 1.4;
	}

	.rail-group {
		display: flex;
		flex: none;
		flex-direction: column;
		gap: 1px;
	}

	.rail-section {
		display: block;
		margin: 12px 2px 3px;
		padding-top: 12px;
		border-top: 1px solid var(--color-line);
		color: var(--color-quiet);
		font-family: var(--font-sans);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.08em;
		line-height: 1.2;
		text-transform: uppercase;
	}

	.rail-item {
		position: relative;
		display: flex;
		flex: none;
		align-items: center;
		gap: 9px;
		box-sizing: border-box;
		width: 100%;
		height: 36px;
		margin: 0;
		padding: 0 7px;
		overflow: clip;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--color-muted);
		font-family: inherit;
		font-size: inherit;
		text-align: left;
		text-decoration: none;
		cursor: pointer;
		touch-action: manipulation;
		transition:
			background-color 130ms ease,
			color 130ms ease;
	}

	.rail-item:disabled {
		cursor: default;
		opacity: 0.5;
	}

	.rail-item.is-busy:disabled {
		opacity: 1;
	}

	.rail-item.is-busy .rail-icon {
		color: var(--color-brand-strong);
	}

	.rail-item:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.rail-item.is-open {
		background: var(--color-chip);
		color: var(--color-ink);
	}

	.rail-icon {
		position: relative;
		display: grid;
		flex: none;
		place-items: center;
		width: 18px;
		height: 18px;
		color: var(--color-quiet);
		transition: color 130ms ease;
	}

	.rail-label {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: var(--color-ink);
		font-size: 12.5px;
		font-weight: 450;
		letter-spacing: -0.005em;
		line-height: 1.25;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rail-value {
		flex: 0 1 auto;
		max-width: 46%;
		overflow: hidden;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		line-height: 1.3;
		letter-spacing: -0.01em;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.rail-trailing {
		display: grid;
		flex: none;
		place-items: center;
		width: 13px;
		height: 13px;
		color: var(--color-quiet);
		opacity: 0.55;
		transition: opacity 130ms ease;
	}

	.rail-dot {
		position: absolute;
		top: -1px;
		right: -1px;
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--color-brand-strong);
		box-shadow: 0 0 0 2px var(--color-paper);
		opacity: 0;
		transform: scale(0.5);
		transition:
			opacity 130ms ease-out,
			transform 150ms var(--rail-out);
	}

	.rail-dot.is-on {
		opacity: 1;
		transform: scale(1);
	}

	.rail-switch {
		position: relative;
		flex: none;
		width: 24px;
		height: 14px;
		border-radius: 999px;
		background: color-mix(in oklab, var(--color-warm) 80%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-warm) 70%, var(--color-quiet));
		transition: background-color 160ms ease;
	}

	.rail-switch > span {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--color-paper);
		box-shadow: 0 1px 2px rgb(29 29 29 / 0.24);
		transition: transform 170ms var(--rail-out);
	}

	.rail-switch.is-on {
		background: var(--color-brand-strong);
		box-shadow: inset 0 0 0 1px var(--color-brand-deep);
	}

	.rail-switch.is-on > span {
		transform: translateX(10px);
	}

	/* The copy leaves before the column finishes closing and returns as the
	   labels find their width again. `display` flips at the end of the fade,
	   so the collapsed row keeps an icon's worth of layout. */
	.brand-title,
	.repo-name,
	.rail-label,
	.rail-value,
	.rail-section,
	.rail-trailing {
		transition:
			opacity 110ms var(--rail-out),
			transform 150ms var(--rail-out),
			display 110ms allow-discrete;
	}

	.rail-switch {
		transition:
			background-color 160ms ease,
			opacity 110ms var(--rail-out),
			transform 150ms var(--rail-out),
			display 110ms allow-discrete;
	}

	/* A label that returns with `display` needs a defined entry style, or it
	   pops to full opacity before the transition can read its start value. */
	@starting-style {
		.brand-title,
		.repo-name,
		.rail-label,
		.rail-value,
		.rail-section,
		.rail-trailing,
		.rail-switch {
			opacity: 0;
			transform: translateX(-4px);
		}
	}

	.rail-actions {
		flex: none;
		margin: 10px 2px 0;
		padding-top: 8px;
		border-top: 1px solid var(--color-line);
	}

	/* Data notes stay reachable in the icon strip; expanded they live in the
	   overview block instead of duplicating the row. */
	.rail-actions .rail-notes {
		display: none;
		opacity: 0;
		transition:
			opacity 110ms var(--rail-out),
			display 110ms allow-discrete,
			background-color 130ms ease,
			color 130ms ease;
	}

	.rail-mobile-extras {
		display: none;
	}

	.rail-foot {
		display: flex;
		flex: none;
		flex-direction: column;
		gap: 2px;
		margin: 0;
		padding: 8px 10px;
		border-top: 1px solid var(--color-line);
	}

	.rail-foot .rail-item {
		height: 38px;
	}

	.rail-avatar {
		flex: none;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		background: var(--color-warm);
		object-fit: cover;
	}

	.rail-panel-toggle {
		display: none;
	}

	.rail-menu-anchor {
		position: fixed;
		z-index: 55;
	}

	.rail-panel-scrim {
		box-sizing: border-box;
		position: fixed;
		inset: 0;
		z-index: 49;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		cursor: default;
		touch-action: none;
	}

	.rail-menu {
		display: flex;
		flex-direction: column;
		width: min(300px, calc(100vw - 96px));
		max-height: min(72dvh, 560px);
		overflow: hidden;
		border: 1.5px solid var(--color-brand);
		border-radius: 14px;
		background: var(--color-paper);
		box-shadow:
			0 0 0 3px color-mix(in oklab, var(--color-brand) 9%, transparent),
			0 28px 56px -34px rgb(16 16 16 / 0.42),
			0 12px 24px -18px rgb(16 16 16 / 0.18),
			inset 0 1px 0 rgb(255 255 255 / 0.7);
		transform-origin: left var(--menu-origin-y, 50%);
		outline: none;
	}

	.menu-head {
		display: flex;
		flex: none;
		align-items: center;
		gap: 8px;
		padding: 11px 9px 10px 13px;
		border-bottom: 1px solid color-mix(in oklab, var(--color-line) 80%, transparent);
		background: color-mix(in oklab, var(--color-brand) 4%, var(--color-paper));
	}

	.menu-title {
		margin-right: auto;
		color: var(--color-ink);
		font-family: var(--font-sans);
		font-size: 10.5px;
		font-weight: 600;
		line-height: 1;
		letter-spacing: 0.07em;
		text-transform: uppercase;
	}

	.menu-count {
		flex: none;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-variant-numeric: tabular-nums;
		line-height: 1;
		white-space: nowrap;
	}

	.menu-reset {
		position: relative;
		flex: none;
		padding: 3px 4px;
		border: 0;
		border-radius: 5px;
		background: transparent;
		color: var(--color-brand-deep);
		font-family: var(--font-sans);
		font-size: 10.5px;
		font-weight: 500;
		line-height: 1;
		cursor: pointer;
		touch-action: manipulation;
		transition:
			background-color 120ms ease,
			transform 100ms ease-out;
	}

	.menu-reset:active {
		transform: scale(0.94);
	}

	.menu-reset:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.menu-close {
		position: relative;
		display: grid;
		flex: none;
		place-items: center;
		width: 26px;
		height: 26px;
		padding: 0;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--color-quiet);
		cursor: pointer;
		touch-action: manipulation;
		transition:
			background-color 120ms ease,
			color 120ms ease,
			transform 100ms ease-out;
	}

	.menu-close:active {
		transform: scale(0.94);
	}

	.menu-close:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.menu-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 7px 6px 6px;
		scrollbar-width: thin;
		scrollbar-color: var(--color-warm) transparent;
	}

	.menu-option {
		display: flex;
		flex: none;
		align-items: center;
		gap: 9px;
		box-sizing: border-box;
		width: 100%;
		min-height: 36px;
		padding: 7px 9px;
		border: 0;
		border-radius: 7px;
		background: transparent;
		color: var(--color-ink);
		font-family: inherit;
		text-align: left;
		cursor: pointer;
		touch-action: manipulation;
		user-select: none;
		transition:
			background-color 120ms ease,
			box-shadow 120ms ease;
	}

	.menu-option:has(.menu-check:focus-visible) {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.menu-option:has(.menu-check:checked) {
		background: color-mix(in oklab, var(--color-brand) 9%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-brand) 22%, transparent);
	}

	.menu-option:active {
		background: color-mix(in oklab, var(--color-brand) 14%, transparent);
	}

	.menu-check {
		display: grid;
		flex: none;
		place-content: center;
		box-sizing: border-box;
		width: 16px;
		height: 16px;
		margin: 0;
		padding: 0;
		appearance: none;
		border: 1px solid color-mix(in oklab, var(--color-warm) 58%, var(--color-muted));
		border-radius: 4px;
		background: var(--color-paper);
		box-shadow: inset 0 1px 1px rgb(29 29 29 / 0.03);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			border-color 120ms ease;
	}

	.menu-check::after {
		content: '';
		width: 8px;
		height: 4px;
		border-bottom: 1.6px solid var(--color-paper);
		border-left: 1.6px solid var(--color-paper);
		opacity: 0;
		transform: translateY(-1px) rotate(-45deg) scale(0.7);
		transition:
			opacity 100ms ease,
			transform 150ms var(--rail-out);
	}

	.menu-check:checked {
		border-color: var(--color-brand-strong);
		background: var(--color-brand-strong);
	}

	.menu-check:checked::after {
		opacity: 1;
		transform: translateY(-1px) rotate(-45deg) scale(1);
	}

	.menu-check:focus-visible {
		outline: none;
	}

	.menu-check-radio {
		border-radius: 50%;
	}

	.menu-check-radio::after {
		width: 7px;
		height: 7px;
		border: 0;
		border-radius: 50%;
		background: var(--color-paper);
		transform: scale(0.6);
	}

	.menu-check-radio:checked::after {
		transform: scale(1);
	}

	.option-copy {
		display: flex;
		flex: 1;
		flex-direction: column;
		gap: 1px;
		min-width: 0;
	}

	.option-label {
		overflow: hidden;
		font-size: 13px;
		font-weight: 500;
		line-height: 1.3;
		text-overflow: ellipsis;
	}

	.option-hint {
		overflow: hidden;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 10px;
		line-height: 1.35;
		text-overflow: ellipsis;
	}

	.menu-body {
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 10px;
		scrollbar-width: thin;
		scrollbar-color: var(--color-warm) transparent;
	}

	.menu-body:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.menu-status {
		display: flex;
		align-items: center;
		gap: 7px;
		margin: 0 0 9px;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		line-height: 1.4;
	}

	.menu-loading {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.notes-title {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0;
		color: var(--color-launch);
		font-family: var(--font-sans);
		font-size: 10.5px;
		font-weight: 600;
		line-height: 1.3;
		letter-spacing: 0.01em;
	}

	.notes-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: 8px 0 0;
		padding: 0;
		color: var(--color-muted);
		font-size: 12px;
		line-height: 1.5;
		list-style: none;
	}

	.notes-list li {
		position: relative;
		padding-left: 11px;
	}

	.notes-list li::before {
		content: '';
		position: absolute;
		top: 0.55em;
		left: 0;
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: color-mix(in oklab, var(--color-launch) 55%, var(--color-warm));
	}

	.menu-note {
		margin: 10px 2px 1px;
		color: var(--color-quiet);
		font-family: var(--font-sans);
		font-size: 11px;
		line-height: 1.45;
	}

	.account-body {
		padding: 12px;
	}

	/* Search from the icon rail: a floating command field instead of widening
	   the rail back into a labeled column. */
	.search-menu {
		padding: 10px;
	}

	.menu-search-field {
		display: flex;
		height: 36px;
		align-items: center;
		gap: 7px;
		padding: 0 9px;
		border: 1px solid var(--color-warm);
		border-radius: 8px;
		background: var(--color-paper);
		color: var(--color-quiet);
		transition:
			border-color 140ms ease,
			box-shadow 140ms ease;
	}

	.menu-search-field:focus-within {
		border-color: color-mix(in oklab, var(--color-brand) 52%, var(--color-warm));
		box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-brand) 12%, transparent);
	}

	.menu-search-input {
		min-width: 0;
		flex: 1;
		border: 0;
		outline: none;
		background: transparent;
		color: var(--color-ink);
		font-family: var(--font-sans);
		font-size: 12.5px;
		-webkit-appearance: none;
		appearance: none;
	}

	.menu-search-input::-webkit-search-cancel-button {
		display: none;
	}

	.menu-search-input::placeholder {
		color: var(--color-quiet);
	}

	.menu-search-clear {
		display: grid;
		width: 20px;
		height: 20px;
		flex: none;
		place-items: center;
		border: 0;
		border-radius: 4px;
		background: transparent;
		color: var(--color-quiet);
		cursor: pointer;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.menu-search-results {
		display: flex;
		flex-direction: column;
		gap: 1px;
		margin-top: 6px;
	}

	.menu-search-result {
		display: flex;
		width: 100%;
		min-height: 32px;
		align-items: baseline;
		gap: 8px;
		padding: 6px 7px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--color-muted);
		font-family: var(--font-sans);
		font-size: 12px;
		text-align: left;
		cursor: pointer;
		transition: background-color 110ms ease;
	}

	.menu-search-result:active {
		transform: none;
		background: color-mix(in oklab, var(--color-chip) 82%, transparent);
	}

	.menu-search-result:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.menu-search-number {
		flex: none;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}

	.menu-search-title {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		color: var(--color-ink);
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.menu-search-state {
		flex: none;
		color: var(--color-quiet);
		font-size: 9.5px;
	}

	@media (hover: hover) and (pointer: fine) {
		.menu-search-clear:hover {
			background: var(--color-chip);
			color: var(--color-ink);
		}

		.menu-search-result:hover {
			background: var(--color-chip);
		}
	}

	/* Compact screens reuse the Drawer shell; the body is already padded and
	   scrollable, so the popover list drops its own frame and scrolling. */
	.sheet-head {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 26px;
		padding-right: 42px;
	}

	.sheet-head .menu-title {
		font-size: 11.5px;
		letter-spacing: 0.07em;
	}

	.sheet-head .menu-count {
		font-size: 10.5px;
	}

	.sheet-clear {
		flex: none;
		margin-left: 2px;
		padding: 5px 7px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--color-brand-deep);
		font-family: inherit;
		font-size: 12px;
		font-weight: 500;
		line-height: 1.2;
		cursor: pointer;
		touch-action: manipulation;
		transition: background-color 120ms ease;
	}

	.sheet-clear:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.sheet-clear:active {
		background: var(--color-chip);
	}

	.sheet-menu {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding-bottom: max(0px, calc(env(safe-area-inset-bottom, 0px) - 10px));
	}

	.sheet-menu .menu-list,
	.sheet-menu .menu-body {
		max-height: none;
		overflow: visible;
		padding: 0;
	}

	.sheet-menu .menu-list {
		gap: 2px;
	}

	.sheet-menu .menu-option {
		min-height: 46px;
		padding: 9px 10px;
		border-radius: 9px;
	}

	.sheet-menu .option-label {
		font-size: 14px;
	}

	.sheet-menu .option-hint {
		font-size: 11px;
	}

	.sheet-menu .menu-check {
		width: 20px;
		height: 20px;
		border-radius: 5px;
	}

	.sheet-menu .menu-check-radio {
		border-radius: 50%;
	}

	.sheet-menu .menu-note {
		margin: 4px 2px 0;
		font-size: 11.5px;
		line-height: 1.5;
	}

	.sheet-menu .notes-list {
		font-size: 12.5px;
	}

	.sheet-menu .account-body {
		padding: 0;
	}

	@media (hover: hover) and (pointer: fine) {
		.rail-brand:hover .brand-title,
		.rail-repo:hover,
		.overview-notes:hover {
			color: var(--color-ink);
		}

		.rail-brand:hover .brand-title {
			text-decoration: underline;
			text-decoration-thickness: 1px;
			text-underline-offset: 3px;
		}

		.rail-repo:hover,
		.rail-item:hover:not(:disabled) {
			background: color-mix(in oklab, var(--color-chip) 72%, transparent);
			color: var(--color-ink);
		}

		.rail-item:hover:not(:disabled) .rail-icon {
			color: var(--color-ink);
		}

		.rail-item:hover:not(:disabled) .rail-trailing {
			opacity: 1;
		}

		.rail-search-clear:hover {
			background: var(--color-chip);
			color: var(--color-ink);
		}

		.rail-search-result:hover {
			background: color-mix(in oklab, var(--color-chip) 72%, transparent);
		}

		.menu-close:hover,
		.menu-reset:hover,
		.menu-option:hover {
			background: color-mix(in oklab, var(--color-chip) 72%, transparent);
			color: var(--color-ink);
		}

		.menu-option:has(.menu-check:checked):hover {
			background: color-mix(in oklab, var(--color-brand) 13%, transparent);
		}

		.sheet-clear:hover {
			background: var(--color-chip);
			color: var(--color-ink);
		}

		.menu-check:hover {
			border-color: color-mix(in oklab, var(--color-brand) 45%, var(--color-warm));
		}

		.menu-check:checked:hover {
			border-color: var(--color-brand-deep);
			background: var(--color-brand-deep);
		}
	}

	@media (pointer: coarse) {
		.rail-item {
			height: 44px;
		}

		.rail-search-field {
			height: 44px;
		}

		.rail-search .rail-search-trigger {
			height: 44px;
		}

		.rail-search-input {
			font-size: 16px;
		}

		.rail-search-clear {
			width: 44px;
			height: 44px;
			margin-right: -8px;
		}

		.rail-search-result {
			min-height: 44px;
			align-items: center;
		}

		.menu-option {
			min-height: 44px;
			padding-block: 8px;
		}

		.menu-check {
			width: 19px;
			height: 19px;
		}

		.menu-close {
			width: 34px;
			height: 34px;
		}

		.menu-close::before {
			content: '';
			position: absolute;
			inset: -5px;
		}

		.menu-reset {
			padding: 8px 6px;
			font-size: 10px;
		}

		.sheet-clear {
			position: relative;
			padding: 5px 8px;
			font-size: 12.5px;
		}

		.sheet-clear::after {
			content: '';
			position: absolute;
			inset: -10px -4px;
		}

		.account-body :global(button) {
			min-height: 44px;
			padding-inline: 14px;
		}

		.account-body :global(input[type='checkbox']) {
			width: 20px;
			height: 20px;
		}
	}

	@media (max-height: 700px) and (pointer: fine) {
		.rail-item,
		.rail-foot .rail-item {
			height: 34px;
		}

		.rail-brand {
			height: 34px;
		}

		.rail-overview {
			padding-top: 9px;
			padding-bottom: 5px;
		}

		.rail-section {
			margin-top: 10px;
			padding-top: 9px;
		}
	}

	@media (max-height: 560px) {
		.rail-main {
			overflow-x: clip;
			overscroll-behavior: contain;
			scrollbar-width: none;
		}

		.rail-main::-webkit-scrollbar {
			display: none;
		}
	}

	/* Phones and short windows: the static column becomes a top bar with a
	   collapsible control panel. */
	@media (max-width: 767px), (max-height: 540px) {
		.rail {
			top: 0;
			right: 0;
			bottom: auto;
			left: 0;
			width: auto;
			padding: max(8px, env(safe-area-inset-top, 0px)) max(10px, env(safe-area-inset-right, 0px))
				8px max(10px, env(safe-area-inset-left, 0px));
			flex-direction: row;
			flex-wrap: wrap;
			align-items: center;
			border-right: 0;
			border-bottom: 1px solid var(--color-line);
			border-radius: 0;
			background: var(--color-paper);
		}

		.rail-main,
		.rail-head {
			display: contents;
		}

		.rail-brand {
			order: 0;
			flex: none;
			height: 44px;
			padding: 0 6px;
		}

		.rail-repo {
			order: 1;
			flex: 1;
			min-width: 0;
			height: 44px;
			padding: 0 6px;
		}

		.rail-repo .rail-trailing {
			display: none;
		}

		.rail-foot {
			order: 2;
			flex-direction: row;
			margin: 0 0 0 auto;
			padding: 0;
			border: 0;
			gap: 0;
		}

		.rail-account {
			display: none;
		}

		.rail-collapse {
			display: none;
		}

		.rail-panel-toggle {
			display: flex;
			justify-content: center;
			width: 44px;
			height: 44px;
			padding: 0;
		}

		.rail-panel-toggle .rail-icon {
			width: 20px;
			height: 20px;
		}

		.rail-sections {
			order: 3;
			display: grid;
			flex: 0 0 100%;
			grid-template-rows: 0fr;
			width: 100%;
			transition: grid-template-rows 190ms var(--rail-ease);
		}

		.rail.is-panel-open .rail-sections {
			grid-template-rows: 1fr;
			transition-duration: 240ms;
		}

		.rail-sections-inner {
			min-height: 0;
			max-height: min(68dvh, 520px);
			overflow-x: hidden;
			overflow-y: auto;
			overscroll-behavior: contain;
			padding: 2px 2px 8px;
			scrollbar-width: thin;
			scrollbar-color: var(--color-warm) transparent;
		}

		.rail-overview {
			margin-top: 4px;
			padding-top: 10px;
		}

		.rail-search-results {
			position: static;
			margin-top: 4px;
			max-height: 220px;
		}

		.rail-mobile-extras {
			display: flex;
			margin-top: 10px;
			padding-top: 6px;
			border-top: 1px solid var(--color-line);
		}

		.rail-mobile-extras .rail-item {
			height: 40px;
		}

		.rail-section {
			margin-top: 10px;
		}
	}

	@media (prefers-contrast: more) {
		.rail,
		.rail-search-results {
			border-color: var(--color-muted);
		}

		.rail-menu {
			border-color: var(--color-brand-deep);
		}

		.rail-label {
			color: var(--color-ink);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.rail,
		.rail-item,
		.rail-icon,
		.rail-trailing,
		.rail-switch,
		.rail-switch > span,
		.rail-dot,
		.rail-search-field,
		.rail-search-result,
		.rail-search-trigger,
		.rail-section,
		.rail-sections,
		.rail-overview-wrap,
		.rail-overview,
		.rail-notes,
		.brand-title,
		.repo-name,
		.rail-label,
		.rail-value,
		.menu-option,
		.menu-close,
		.menu-reset,
		.menu-check,
		.menu-check::after,
		.sheet-clear,
		.overview-notes {
			transition-duration: 0ms;
		}

		.menu-close:active,
		.menu-reset:active {
			transform: none;
		}

		.rail-search .rail-search-trigger,
		.rail-search-field,
		.rail-overview,
		:global(html.rail-collapsed) .rail-search-field,
		:global(html.rail-collapsed) .rail-overview {
			transition-delay: 0ms;
		}

		.rail.is-panel-open .rail-sections {
			transition-duration: 0ms;
		}
	}

	/* ------------------------------------------------------------------ */
	/* Dark workspace rail                                                 */
	/* Premium, quiet, and permanently open beside the board.              */
	/* ------------------------------------------------------------------ */

	.rail {
		border-right-color: rgb(255 253 250 / 0.09);
		background: #0b0b0b;
		color: var(--color-paper);
		color-scheme: dark;
	}

	.rail-main,
	.rail-sections-inner {
		scrollbar-color: rgb(255 253 250 / 0.2) transparent;
	}

	.brand-mark img {
		filter: brightness(0) invert(1);
	}

	.brand-title,
	.rail-label {
		color: var(--color-paper);
	}

	.rail-repo {
		color: #8f8f8f;
	}

	.rail-icon,
	.rail-repo .rail-icon {
		color: #8f8f8f;
	}

	.rail-value {
		color: #8f8f8f;
	}

	.rail-trailing {
		color: #6e6e6e;
		opacity: 0.8;
	}

	.rail-overview {
		border-top-color: rgb(255 253 250 / 0.09);
	}

	.overview-stat dt {
		color: #8f8f8f;
	}

	.overview-stat dd {
		color: var(--color-paper);
	}

	.rail .overview-notes {
		color: #8f8f8f;
	}

	.rail .overview-notes.is-warning {
		color: #ff9d7e;
	}

	.rail-search-field {
		border-color: transparent;
		background: rgb(255 253 250 / 0.06);
	}

	.rail-search-field:focus-within {
		border-color: rgb(169 183 255 / 0.55);
		background: rgb(255 253 250 / 0.09);
		box-shadow: 0 0 0 3px rgb(71 91 255 / 0.22);
	}

	.rail-search-icon,
	.rail-search-clear {
		color: #8f8f8f;
	}

	.rail-search-input {
		color: var(--color-paper);
	}

	.rail-search-input::placeholder {
		color: #8f8f8f;
	}

	.rail-section {
		border-top-color: rgb(255 253 250 / 0.09);
		color: #8f8f8f;
	}

	.rail-item {
		color: #b8b8b8;
	}

	.rail-item.is-busy .rail-icon {
		color: #b9c3ff;
	}

	.rail-item.is-open {
		background: rgb(255 253 250 / 0.08);
		color: var(--color-paper);
	}

	.rail-item.is-open .rail-icon {
		color: #b9c3ff;
	}

	.rail-item:focus-visible,
	.rail-brand:focus-visible,
	.rail-repo:focus-visible {
		outline-color: #aab5ff;
	}

	.rail-brand:focus-visible,
	.rail-repo:focus-visible {
		border-radius: 6px;
		outline: 2px solid #aab5ff;
		outline-offset: 2px;
	}

	.rail-dot {
		box-shadow: 0 0 0 2px #0b0b0b;
	}

	.rail-switch {
		background: rgb(255 253 250 / 0.14);
		box-shadow: inset 0 0 0 1px rgb(255 253 250 / 0.16);
	}

	.rail-switch > span {
		background: var(--color-paper);
	}

	.rail-actions {
		border-top-color: rgb(255 253 250 / 0.09);
	}

	.rail-foot {
		border-top-color: rgb(255 253 250 / 0.09);
	}

	.rail-avatar {
		background: #242424;
		box-shadow: 0 0 0 1px rgb(255 253 250 / 0.18);
	}

	@media (hover: hover) and (pointer: fine) {
		.rail-repo:hover {
			background: rgb(255 253 250 / 0.06);
			color: var(--color-paper);
		}

		.rail-repo:hover .rail-icon {
			color: var(--color-paper);
		}

		.rail-brand:hover .brand-title {
			color: var(--color-paper);
		}

		.rail-item:hover:not(:disabled) {
			background: rgb(255 253 250 / 0.06);
			color: var(--color-paper);
		}

		.rail-item:hover:not(:disabled) .rail-icon {
			color: var(--color-paper);
		}

		.rail-item:hover:not(:disabled) .rail-trailing {
			color: #bdbdbd;
			opacity: 1;
		}

		.rail .overview-notes:hover {
			background: transparent;
			color: var(--color-paper);
		}

		.rail-search-clear:hover {
			background: rgb(255 253 250 / 0.1);
			color: var(--color-paper);
		}

		.rail-panel-toggle:hover:not(:disabled) {
			background: var(--color-brand-deep);
			color: var(--color-paper);
		}

		.rail-panel-toggle:hover:not(:disabled) .rail-icon {
			color: var(--color-paper);
		}
	}

	@media (max-width: 767px), (max-height: 540px) {
		.rail {
			border-bottom-color: rgb(255 253 250 / 0.09);
			background: #0b0b0b;
		}

		.rail-mobile-extras {
			border-top-color: rgb(255 253 250 / 0.09);
		}

		.rail-panel-toggle {
			border-radius: 8px;
			background: var(--color-brand-strong);
			color: var(--color-paper);
		}

		.rail-panel-toggle:active {
			background: var(--color-brand-deep);
		}

		.rail-panel-toggle .rail-icon {
			color: var(--color-paper);
		}

		.rail-panel-toggle .rail-dot {
			background: var(--color-paper);
			box-shadow: none;
		}
	}

	/* ------------------------------------------------------------------ */
	/* Collapsed workspace rail                                            */
	/* A 64px icon strip, or 56px in the split view. Every control keeps   */
	/* its hit target and menu; only the copy goes away.                   */
	/* ------------------------------------------------------------------ */

	@media (min-width: 768px) and (min-height: 541px) {
		:global(html.rail-collapsed[data-workspace-layout='split']) .rail {
			border-right-color: transparent;
		}

		:global(html.rail-collapsed[data-workspace-layout='split']) .rail-main {
			padding-right: 6px;
			padding-left: 6px;
		}

		:global(html.rail-collapsed) .rail-head {
			padding-bottom: 6px;
		}

		:global(html.rail-collapsed) .rail-brand,
		:global(html.rail-collapsed) .rail-repo {
			padding-right: 0;
			padding-left: 12px;
		}

		:global(html.rail-collapsed) .rail-brand {
			height: 40px;
		}

		:global(html.rail-collapsed) .rail-repo {
			height: 36px;
		}

		:global(html.rail-collapsed) .brand-title,
		:global(html.rail-collapsed) .repo-name,
		:global(html.rail-collapsed) .rail-section,
		:global(html.rail-collapsed) .rail-label,
		:global(html.rail-collapsed) .rail-value,
		:global(html.rail-collapsed) .rail-trailing,
		:global(html.rail-collapsed) .rail-switch {
			display: none;
		}

		:global(html.rail-collapsed) .rail-overview-wrap {
			grid-template-rows: 0fr;
		}

		:global(html.rail-collapsed) .rail-overview {
			padding-top: 0;
			padding-bottom: 0;
			border-top-width: 0;
			opacity: 0;
			visibility: hidden;
			transition:
				opacity 110ms var(--rail-out),
				visibility 0s linear 110ms;
		}

		:global(html.rail-collapsed) .brand-title,
		:global(html.rail-collapsed) .repo-name,
		:global(html.rail-collapsed) .rail-section,
		:global(html.rail-collapsed) .rail-label,
		:global(html.rail-collapsed) .rail-value,
		:global(html.rail-collapsed) .rail-trailing,
		:global(html.rail-collapsed) .rail-switch {
			opacity: 0;
			transform: translateX(-4px);
		}

		:global(html.rail-collapsed) .rail-search .rail-search-trigger {
			opacity: 1;
			visibility: visible;
			pointer-events: auto;
			transition:
				opacity 110ms var(--rail-out),
				visibility 0s linear 0s,
				background-color 130ms ease,
				color 130ms ease;
		}

		:global(html.rail-collapsed) .rail-search-field {
			opacity: 0;
			visibility: hidden;
			pointer-events: none;
			transition:
				opacity 110ms var(--rail-out),
				visibility 0s linear 110ms;
		}

		:global(html.rail-collapsed) .rail-item {
			padding-right: 0;
			padding-left: 12px;
		}

		:global(html.rail-collapsed) .rail-account {
			padding-left: 10px;
		}

		:global(html.rail-collapsed) .rail-icon {
			width: 20px;
			height: 20px;
		}

		:global(html.rail-collapsed) .rail-account .rail-icon {
			width: 24px;
			height: 24px;
		}

		:global(html.rail-collapsed) .rail-group {
			margin-top: 8px;
			padding-top: 8px;
			border-top: 1px solid rgb(255 253 250 / 0.09);
		}

		:global(html.rail-collapsed) .rail-actions {
			margin-right: 0;
			margin-left: 0;
			padding-right: 0;
			padding-left: 0;
		}

		:global(html.rail-collapsed) .rail-actions .rail-notes {
			display: flex;
			opacity: 1;
		}

		:global(html.rail-collapsed) .rail-notes.is-warning .rail-icon {
			color: #ff9d7e;
		}

		:global(html.rail-collapsed) .rail-avatar {
			width: 24px;
			height: 24px;
		}
	}

	/* The notes shortcut enters only when collapsed; the collapsed rule above
	   outranks the shared starting style, so give it a matching entry state. */
	@starting-style {
		:global(html.rail-collapsed) .rail-actions .rail-notes {
			opacity: 0;
			transform: translateX(-4px);
		}
	}

	/* The collapsed state sets its own transition shorthands; give reduced
	   motion the last word for every crossfade it introduces. */
	@media (prefers-reduced-motion: reduce) {
		.rail-overview,
		.rail-actions .rail-notes,
		.rail-search .rail-search-trigger,
		:global(html.rail-collapsed) .rail-search .rail-search-trigger,
		:global(html.rail-collapsed) .rail-search-field,
		:global(html.rail-collapsed) .rail-overview {
			transition-duration: 0ms;
			transition-delay: 0ms;
		}
	}
</style>
