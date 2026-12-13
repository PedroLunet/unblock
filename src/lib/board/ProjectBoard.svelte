<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { flip } from 'svelte/animate';
	import { cubicOut } from 'svelte/easing';
	import { MediaQuery, SvelteSet } from 'svelte/reactivity';
	import { fade, fly } from 'svelte/transition';
	import { resolve } from '$app/paths';
	import { groupFieldForView, uniqueIterations, primaryIteration } from '#lib/github';
	import type {
		IssueRecord,
		ProjectBoard,
		ProjectField,
		ProjectFieldOption,
		ProjectItemRecord,
		ProjectSummary,
		ProjectView
	} from '#lib/github';
	import { Issue } from 'loadsv';
	import Icon from '#lib/ui/Icon.svelte';
	import { columnCarousel } from './column-carousel';
	import CreateIssueDialog from './CreateIssueDialog.svelte';
	import IssueCard from './IssueCard.svelte';
	import LoadingState from './LoadingState.svelte';
	import ProjectRoadmap from './ProjectRoadmap.svelte';
	import ProjectTable from './ProjectTable.svelte';

	interface Props {
		owner: string;
		repo: string;
		projects: ProjectSummary[];
		board: ProjectBoard | null;
		selectedProjectId: string;
		/** Selected tab, which may differ while a new view is loading. */
		activeViewNumber: number | null;
		loading: boolean;
		refreshing: boolean;
		/** A saved board is on screen while the network copy is revalidated. */
		revalidating: boolean;
		progress: string;
		error: string | null;
		configured: boolean;
		signedIn: boolean;
		/** The session request is still in flight; don't flash the sign-in card. */
		sessionLoading: boolean;
		canReadProjects: boolean;
		canWriteProjects: boolean;
		canCreateIssues: boolean;
		authNext: string;
		/** Board items merged with the richer repository issue records. */
		issues: IssueRecord[];
		/** Every loaded repository issue (for the "add existing" search). */
		allIssues: IssueRecord[];
		/** The issue in focus on the graph; the board mirrors that selection. */
		focusedIssueNumber?: number | null;
		onprojectchange: (projectId: string) => void;
		onviewchange: (viewNumber: number) => void;
		/** Warm a tab on hover/focus so selecting it is a cache hit. */
		onprefetchview: (viewNumber: number) => void | Promise<void>;
		onreorderviews: (order: number[]) => void;
		onretry: () => void;
		onrefresh: () => void;
		onissueselect: (issueNumber: number) => void;
		onmove: (
			item: ProjectItemRecord,
			field: ProjectField,
			option: ProjectFieldOption | null
		) => Promise<void>;
		oncreate: (input: { title: string; body: string; optionId: string | null }) => Promise<void>;
		onadd: (issueNumber: number, optionId: string | null) => Promise<void>;
	}

	let {
		owner,
		repo,
		projects,
		board,
		selectedProjectId,
		activeViewNumber,
		loading,
		refreshing,
		revalidating,
		progress,
		error,
		configured,
		signedIn,
		sessionLoading,
		canReadProjects,
		canWriteProjects,
		canCreateIssues,
		authNext,
		issues,
		allIssues,
		focusedIssueNumber = null,
		onprojectchange,
		onviewchange,
		onprefetchview,
		onreorderviews,
		onretry,
		onrefresh,
		onissueselect,
		onmove,
		oncreate,
		onadd
	}: Props = $props();

	const OPTION_COLOR: Record<string, string> = {
		GRAY: '#8b949e',
		BLUE: '#6172ff',
		GREEN: '#078657',
		YELLOW: '#c69009',
		ORANGE: '#c2410c',
		RED: '#d92d30',
		PINK: '#d64b8a',
		PURPLE: '#8250df'
	};

	interface Column {
		key: string;
		name: string;
		color: string;
		option: ProjectFieldOption | null;
		items: ProjectItemRecord[];
	}

	interface CardPointer {
		item: ProjectItemRecord;
		issue: IssueRecord;
		pointerId: number;
		pointerType: string;
		startX: number;
		startY: number;
		grabX: number;
		grabY: number;
		originX: number;
		originY: number;
		/** Where the ghost paints on its first frame: under the pointer, not the grab point. */
		liftX: number;
		liftY: number;
		width: number;
	}

	interface TabPointer {
		view: ProjectView;
		pointerId: number;
		startX: number;
		startY: number;
		grabX: number;
		grabY: number;
		originX: number;
		originY: number;
		liftX: number;
		liftY: number;
		width: number;
		height: number;
	}

	type TabItem = { kind: 'view'; key: string; view: ProjectView } | { kind: 'gap'; key: 'tab-gap' };

	let suppressClick = false;
	let suppressClickTimer: number | null = null;
	let dragOverKey = $state<string | null>(null);
	let movingItemId = $state<string | null>(null);
	let arrivingItemId = $state<string | null>(null);
	let arrivalTimer: number | null = null;
	let moveError = $state<string | null>(null);
	let dialogOpen = $state(false);
	let dialogOptionId = $state<string | null>(null);
	let dialogColumnName = $state('');
	const motion = new MediaQuery('(prefers-reduced-motion: reduce)', false);

	let columnsEl = $state<HTMLElement | null>(null);
	let cardGhostEl = $state<HTMLElement | null>(null);
	let cardDrag = $state<CardPointer | null>(null);
	let cardPending: CardPointer | null = null;
	let cardScrollTimer: number | null = null;
	let ghostClearTimer: number | null = null;
	let lastCardPoint = { x: 0, y: 0 };

	let tabsEl = $state<HTMLElement | null>(null);
	let tabGhostEl = $state<HTMLElement | null>(null);
	let tabDrag = $state<TabPointer | null>(null);
	let tabPending: TabPointer | null = null;
	/** Insertion slot for the dragged tab; null until the pointer leaves the source. */
	let tabInsertIndex = $state<number | null>(null);
	/** Final order held while the ghost flies into its landing slot. */
	let tabLandingOrder = $state<number[] | null>(null);
	let suppressTabClick = false;
	let suppressTabClickTimer: number | null = null;
	let tabScrollTimer: number | null = null;
	let tabClearTimer: number | null = null;
	let lastTabX = 0;
	let viewPrefetchTimer: number | null = null;
	/** Views already warmed (or being warmed) by hovering/focusing a tab. */
	const prefetchedViews = new SvelteSet<number>();

	let tabIndicatorX = $state(0);
	let tabIndicatorWidth = $state(0);
	let tabIndicatorReady = $state(false);

	let activeView = $derived(board?.activeView ?? null);
	let selectedViewNumber = $derived(activeViewNumber ?? activeView?.number ?? null);
	/**
	 * The strip's rendered items. A live drag drops the grabbed view and opens
	 * one full-width slot where it will land; the landing order keeps the full
	 * set (with the returning tab hidden) until the ghost settles.
	 */
	let tabItems = $derived.by((): TabItem[] => {
		const views = board?.views ?? [];
		if (tabLandingOrder) {
			const byNumber = new Map(views.map((view) => [view.number, view]));
			const ordered = tabLandingOrder
				.map((number) => byNumber.get(number))
				.filter((view): view is ProjectView => view !== undefined);
			for (const view of views) {
				if (!ordered.some((entry) => entry.number === view.number)) ordered.push(view);
			}
			return ordered.map((view) => ({ kind: 'view', key: `view-${view.id}`, view }));
		}
		const dragged = tabDrag?.view.number ?? null;
		if (dragged !== null) {
			const remaining = views.filter((view) => view.number !== dragged);
			const items: TabItem[] = [];
			for (const [index, view] of remaining.entries()) {
				if (tabInsertIndex === index) items.push({ kind: 'gap', key: 'tab-gap' });
				items.push({ kind: 'view', key: `view-${view.id}`, view });
			}
			if (tabInsertIndex === remaining.length) items.push({ kind: 'gap', key: 'tab-gap' });
			return items;
		}
		return views.map((view) => ({ kind: 'view', key: `view-${view.id}`, view }));
	});
	let boardRoot = $state<HTMLElement | null>(null);
	// The board sizes its chrome to its own pane, not the window. A
	// ResizeObserver drives these classes instead of CSS container queries:
	// WebKit recalculates every descendant's styles on each container width
	// change, which made dragging the split gutter crawl on large boards.
	let chromeTight = $state(false);
	let chromeCondensed = $state(false);
	let chromeNarrow = $state(false);
	let lastTight = false;
	let lastCondensed = false;
	let lastNarrow = false;
	/** Selection plus active view: both changes should bring the card back. */
	let revealKey = $derived(`${focusedIssueNumber ?? ''}:${board?.activeView.number ?? ''}`);
	let lastRevealKey = '';

	$effect(() => {
		const root = boardRoot;
		if (!root || typeof ResizeObserver === 'undefined') return;
		const apply = (width: number): void => {
			const tight = width <= 700;
			const condensed = width <= 1180;
			const narrow = width <= 480;
			if (tight !== lastTight) {
				lastTight = tight;
				chromeTight = tight;
			}
			if (condensed !== lastCondensed) {
				lastCondensed = condensed;
				chromeCondensed = condensed;
			}
			if (narrow !== lastNarrow) {
				lastNarrow = narrow;
				chromeNarrow = narrow;
			}
		};
		const width = root.clientWidth;
		if (width > 0) apply(width);
		const observer = new ResizeObserver((entries) => {
			const width = entries[0]?.contentRect.width ?? 0;
			if (width > 0) apply(width);
		});
		observer.observe(root);
		return () => observer.disconnect();
	});

	$effect(() => {
		const key = revealKey;
		const number = focusedIssueNumber;
		if (number === null || key === lastRevealKey) return;
		lastRevealKey = key;
		void tick().then(() => revealIssue(number));
	});

	/** Bring a graph-focused issue into view inside whichever layout is open. */
	function revealIssue(number: number): void {
		const root = boardRoot;
		if (!root) return;
		const target = root.querySelector<HTMLElement>(`[data-issue-number="${number}"]`);
		if (!target) return;
		const inColumn = target.closest<HTMLElement>('.board-column') !== null;
		target.scrollIntoView({
			block: 'nearest',
			// A board column should arrive front-and-centre in the carousel.
			inline: inColumn ? 'center' : 'nearest',
			behavior: motion.current ? 'auto' : 'smooth'
		});
	}
	let isViewSwitching = $derived(
		!!board && activeViewNumber !== null && activeViewNumber !== board.activeView.number
	);
	let liveStatus = $derived.by(() => {
		if (movingItemId) return 'Moving card on GitHub…';
		if (isViewSwitching) {
			const name = board?.views.find((view) => view.number === selectedViewNumber)?.name ?? 'view';
			return `Loading ${name}…`;
		}
		if (revalidating) return 'Updating this view from GitHub…';
		if (refreshing) return 'Refreshing the project from GitHub…';
		return '';
	});
	let hiddenItems = $derived(
		board ? board.skippedDrafts + board.skippedPullRequests + board.skippedRedacted : 0
	);
	let hiddenCopy = $derived.by(() => {
		const source = board;
		if (!source) return '';
		const parts: string[] = [];
		if (source.skippedDrafts > 0) {
			parts.push(
				`${source.skippedDrafts} draft ${source.skippedDrafts === 1 ? 'item is' : 'items are'} not shown`
			);
		}
		if (source.skippedPullRequests > 0) {
			parts.push(
				`${source.skippedPullRequests} pull ${source.skippedPullRequests === 1 ? 'request is' : 'requests are'} not shown`
			);
		}
		if (source.skippedRedacted > 0) {
			parts.push(
				`${source.skippedRedacted} redacted ${source.skippedRedacted === 1 ? 'item is' : 'items are'} not shown`
			);
		}
		return parts.length > 0 ? `${parts.join('. ')}. Only issues can be edited from unblock.` : '';
	});
	let groupField = $derived(board ? groupFieldForView(board.fields, activeView) : null);
	let issueLookup = $derived.by(() => {
		const map: Record<number, IssueRecord> = {};
		for (const issue of [...allIssues, ...issues]) map[issue.number] = issue;
		return map;
	});
	let items = $derived((board?.items ?? []).filter((item) => item.issue !== null));
	let focusedInView = $derived(
		focusedIssueNumber === null || items.some((item) => item.issue?.number === focusedIssueNumber)
	);
	let columns = $derived.by((): Column[] => {
		if (!board || !groupField) return [];
		const known = new Set(groupField.options.map((option) => option.id));
		const columns: Column[] = groupField.options.map((option) => ({
			key: option.id,
			name: option.name,
			color: OPTION_COLOR[option.color] ?? OPTION_COLOR.GRAY,
			option,
			items: []
		}));
		const none: Column = {
			key: 'none',
			name: `No ${groupField.name.toLowerCase()}`,
			color: OPTION_COLOR.GRAY,
			option: null,
			items: []
		};
		for (const item of items) {
			const optionId = item.fields[groupField.id]?.optionId;
			const column =
				optionId && known.has(optionId) ? columns.find((entry) => entry.key === optionId) : none;
			column?.items.push(item);
		}
		return [...columns, none];
	});
	let visibleCount = $derived(items.length);
	let issueTotal = $derived(
		board
			? Math.max(
					0,
					board.totalItems - board.skippedDrafts - board.skippedPullRequests - board.skippedRedacted
				)
			: 0
	);

	function measureTabIndicator(): void {
		const strip = tabsEl;
		if (!strip) {
			tabIndicatorReady = false;
			return;
		}
		const active = strip.querySelector<HTMLElement>('.view-tab.is-active');
		if (!active) {
			tabIndicatorReady = false;
			return;
		}
		tabIndicatorX = active.offsetLeft;
		tabIndicatorWidth = active.offsetWidth;
		tabIndicatorReady = true;
	}

	// The raised paper thumb is one element that slides between tabs instead of
	// switching on per tab, so a view change reads as one motion.
	$effect(() => {
		const strip = tabsEl;
		const active = selectedViewNumber;
		const signature = tabItems.map((item) => item.key).join('|');
		if (!strip || active === null || signature === '') {
			tabIndicatorReady = false;
			return;
		}
		// Effects run after the DOM update, so the active class and layout are
		// already in place; measuring directly avoids an uncancellable microtask.
		measureTabIndicator();
	});

	$effect(() => {
		if (!tabsEl || typeof window === 'undefined') return;
		const onResize = (): void => measureTabIndicator();
		window.addEventListener('resize', onResize);
		void document.fonts?.ready.then(onResize);
		return () => window.removeEventListener('resize', onResize);
	});

	// View numbers restart per project; a warm-up done for project A must not
	// suppress warming the same tab number in project B.
	let prefetchedBoardId: string | null = null;
	$effect(() => {
		const id = board?.id ?? null;
		if (id === prefetchedBoardId) return;
		prefetchedBoardId = id;
		prefetchedViews.clear();
	});

	function issueFor(item: ProjectItemRecord): IssueRecord {
		if (!item.issue) {
			throw new Error('Project item has no issue');
		}
		return issueLookup[item.issue.number] ?? item.issue;
	}

	function openBlockers(issue: IssueRecord): number {
		return issue.blockedBy.filter((ref) => issueLookup[ref.number]?.state === 'open').length;
	}

	function resolvedBlockers(issue: IssueRecord): number {
		return issue.blockedBy.filter((ref) => issueLookup[ref.number]?.state === 'closed').length;
	}

	function iterationInfo(issue: IssueRecord) {
		const unique = uniqueIterations(issue.iterations);
		return {
			iteration: primaryIteration(issue.iterations),
			count: unique.length,
			show: true
		};
	}

	function openIssue(issue: IssueRecord): void {
		if (cardDrag || suppressClick) return;
		onissueselect(issue.number);
	}

	function handleCardKeydown(event: KeyboardEvent, issue: IssueRecord): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		openIssue(issue);
	}

	/* --- card drag: pointer tracks 1:1, release flies into the column --- */

	function startCardPointer(event: PointerEvent, item: ProjectItemRecord): void {
		if (!canWriteProjects || movingItemId !== null) return;
		if (cardDrag || cardPending || tabDrag || tabPending) return;
		// Touch swipes pan the board; touch users move cards through the drawer,
		// so a scroll can never change a column by accident.
		if (event.pointerType === 'touch') return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		const issue = issueFor(item);
		const card = event.currentTarget as HTMLElement;
		const rect = card.getBoundingClientRect();
		cardPending = {
			item,
			issue,
			pointerId: event.pointerId,
			pointerType: event.pointerType,
			startX: event.clientX,
			startY: event.clientY,
			grabX: event.clientX - rect.left,
			grabY: event.clientY - rect.top,
			originX: rect.left,
			originY: rect.top,
			liftX: rect.left,
			liftY: rect.top,
			width: rect.width
		};
		cleanupCardListeners();
		window.addEventListener('pointermove', onCardPointerMove, { passive: false });
		window.addEventListener('pointerup', onCardPointerUp);
		window.addEventListener('pointercancel', onCardPointerCancel);
	}

	function autoScrollBoard(clientX: number, clientY: number, columnEl: HTMLElement | null): void {
		const strip = columnsEl;
		if (strip) {
			const rect = strip.getBoundingClientRect();
			if (clientX < rect.left + 54) strip.scrollLeft -= 16;
			else if (clientX > rect.right - 54) strip.scrollLeft += 16;
		}
		const scroller = columnEl?.querySelector<HTMLElement>('.column-cards');
		if (scroller) {
			const rect = scroller.getBoundingClientRect();
			if (clientY < rect.top + 42) scroller.scrollTop -= 12;
			else if (clientY > rect.bottom - 42) scroller.scrollTop += 12;
		}
	}

	function onCardPointerMove(event: PointerEvent): void {
		const pending = cardPending;
		if (!pending || event.pointerId !== pending.pointerId) return;
		lastCardPoint = { x: event.clientX, y: event.clientY };
		if (!cardDrag) {
			const dx = event.clientX - pending.startX;
			const dy = event.clientY - pending.startY;
			if (Math.hypot(dx, dy) < 7) return;
			// A near-vertical pen stroke should scroll, not pick the card up.
			if (pending.pointerType !== 'mouse' && Math.abs(dx) < Math.abs(dy) * 1.15) return;
			cardDrag = {
				...pending,
				liftX: event.clientX - pending.grabX,
				liftY: event.clientY - pending.grabY
			};
			dragOverKey = null;
			moveError = null;
			document.documentElement.classList.add('card-dragging');
			startCardAutoScroll();
		}
		event.preventDefault();
		if (cardGhostEl && cardDrag) {
			cardGhostEl.style.transform = `translate3d(${event.clientX - cardDrag.grabX}px, ${event.clientY - cardDrag.grabY}px, 0) scale(1.015)`;
		}
		const columnEl = document
			.elementFromPoint(event.clientX, event.clientY)
			?.closest<HTMLElement>('[data-column-key]');
		const key = columnEl?.getAttribute('data-column-key') ?? null;
		if (key !== dragOverKey) dragOverKey = key;
		autoScrollBoard(event.clientX, event.clientY, columnEl ?? null);
	}

	function startCardAutoScroll(): void {
		if (cardScrollTimer !== null) return;
		cardScrollTimer = window.setInterval(() => {
			if (!cardDrag || !cardPending) return;
			const columnEl = document
				.elementFromPoint(lastCardPoint.x, lastCardPoint.y)
				?.closest<HTMLElement>('[data-column-key]');
			const key = columnEl?.getAttribute('data-column-key') ?? null;
			if (key !== dragOverKey) dragOverKey = key;
			autoScrollBoard(lastCardPoint.x, lastCardPoint.y, columnEl ?? null);
		}, 16);
	}

	async function flyCardGhost(drag: CardPointer, target: Column | null): Promise<void> {
		const ghost = cardGhostEl;
		let destination = `translate3d(${drag.originX}px, ${drag.originY}px, 0) scale(1)`;
		if (target && columnsEl) {
			// The parent updates the board before GitHub answers, so after a tick
			// the landed card exists. Flying to that exact slot makes the ghost
			// dissolve into the card instead of dropping at the column top.
			await tick();
			const landed = Array.from(columnsEl.querySelectorAll<HTMLElement>('[data-item-id]')).find(
				(element) => element.dataset.itemId === drag.item.id
			);
			let landedRect = landed?.getBoundingClientRect();
			if (landed && landedRect) {
				// A long column can put the landed card below the fold. Reveal it
				// first so the ghost never flies over the column chrome.
				const scroller = landed.closest<HTMLElement>('.column-cards');
				const scrollerRect = scroller?.getBoundingClientRect();
				if (scroller && scrollerRect) {
					const top = scrollerRect.top + 6;
					if (landedRect.top < top || landedRect.bottom > scrollerRect.bottom - 6) {
						scroller.scrollTop += landedRect.top - top;
						landedRect = landed.getBoundingClientRect();
					}
				}
			}
			if (landedRect) {
				destination = `translate3d(${landedRect.left}px, ${landedRect.top}px, 0) scale(1)`;
			} else {
				const columnEl = Array.from(
					columnsEl.querySelectorAll<HTMLElement>('[data-column-key]')
				).find((element) => element.dataset.columnKey === target.key);
				const scroller = columnEl?.querySelector<HTMLElement>('.column-cards');
				if (scroller) {
					const rect = scroller.getBoundingClientRect();
					const x = rect.left + Math.max(0, (rect.width - drag.width) / 2);
					const y = rect.top + 12;
					destination = `translate3d(${x}px, ${y}px, 0) scale(0.98)`;
				}
			}
		}
		if (!ghost || motion.current) {
			if (cardDrag === drag) {
				cardDrag = null;
				document.documentElement.classList.remove('card-dragging');
			}
			return;
		}
		const current =
			ghost.style.transform || `translate3d(${drag.liftX}px, ${drag.liftY}px, 0) scale(1.015)`;
		const clear = (): void => {
			if (cardDrag === drag) {
				cardDrag = null;
				// Keep snapping off until the ghost has landed, otherwise the
				// board can snap away from the card while it is still flying.
				document.documentElement.classList.remove('card-dragging');
			}
		};
		if (typeof ghost.animate === 'function') {
			const animation = ghost.animate(
				[
					{ transform: current, opacity: 1 },
					{ transform: destination, opacity: 0 }
				],
				{ duration: 180, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'forwards' }
			);
			animation.onfinish = clear;
			if (ghostClearTimer !== null) window.clearTimeout(ghostClearTimer);
			ghostClearTimer = window.setTimeout(() => {
				ghostClearTimer = null;
				clear();
			}, 220);
		} else {
			clear();
		}
	}

	function finishCardPointer(event: PointerEvent): void {
		const pending = cardPending;
		if (!pending || event.pointerId !== pending.pointerId) return;
		const drag = cardDrag;
		const targetKey = dragOverKey;
		cleanupCardListeners();
		cardPending = null;
		dragOverKey = null;
		if (!drag) return;
		event.preventDefault();
		suppressClick = true;
		if (suppressClickTimer !== null) window.clearTimeout(suppressClickTimer);
		suppressClickTimer = window.setTimeout(() => {
			suppressClickTimer = null;
			suppressClick = false;
		}, 260);
		const target = targetKey ? (columns.find((column) => column.key === targetKey) ?? null) : null;
		let moving = false;
		if (target && groupField) {
			const current = drag.item.fields[groupField.id]?.optionId ?? null;
			if (current !== (target.option?.id ?? null)) {
				moving = true;
				void moveItem(drag.item, target.option);
			}
		}
		void flyCardGhost(drag, moving ? target : null);
	}

	function cancelCardPointer(event: PointerEvent): void {
		if (cardPending && event.pointerId !== cardPending.pointerId) return;
		cleanupCardListeners();
		document.documentElement.classList.remove('card-dragging');
		cardPending = null;
		cardDrag = null;
		dragOverKey = null;
	}

	function cleanupCardListeners(): void {
		window.removeEventListener('pointermove', onCardPointerMove);
		window.removeEventListener('pointerup', onCardPointerUp);
		window.removeEventListener('pointercancel', onCardPointerCancel);
		if (cardScrollTimer !== null) {
			window.clearInterval(cardScrollTimer);
			cardScrollTimer = null;
		}
	}

	function onCardPointerUp(event: PointerEvent): void {
		finishCardPointer(event);
	}

	function onCardPointerCancel(event: PointerEvent): void {
		cancelCardPointer(event);
	}

	/* --- view tabs: drag to reorder, persisted locally ---
	 * A drag lifts the grabbed tab out of the strip (the rest flip closed with a
	 * snappy spring), opens the dragged tab's full-width landing slot between
	 * the nearest remaining tabs, and flies the floating ghost into that slot on
	 * release. The slot and the pre-gap filler both hold the dragged tab's width,
	 * so the trailing plus never moves. */

	/** Lightly underdamped spring: snappy start, ~6% overshoot, settles fast. */
	function springEase(t: number): number {
		const zeta = 0.66;
		const omega = 30;
		const damped = omega * Math.sqrt(1 - zeta * zeta);
		return (
			1 -
			Math.exp(-zeta * omega * t) *
				(Math.cos(damped * t) + ((zeta * omega) / damped) * Math.sin(damped * t))
		);
	}

	function tabFlipDuration(distance: number): number {
		// The spring belongs to a pointer drag. Keyboard reorders and parent
		// reorders should land instantly.
		if (motion.current || !tabDrag) return 0;
		return Math.min(240, 120 + distance * 0.75);
	}

	function startTabPointer(event: PointerEvent, view: ProjectView): void {
		if (tabDrag || tabPending || cardDrag || cardPending) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		tabInsertIndex = null;
		tabLandingOrder = null;
		const tab = event.currentTarget as HTMLElement;
		const rect = tab.getBoundingClientRect();
		tabPending = {
			view,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			grabX: event.clientX - rect.left,
			grabY: event.clientY - rect.top,
			originX: rect.left,
			originY: rect.top,
			liftX: rect.left,
			liftY: rect.top,
			// Layout size, not the pressed/scaled rect: a `:active` transform
			// must not make the floating ghost a pixel narrower than its tab.
			width: tab.offsetWidth,
			height: tab.offsetHeight
		};
		cleanupTabListeners();
		window.addEventListener('pointermove', onTabPointerMove, { passive: false });
		window.addEventListener('pointerup', onTabPointerUp);
		window.addEventListener('pointercancel', onTabPointerCancel);
	}

	function updateTabInsert(clientX: number): void {
		const drag = tabDrag;
		const strip = tabsEl;
		if (!drag || !strip) return;
		// Do not open the insertion slot until the pointer has clearly left the source.
		if (tabInsertIndex === null && Math.abs(clientX - drag.startX) < 10) return;
		const tabs = Array.from(strip.querySelectorAll<HTMLElement>('[data-view-tab]'));
		const shift = tabInsertIndex === null ? 0 : drag.width + 2;
		let insert = tabs.length;
		for (let index = 0; index < tabs.length; index++) {
			const rect = tabs[index].getBoundingClientRect();
			const center = rect.left + rect.width / 2 - (shift && index >= tabInsertIndex! ? shift : 0);
			if (clientX < center) {
				insert = index;
				break;
			}
		}
		if (insert !== tabInsertIndex) tabInsertIndex = insert;
	}

	function onTabPointerMove(event: PointerEvent): void {
		const pending = tabPending;
		if (!pending || event.pointerId !== pending.pointerId) return;
		lastTabX = event.clientX;
		const wasDragging = tabDrag !== null;
		if (!tabDrag) {
			const dx = event.clientX - pending.startX;
			const dy = event.clientY - pending.startY;
			if (Math.abs(dx) < 7 || Math.abs(dx) < Math.abs(dy)) return;
			tabDrag = {
				...pending,
				liftX: event.clientX - pending.grabX,
				liftY: event.clientY - pending.grabY
			};
			document.documentElement.classList.add('tab-dragging');
			startTabAutoScroll();
		}
		event.preventDefault();
		if (tabGhostEl && tabDrag) {
			tabGhostEl.style.transform = `translate3d(${event.clientX - tabDrag.grabX}px, ${event.clientY - tabDrag.grabY}px, 0) scale(1.025) rotate(1.2deg)`;
		}
		// The threshold event only lifts the tab; opening the gap here would make
		// the strip jump underneath a ghost that has not moved yet.
		if (wasDragging) updateTabInsert(event.clientX);
		const strip = tabsEl;
		if (strip) {
			const rect = strip.getBoundingClientRect();
			if (event.clientX < rect.left + 42) strip.scrollLeft -= 12;
			else if (event.clientX > rect.right - 42) strip.scrollLeft += 12;
		}
	}

	function startTabAutoScroll(): void {
		if (tabScrollTimer !== null) return;
		tabScrollTimer = window.setInterval(() => {
			if (!tabDrag || !tabsEl) return;
			const rect = tabsEl.getBoundingClientRect();
			if (lastTabX < rect.left + 42) tabsEl.scrollLeft -= 10;
			else if (lastTabX > rect.right - 42) tabsEl.scrollLeft += 10;
			updateTabInsert(lastTabX);
		}, 16);
	}

	async function finishTabPointer(event: PointerEvent): Promise<void> {
		const pending = tabPending;
		if (!pending || event.pointerId !== pending.pointerId) return;
		const drag = tabDrag;
		cleanupTabListeners();
		document.documentElement.classList.remove('tab-dragging');
		tabPending = null;
		if (!drag) {
			tabInsertIndex = null;
			tabLandingOrder = null;
			return;
		}
		event.preventDefault();
		// The pointerup still dispatches a click; keep it from switching views.
		suppressTabClick = true;
		if (suppressTabClickTimer !== null) window.clearTimeout(suppressTabClickTimer);
		suppressTabClickTimer = window.setTimeout(() => {
			suppressTabClickTimer = null;
			suppressTabClick = false;
		}, 260);
		const numbers = board?.views.map((view) => view.number) ?? [];
		const dragged = drag.view.number;
		const remaining = numbers.filter((number) => number !== dragged);
		const insert = Math.max(
			0,
			Math.min(tabInsertIndex ?? numbers.indexOf(dragged), remaining.length)
		);
		const order = [...remaining.slice(0, insert), dragged, ...remaining.slice(insert)];
		tabLandingOrder = order;
		tabInsertIndex = null;
		const changed = order.join(',') !== numbers.join(',');
		if (changed) onreorderviews(order);

		const settle = (): void => {
			if (tabClearTimer !== null) {
				window.clearTimeout(tabClearTimer);
				tabClearTimer = null;
			}
			if (tabDrag === drag) {
				tabDrag = null;
				tabLandingOrder = null;
				tabInsertIndex = null;
			}
		};

		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			settle();
			return;
		}
		// The landing order must be in the DOM before its slot can be measured.
		await tick();
		const ghost = tabGhostEl;
		const placeholder = tabsEl?.querySelector<HTMLElement>(`[data-view-tab="${dragged}"]`);
		const rect = placeholder?.getBoundingClientRect();
		const destination = rect
			? `translate3d(${rect.left}px, ${rect.top}px, 0) scale(1) rotate(0deg)`
			: `translate3d(${drag.originX}px, ${drag.originY}px, 0) scale(1) rotate(0deg)`;
		if (ghost && typeof ghost.animate === 'function') {
			const current = ghost.style.transform;
			const animation = ghost.animate(
				[
					{ transform: current, opacity: 1 },
					{ transform: destination, opacity: 0 }
				],
				{ duration: 150, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'forwards' }
			);
			animation.onfinish = settle;
			if (tabClearTimer !== null) window.clearTimeout(tabClearTimer);
			tabClearTimer = window.setTimeout(settle, 190);
		} else {
			settle();
		}
	}

	function cancelTabPointer(event: PointerEvent): void {
		if (tabPending && event.pointerId !== tabPending.pointerId) return;
		cleanupTabListeners();
		document.documentElement.classList.remove('tab-dragging');
		tabPending = null;
		tabDrag = null;
		tabInsertIndex = null;
		tabLandingOrder = null;
	}

	function cleanupTabListeners(): void {
		window.removeEventListener('pointermove', onTabPointerMove);
		window.removeEventListener('pointerup', onTabPointerUp);
		window.removeEventListener('pointercancel', onTabPointerCancel);
		if (tabScrollTimer !== null) {
			window.clearInterval(tabScrollTimer);
			tabScrollTimer = null;
		}
	}

	function onTabPointerUp(event: PointerEvent): void {
		void finishTabPointer(event);
	}

	function onTabPointerCancel(event: PointerEvent): void {
		cancelTabPointer(event);
	}

	function moveView(view: ProjectView, delta: number): void {
		if (!board) return;
		const order = board.views.map((entry) => entry.number);
		const index = order.indexOf(view.number);
		const next = index + delta;
		if (index < 0 || next < 0 || next >= order.length) return;
		[order[index], order[next]] = [order[next], order[index]];
		onreorderviews(order);
	}

	function handleTabKeydown(event: KeyboardEvent, view: ProjectView): void {
		if (!event.altKey) return;
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		event.preventDefault();
		moveView(view, event.key === 'ArrowLeft' ? -1 : 1);
	}

	/**
	 * Hovering or focusing a tab is a strong signal that it is the next view.
	 * Fetching it now means the click itself reads from the in-memory cache.
	 */
	function scheduleViewPrefetch(view: ProjectView): void {
		if (view.number === selectedViewNumber || prefetchedViews.has(view.number)) return;
		if (viewPrefetchTimer !== null) window.clearTimeout(viewPrefetchTimer);
		viewPrefetchTimer = window.setTimeout(() => {
			viewPrefetchTimer = null;
			if (view.number === selectedViewNumber || prefetchedViews.has(view.number)) return;
			prefetchedViews.add(view.number);
			void Promise.resolve(onprefetchview(view.number)).catch(() => {
				// Let a later hover retry a failed warm-up.
				prefetchedViews.delete(view.number);
			});
		}, 140);
	}

	function cancelViewPrefetch(): void {
		if (viewPrefetchTimer === null) return;
		window.clearTimeout(viewPrefetchTimer);
		viewPrefetchTimer = null;
	}

	onDestroy(() => {
		cleanupCardListeners();
		cleanupTabListeners();
		if (arrivalTimer !== null) window.clearTimeout(arrivalTimer);
		if (suppressClickTimer !== null) window.clearTimeout(suppressClickTimer);
		if (suppressTabClickTimer !== null) window.clearTimeout(suppressTabClickTimer);
		if (tabClearTimer !== null) window.clearTimeout(tabClearTimer);
		if (ghostClearTimer !== null) window.clearTimeout(ghostClearTimer);
		cancelViewPrefetch();
		document.documentElement.classList.remove('card-dragging', 'tab-dragging');
	});

	/**
	 * Split panes use CSS containment, which makes a `position: fixed`
	 * descendant resolve against the pane instead of the viewport. The ghost
	 * layer lives in <body> so the pointer's client coordinates stay viewport
	 * coordinates no matter where the board pane sits.
	 */
	function portalGhostLayer(node: HTMLElement): () => void {
		document.body.appendChild(node);
		return () => node.remove();
	}

	function markArriving(itemId: string): void {
		arrivingItemId = itemId;
		if (arrivalTimer !== null) window.clearTimeout(arrivalTimer);
		arrivalTimer = window.setTimeout(() => {
			arrivalTimer = null;
			if (arrivingItemId === itemId) arrivingItemId = null;
		}, 520);
	}

	async function moveItem(
		item: ProjectItemRecord,
		option: ProjectFieldOption | null
	): Promise<void> {
		if (!groupField || movingItemId !== null) return;
		movingItemId = item.id;
		moveError = null;
		markArriving(item.id);
		try {
			await onmove(item, groupField, option);
		} catch (err) {
			if (arrivingItemId === item.id) arrivingItemId = null;
			moveError = err instanceof Error ? err.message : 'Could not move the card on GitHub.';
		} finally {
			movingItemId = null;
		}
	}

	function openCreate(option: ProjectFieldOption | null): void {
		if (!canWriteProjects) return;
		dialogOptionId = option?.id ?? null;
		dialogColumnName =
			option?.name ??
			(activeView?.layout === 'BOARD_LAYOUT' && groupField
				? `No ${groupField.name.toLowerCase()}`
				: 'the project');
		dialogOpen = true;
	}

	function openCreateFromToolbar(): void {
		if (activeView?.layout === 'BOARD_LAYOUT') {
			openCreate(groupField?.options[0] ?? null);
			return;
		}
		openCreate(null);
	}

	function handleProjectChange(event: Event): void {
		const value = (event.currentTarget as HTMLSelectElement).value;
		if (value) onprojectchange(value);
	}

	function viewIcon(layout: ProjectView['layout']): 'board' | 'table' | 'roadmap' {
		if (layout === 'TABLE_LAYOUT') return 'table';
		if (layout === 'ROADMAP_LAYOUT') return 'roadmap';
		return 'board';
	}
</script>

{#snippet viewTabFace(view: ProjectView)}
	<span class="view-tab-grip" aria-hidden="true"></span>
	<span class="view-tab-icon" aria-hidden="true">
		<Icon name={viewIcon(view.layout)} size={12} />
	</span>
	<span class="view-tab-name">{view.name}</span>
{/snippet}

<div
	class="project-board"
	class:is-tight={chromeTight}
	class:is-condensed={chromeCondensed}
	class:is-narrow={chromeNarrow}
	bind:this={boardRoot}
>
	{#if sessionLoading && !board}
		<LoadingState title="Opening project board" step="Checking your GitHub session…" />
	{:else if !signedIn}
		<div class="board-state">
			<div class="state-card">
				<span class="state-mark"><Icon name="board" size={22} /></span>
				<h2 class="state-title">Project boards need GitHub</h2>
				<p class="state-copy">
					{#if !configured}
						GitHub sign-in is not configured on this deployment, so project boards are unavailable.
					{:else}
						Sign in to read the projects linked to {owner}/{repo}, move cards and create issues
						without leaving unblock.
					{/if}
				</p>
				{#if configured}
					<form method="GET" action={resolve('/auth/github/start')} class="state-form">
						<input type="hidden" name="next" value={authNext} />
						<input type="hidden" name="write" value="1" />
						<input type="hidden" name="project-write" value="1" />
						<button type="submit" class="state-primary">
							<Icon name="github" size={14} />
							Sign in with GitHub
						</button>
					</form>
					<p class="state-note">
						Adds <code>public_repo</code> and <code>project</code> access. Project data stays in GitHub.
					</p>
				{/if}
			</div>
		</div>
	{:else if !canReadProjects}
		<div class="board-state">
			<div class="state-card">
				<span class="state-mark"><Icon name="board" size={22} /></span>
				<h2 class="state-title">Enable project access</h2>
				<p class="state-copy">
					Your GitHub session can read issues, but not Projects. GitHub asks for the
					<code>read:project</code> scope before a board can be loaded.
				</p>
				<form method="GET" action={resolve('/auth/github/start')} class="state-form">
					<input type="hidden" name="next" value={authNext} />
					<input type="hidden" name="projects" value="1" />
					<button type="submit" class="state-primary">
						<Icon name="github" size={14} />
						Enable project boards
					</button>
				</form>
				<div class="state-note">
					<span>Or</span>
					<form method="GET" action={resolve('/auth/github/start')} class="state-inline-form">
						<input type="hidden" name="next" value={authNext} />
						<input type="hidden" name="project-write" value="1" />
						<button type="submit" class="state-inline-link">grant board editing</button>
					</form>
					<span>to move cards and set fields.</span>
				</div>
			</div>
		</div>
	{:else if error && !board}
		<div class="board-state">
			<div class="state-card">
				<span class="state-mark is-error"><Icon name="alert" size={22} /></span>
				<h2 class="state-title">Could not load the board</h2>
				<p class="state-copy">{error}</p>
				{#if projects.length > 1}
					<label class="state-field">
						<span class="toolbar-label">Project</span>
						<select
							class="toolbar-select state-select"
							value={selectedProjectId}
							onchange={handleProjectChange}
							aria-label="Try another project board"
						>
							{#each projects as project (project.id)}
								<option value={project.id}>
									{project.title}{project.closed ? ' (closed)' : ''}
								</option>
							{/each}
						</select>
					</label>
				{/if}
				<div class="state-actions">
					<button type="button" class="state-primary" onclick={onretry}>Retry</button>
				</div>
			</div>
		</div>
	{:else if loading && !board}
		<LoadingState
			title="Loading project board"
			step={progress ||
				'Reading the project’s fields and items from GitHub. This only happens once per hour unless you refresh.'}
		/>
	{:else if projects.length === 0}
		<div class="board-state">
			<div class="state-card">
				<span class="state-mark"><Icon name="board" size={22} /></span>
				<h2 class="state-title">No project board yet</h2>
				<p class="state-copy">
					No GitHub Projects are linked to {owner}/{repo}. Link a project to this repository, or
					create one from the repository's Projects tab, then refresh.
				</p>
				<div class="state-actions">
					<a
						class="state-primary"
						href={`https://github.com/${owner}/${repo}/projects`}
						target="_blank"
						rel="external noreferrer"
					>
						Open GitHub Projects
						<Icon name="external" size={12} />
					</a>
					<button type="button" class="state-secondary" onclick={onretry}>Refresh</button>
				</div>
			</div>
		</div>
	{:else if !board}
		<LoadingState
			title="Loading project board"
			step={progress || 'Reading the project’s fields and items from GitHub.'}
		/>
	{:else}
		<header class="project-header">
			<div class="project-identity">
				<div class="project-title-line">
					<span class="project-dot" aria-hidden="true"></span>
					<h2 class="project-title" title={board.title}>{board.title}</h2>
					<span class="project-number">#{board.number}</span>
					<a
						class="project-link"
						href={board.url}
						target="_blank"
						rel="external noreferrer"
						title="Open project on GitHub"
						aria-label={`Open ${board.title} on GitHub`}
					>
						<Icon name="external" size={12} />
					</a>
					{#if board.activeView.layout === 'BOARD_LAYOUT' && groupField}
						<span class="project-subtitle">
							<span class="project-subtitle-sep" aria-hidden="true">·</span>
							<span>Grouped by <strong>{groupField.name}</strong></span>
						</span>
					{/if}
				</div>
			</div>

			<div class="project-actions">
				{#if projects.length > 1}
					<label class="project-switch">
						<span class="sr-only">Project</span>
						<select
							class="toolbar-select"
							value={selectedProjectId}
							onchange={handleProjectChange}
							aria-label="Project board"
						>
							{#each projects as project (project.id)}
								<option value={project.id}>
									{project.title}{project.closed ? ' (closed)' : ''}
								</option>
							{/each}
						</select>
					</label>
				{/if}
				{#if !canWriteProjects}
					<form method="GET" action={resolve('/auth/github/start')} class="toolbar-form">
						<input type="hidden" name="next" value={authNext} />
						<input type="hidden" name="project-write" value="1" />
						<button type="submit" class="toolbar-action is-quiet">Enable board editing</button>
					</form>
				{/if}
				<button
					type="button"
					class="toolbar-action is-icon-compact"
					disabled={refreshing}
					aria-busy={refreshing}
					aria-label={refreshing ? 'Refreshing project' : 'Refresh project'}
					onclick={onrefresh}
					title="Refetch the project from GitHub"
				>
					<span class="toolbar-icon" class:is-spinning={refreshing}>
						<Icon name="refresh" size={13} />
					</span>
				</button>
				{#if canCreateIssues && canWriteProjects}
					<button type="button" class="toolbar-primary" onclick={openCreateFromToolbar}>
						<Icon name="plus" size={13} />
						New issue
					</button>
				{/if}
			</div>

			<div class="header-bottom">
				<nav
					class="view-tabs"
					class:is-reordering={tabDrag !== null}
					bind:this={tabsEl}
					style={`--tab-drag-width: ${tabDrag?.width ?? 0}px;`}
					aria-label="Project views"
				>
					{#each tabItems as item (item.key)}
						<div
							class="tab-slot"
							class:is-gap={item.kind === 'gap'}
							class:is-landing={tabLandingOrder !== null &&
								item.kind === 'view' &&
								item.view.number === tabDrag?.view.number}
							animate:flip={{ duration: tabFlipDuration, easing: springEase }}
						>
							{#if item.kind === 'view'}
								<button
									type="button"
									class="view-tab"
									class:is-active={selectedViewNumber === item.view.number}
									class:is-pending={isViewSwitching && activeViewNumber === item.view.number}
									aria-pressed={selectedViewNumber === item.view.number}
									aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
									data-view-tab={item.view.number}
									title={`${item.view.name} · drag or Alt+←/→ to reorder (saved in this browser)`}
									onpointerenter={(event) => {
										if (event.pointerType !== 'touch') scheduleViewPrefetch(item.view);
									}}
									onpointerdown={(event) => startTabPointer(event, item.view)}
									onkeydown={(event) => handleTabKeydown(event, item.view)}
									onfocus={() => scheduleViewPrefetch(item.view)}
									onclick={() => {
										cancelViewPrefetch();
										if (suppressTabClick || tabDrag) return;
										onviewchange(item.view.number);
									}}
								>
									{@render viewTabFace(item.view)}
								</button>
							{/if}
						</div>
					{/each}
					{#if tabDrag && tabLandingOrder === null && tabInsertIndex === null}
						<span class="view-tabs-filler" aria-hidden="true"></span>
					{/if}
					<a
						class="view-add"
						href={board.url}
						target="_blank"
						rel="external noreferrer"
						title="Create a view on GitHub"
						aria-label="Create a view on GitHub"
					>
						<Icon name="plus" size={13} />
					</a>
					{#if tabIndicatorReady}
						<span
							class="view-tab-thumb"
							style={`transform: translateX(${tabIndicatorX}px); width: ${tabIndicatorWidth}px;`}
							aria-hidden="true"
						></span>
					{/if}
				</nav>

				<div class="view-toolbar">
					<div class="view-toolbar-meta">
						{#if board.activeView.filter}
							<span class="view-filter" title={board.activeView.filter}>
								<Icon name="search" size={11} />
								<span>{board.activeView.filter}</span>
							</span>
						{/if}
						{#if !board.filterApplied}
							<span class="view-warning" title={board.filterWarning ?? undefined}>
								<Icon name="alert" size={11} />
								Filter not applied
							</span>
						{/if}
						{#if board.stale}
							<span
								class="view-hidden"
								title="GitHub could not be reached. Showing the last saved copy of this view."
							>
								<Icon name="info" size={11} />
								Saved copy
							</span>
						{/if}
						{#if hiddenItems > 0}
							<span class="view-hidden" title={hiddenCopy}>
								<Icon name="info" size={11} />
								{hiddenItems} hidden
							</span>
						{/if}
						{#if !focusedInView && focusedIssueNumber !== null && !isViewSwitching && !loading}
							<span
								class="view-hidden"
								title="The issue in focus on the graph is not part of this GitHub view."
							>
								<Icon name="info" size={11} />
								#{focusedIssueNumber} not in this view
							</span>
						{/if}
					</div>
					<span
						class="view-count"
						title={groupField ? `Grouped by ${groupField.name}` : 'Items in this view'}
					>
						<span class="view-count-number">{visibleCount}</span>
						{#if issueTotal > visibleCount}<span class="view-total">of {issueTotal}</span>{/if}
						items
					</span>
				</div>
			</div>

			{#if isViewSwitching || revalidating}
				<span class="view-progress" aria-hidden="true"><span></span></span>
			{/if}
		</header>

		<span class="sr-only" role="status" aria-live="polite">{liveStatus}</span>

		{#if error}
			<p class="board-note is-warning" role="alert">
				{error}
				<button type="button" class="state-inline-link" onclick={onretry}>Retry</button>
			</p>
		{/if}

		{#if moveError}
			<div class="board-toast-anchor">
				<div
					class="board-toast is-error"
					role="alert"
					in:fly={{ y: 8, duration: motion.current ? 0 : 180, easing: cubicOut }}
					out:fade={{ duration: motion.current ? 0 : 110 }}
				>
					<Icon name="alert" size={12} />
					<span>{moveError}</span>
					<button type="button" aria-label="Dismiss" onclick={() => (moveError = null)}>
						<Icon name="x" size={12} />
					</button>
				</div>
			</div>
		{/if}

		{#if !board.filterApplied && board.filterWarning}
			<p class="board-note is-warning" role="alert">{board.filterWarning}</p>
		{/if}

		{#if board.truncated}
			<p class="board-note">
				Showing the first {board.items.length} items; the project has more. Refresh after closing old
				items, or open the project on GitHub for the full board.
			</p>
		{/if}

		{#if board.activeView.layout === 'TABLE_LAYOUT'}
			<div class="view-sheet">
				<ProjectTable {board} {items} {focusedIssueNumber} {onissueselect} />
			</div>
		{:else if board.activeView.layout === 'ROADMAP_LAYOUT'}
			<div class="view-sheet">
				<ProjectRoadmap {board} {items} {focusedIssueNumber} {onissueselect} />
			</div>
		{:else if !groupField}
			<div class="board-state">
				<div class="state-card">
					<span class="state-mark"><Icon name="board" size={22} /></span>
					<h2 class="state-title">No columns to group by</h2>
					<p class="state-copy">
						This board view has no single-select group field. Add a Status or similar field on
						GitHub, or pick another view tab.
					</p>
					<div class="state-actions">
						<a class="state-primary" href={board.url} target="_blank" rel="external noreferrer">
							Open project on GitHub
							<Icon name="external" size={12} />
						</a>
						<button type="button" class="state-secondary" onclick={onrefresh}>Refresh</button>
					</div>
				</div>
			</div>
		{:else}
			<div class="board-scroll">
				<div
					bind:this={columnsEl}
					class="board-columns"
					class:is-busy={refreshing || loading || isViewSwitching}
					use:columnCarousel
				>
					{#each columns as column (column.key)}
						<section
							class="board-column"
							class:is-over={dragOverKey === column.key}
							data-column-key={column.key}
							aria-label={`${column.name}, ${column.items.length} ${column.items.length === 1 ? 'issue' : 'issues'}`}
						>
							<span class="carousel-shade left" aria-hidden="true"></span>
							<span class="carousel-shade right" aria-hidden="true"></span>
							<header class="column-head">
								<span class="column-dot" style={`--dot: ${column.color}`} aria-hidden="true"></span>
								<span class="column-name">{column.name}</span>
								<span class="column-count">{column.items.length}</span>
								{#if column.items.some((entry) => entry.id === movingItemId)}
									<span class="column-saving" aria-hidden="true">
										<Issue size={11} color="var(--color-brand-deep)" />
									</span>
								{/if}
								{#if canWriteProjects}
									<button
										type="button"
										class="column-add"
										aria-label={`Add an issue to ${column.name}`}
										title={`Add an issue to ${column.name}`}
										onclick={() => openCreate(column.option)}
									>
										<Icon name="plus" size={14} />
									</button>
								{/if}
							</header>

							<div class="column-cards">
								{#each column.items as item (item.id)}
									{@const issue = issueFor(item)}
									{@const info = iterationInfo(issue)}
									{@const focused = focusedIssueNumber === issue.number}
									<div
										class="board-card"
										class:can-drag={canWriteProjects}
										class:is-dragging={cardDrag?.item.id === item.id && arrivingItemId !== item.id}
										class:is-moving={movingItemId === item.id}
										class:is-arriving={arrivingItemId === item.id}
										role="button"
										tabindex="0"
										data-item-id={item.id}
										data-issue-number={issue.number}
										aria-label={`#${issue.number} ${issue.title}`}
										aria-pressed={focused}
										onclick={() => openIssue(issue)}
										onkeydown={(event) => handleCardKeydown(event, issue)}
										onpointerdown={(event) => startCardPointer(event, item)}
									>
										<IssueCard
											{issue}
											selected={focused}
											openBlockers={openBlockers(issue)}
											resolvedBlockers={resolvedBlockers(issue)}
											iteration={info.iteration}
											iterationCount={info.count}
											showIteration={info.show}
										/>
									</div>
								{:else}
									{#if canWriteProjects}
										<button
											type="button"
											class="column-empty"
											onclick={() => openCreate(column.option)}
										>
											<span>No issues</span>
											<span class="column-empty-action">
												<Icon name="plus" size={12} /> Add one
											</span>
										</button>
									{:else}
										<div class="column-empty is-readonly">
											<span>No issues</span>
										</div>
									{/if}
								{/each}
							</div>
						</section>
					{/each}
				</div>
			</div>
		{/if}
	{/if}

	{#if cardDrag}
		{@const ghostIssue = issueFor(cardDrag.item)}
		{@const ghostInfo = iterationInfo(ghostIssue)}
		<div class="ghost-layer" {@attach portalGhostLayer}>
			<div
				bind:this={cardGhostEl}
				class="card-ghost"
				style={`width: ${cardDrag.width}px; transform: translate3d(${cardDrag.liftX}px, ${cardDrag.liftY}px, 0) scale(1.015);`}
				aria-hidden="true"
			>
				<IssueCard
					issue={ghostIssue}
					openBlockers={openBlockers(ghostIssue)}
					resolvedBlockers={resolvedBlockers(ghostIssue)}
					iteration={ghostInfo.iteration}
					iterationCount={ghostInfo.count}
					showIteration={ghostInfo.show}
				/>
			</div>
		</div>
	{:else if tabDrag}
		<div class="ghost-layer" {@attach portalGhostLayer}>
			<div
				bind:this={tabGhostEl}
				class="tab-ghost"
				style={`width: ${tabDrag.width}px; height: ${tabDrag.height}px; transform: translate3d(${tabDrag.liftX}px, ${tabDrag.liftY}px, 0) scale(1.02) rotate(1.2deg);`}
				aria-hidden="true"
			>
				{@render viewTabFace(tabDrag.view)}
			</div>
		</div>
	{/if}
</div>

<CreateIssueDialog
	open={dialogOpen}
	{owner}
	{repo}
	columnName={dialogColumnName}
	issues={allIssues}
	canCreate={canCreateIssues}
	oncreate={(input: { title: string; body: string }) =>
		oncreate({ ...input, optionId: dialogOptionId })}
	onadd={(issueNumber: number) => onadd(issueNumber, dialogOptionId)}
	onclose={() => (dialogOpen = false)}
/>

<style>
	.project-board {
		position: relative;
		--board-inset: 15px;
		display: flex;
		height: 100%;
		flex-direction: column;
		overflow: hidden;
		background: transparent;
	}

	.board-state {
		display: grid;
		flex: 1;
		padding: 24px;
		place-items: center;
		overflow-y: auto;
	}

	.state-card {
		display: flex;
		width: min(420px, 100%);
		flex-direction: column;
		align-items: flex-start;
		gap: 10px;
		padding: 26px;
		border: 1px solid color-mix(in oklab, var(--color-warm) 88%, white);
		border-radius: 14px;
		background: color-mix(in oklab, var(--color-paper) 92%, transparent);
		box-shadow: 0 1px 2px rgb(29 29 29 / 0.04);
		-webkit-backdrop-filter: blur(10px);
		backdrop-filter: blur(10px);
	}

	.state-mark {
		display: grid;
		width: 38px;
		height: 38px;
		place-items: center;
		border-radius: 10px;
		background: var(--color-chip);
		color: var(--color-muted);
	}

	.state-mark.is-error {
		background: #fff2f1;
		color: var(--color-alert-strong);
	}

	.state-title {
		margin: 2px 0 0;
		color: var(--color-ink);
		font-size: 16px;
		font-weight: 600;
		letter-spacing: -0.015em;
		line-height: 1.3;
	}

	.state-copy {
		margin: 0;
		color: var(--color-muted);
		font-size: 12px;
		line-height: 1.55;
	}

	.state-copy code {
		font-family: var(--font-mono);
		font-size: 10.5px;
	}

	.state-form {
		display: flex;
		width: 100%;
	}

	.state-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin-top: 4px;
	}

	.state-primary,
	.state-secondary {
		display: inline-flex;
		height: 38px;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 0 14px;
		border-radius: 8px;
		font-family: inherit;
		font-size: 12.5px;
		font-weight: 600;
		text-decoration: none;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			border-color 120ms ease,
			transform 100ms ease-out;
	}

	.state-primary:active,
	.state-secondary:active {
		transform: scale(0.97);
	}

	.state-primary {
		width: 100%;
		border: 1px solid #0b0b0b;
		background: #0b0b0b;
		color: var(--color-paper);
	}

	.state-secondary {
		border: 1px solid var(--color-warm);
		background: var(--color-paper);
		color: var(--color-muted);
	}

	.state-primary:focus-visible,
	.state-secondary:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.state-note {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 4px;
		margin: 0;
		color: var(--color-quiet);
		font-size: 10.5px;
		line-height: 1.5;
	}

	.state-field {
		display: flex;
		width: 100%;
		flex-direction: column;
		gap: 4px;
	}

	.state-select {
		width: 100%;
		max-width: none;
		height: 36px;
	}

	.state-inline-form {
		display: inline;
	}

	.state-inline-link {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-brand-deep);
		font-family: inherit;
		font-size: inherit;
		font-weight: 500;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.state-inline-link:focus-visible {
		border-radius: 3px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.state-note code {
		font-family: var(--font-mono);
		font-size: 9.5px;
	}

	/*
	 * The project header is canvas chrome, not a page band. It stays on the
	 * same flat warm canvas as the dependency graph and borrows the frame
	 * language: a brand tick, a quiet title, a warm tray of views with a raised
	 * paper thumb for the active one. No enclosing card, so the board reads as
	 * another vision of the same workspace.
	 */
	.project-header {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr) max-content;
		grid-template-areas:
			'identity actions'
			'views views';
		flex: none;
		align-items: center;
		gap: 2px 14px;
		padding: 13px var(--board-inset) 5px;
	}

	.header-bottom {
		display: flex;
		grid-area: views;
		min-width: 0;
		align-items: center;
		gap: 10px;
	}

	.project-identity {
		display: flex;
		grid-area: identity;
		min-width: 0;
		align-items: center;
	}

	.project-title-line {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 6px;
		overflow: hidden;
	}

	/* The same 6px brand tick that labels a chain frame on the graph. */
	.project-dot {
		width: 6px;
		height: 6px;
		flex: none;
		margin-right: 1px;
		border-radius: 2px;
		background: var(--color-brand);
	}

	.project-title {
		margin: 0;
		overflow: hidden;
		color: var(--color-ink);
		font-size: 13px;
		font-weight: 600;
		letter-spacing: -0.015em;
		line-height: 1.25;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.project-number {
		flex: none;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9px;
		letter-spacing: -0.01em;
		line-height: 1.2;
	}

	.project-link {
		display: inline-grid;
		width: 24px;
		height: 24px;
		flex: none;
		margin: -4px;
		place-items: center;
		border-radius: 5px;
		color: var(--color-quiet);
		text-decoration: none;
		transition:
			background-color 120ms ease,
			color 120ms ease,
			transform 100ms ease-out;
	}

	.project-link:active {
		transform: scale(0.94);
	}

	.project-link:focus-visible {
		border-radius: 5px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.project-subtitle {
		display: flex;
		min-width: 0;
		align-items: baseline;
		gap: 6px;
		margin: 0;
		color: var(--color-quiet);
		font-size: 10px;
		line-height: 1.3;
		white-space: nowrap;
	}

	.project-subtitle strong {
		color: var(--color-muted);
		font-weight: 600;
	}

	.project-subtitle-sep {
		opacity: 0.55;
	}

	.project-actions {
		display: flex;
		grid-area: actions;
		min-width: 0;
		flex-wrap: nowrap;
		align-items: center;
		justify-content: flex-end;
		justify-self: end;
		gap: 2px;
	}
	.project-switch {
		display: flex;
		margin-right: 4px;
	}

	.view-tabs {
		position: relative;
		display: flex;
		min-width: 0;
		max-width: 100%;
		flex: 0 1 auto;
		align-items: center;
		gap: 2px;
		padding: 3px;
		border: 1px solid color-mix(in oklab, var(--color-warm) 62%, transparent);
		border-radius: 12px;
		background:
			linear-gradient(180deg, rgb(255 253 250 / 0.22), transparent 58%),
			color-mix(in oklab, var(--color-chip) 74%, var(--color-canvas));
		box-shadow:
			inset 0 1px 2px rgb(29 29 29 / 0.045),
			inset 0 -1px 0 rgb(255 253 250 / 0.72);
		overflow-x: auto;
		overscroll-behavior-x: contain;
		scrollbar-width: none;
	}

	.view-tabs::-webkit-scrollbar {
		display: none;
	}

	.view-tab {
		position: relative;
		z-index: 1;
		display: inline-flex;
		height: 28px;
		flex: none;
		align-items: center;
		gap: 6px;
		padding: 0 9px 0 7px;
		border: 1px solid transparent;
		border-radius: 9px;
		background: transparent;
		color: var(--color-muted);
		font-family: inherit;
		font-size: 11.5px;
		font-weight: 500;
		letter-spacing: -0.005em;
		cursor: grab;
		/* Horizontal touch gestures pan the strip; reordering is a mouse/pen drag. */
		touch-action: pan-x;
		user-select: none;
		white-space: nowrap;
		transition:
			background-color 150ms ease,
			border-color 150ms ease,
			color 150ms ease,
			opacity 150ms ease,
			transform 100ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	/* The slot is the strip's flex item; the button inside it is what you grab.
	   A drag removes the slot, flips the rest closed, then opens the dragged
	   tab's full-width insertion slot at the nearest boundary. */
	.tab-slot {
		display: flex;
		flex: none;
		/* Stretch so every slot (including the empty gap) has a measured height
		   for animate:flip. */
		align-self: stretch;
		align-items: center;
	}

	.tab-slot.is-gap {
		/* The insertion slot is exactly the dragged tab's width, so the strip's
		   total width (and the trailing plus) never changes as it moves. */
		width: var(--tab-drag-width, 0px);
		flex: 0 0 var(--tab-drag-width, 0px);
		pointer-events: none;
	}

	.tab-slot.is-landing .view-tab {
		/* Visibility, not opacity: the landing slot must keep its layout width. */
		visibility: hidden;
	}

	.view-tabs-filler {
		/* Before the insertion slot appears, absorb exactly the dragged tab's
		   width at the end so the plus already sits at its final position. */
		width: var(--tab-drag-width, 0px);
		flex: 0 0 var(--tab-drag-width, 0px);
		pointer-events: none;
	}

	.view-tabs.is-reordering .tab-slot {
		will-change: transform;
	}

	.view-tabs.is-reordering .view-tab,
	.view-tabs.is-reordering .view-add {
		pointer-events: none;
	}

	.view-tab:active {
		cursor: grabbing;
		transform: scale(0.98);
	}

	.view-tab-grip {
		width: 5px;
		height: 9px;
		flex: none;
		margin-right: -1px;
		background-image: radial-gradient(circle, currentColor 0.8px, transparent 1px);
		background-size: 3px 3px;
		color: var(--color-quiet);
		opacity: 0.48;
		transition:
			color 150ms ease,
			opacity 150ms ease;
	}

	.view-tab-icon {
		display: inline-flex;
		flex: none;
		color: var(--color-quiet);
		transition: color 150ms ease;
	}

	.view-tab-name {
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.view-tab.is-active {
		color: var(--color-ink);
	}

	.view-tab.is-active .view-tab-icon {
		color: var(--color-brand-deep);
	}

	.view-tab.is-active .view-tab-grip {
		color: var(--color-muted);
		opacity: 0.72;
	}

	/* While dragging, the active pill travels with its tab through animate:flip
	   instead of chasing it as a separate indicator. It is the same surface. */
	.view-tabs.is-reordering .view-tab-thumb {
		opacity: 0;
	}

	.view-tabs.is-reordering .view-tab.is-active {
		border-color: color-mix(in oklab, var(--color-warm) 76%, white);
		background: var(--color-paper);
		box-shadow:
			0 1px 2px rgb(29 29 29 / 0.08),
			0 5px 12px -7px rgb(29 29 29 / 0.16),
			inset 0 1px 0 rgb(255 255 255 / 0.9);
	}

	/* The ghost layer is portalled to <body>: split panes establish containing
	   blocks through CSS containment, so a ghost left inside the pane would
	   draw at pane-relative coordinates. The layer is viewport-sized and the
	   ghosts use absolute coordinates within it. */
	.ghost-layer {
		position: fixed;
		inset: 0;
		z-index: 80;
		pointer-events: none;
	}

	.tab-ghost {
		position: absolute;
		top: 0;
		left: 0;
		z-index: 80;
		display: flex;
		align-items: center;
		gap: 6px;
		box-sizing: border-box;
		padding: 0 9px 0 7px;
		border: 1px solid color-mix(in oklab, var(--color-warm) 84%, white);
		border-radius: 9px;
		background: var(--color-paper);
		box-shadow:
			0 20px 36px -16px rgb(16 16 16 / 0.38),
			0 7px 14px -8px rgb(16 16 16 / 0.16),
			inset 0 1px 0 rgb(255 255 255 / 0.9);
		color: var(--color-ink);
		font-size: 11.5px;
		font-weight: 500;
		letter-spacing: -0.005em;
		pointer-events: none;
		transform-origin: 30% 50%;
		will-change: transform;
	}

	.tab-ghost .view-tab-icon {
		color: var(--color-brand-deep);
	}

	.tab-ghost .view-tab-grip {
		color: var(--color-brand-deep);
		opacity: 0.72;
	}

	.card-ghost {
		position: absolute;
		top: 0;
		left: 0;
		z-index: 70;
		pointer-events: none;
		transform-origin: center;
		will-change: transform;
		filter: drop-shadow(0 18px 26px rgb(16 16 16 / 0.16));
	}

	:global(html.card-dragging),
	:global(html.card-dragging *) {
		cursor: grabbing !important;
		user-select: none !important;
	}

	:global(html.tab-dragging),
	:global(html.tab-dragging *) {
		cursor: grabbing !important;
		user-select: none !important;
	}

	/* The raised paper thumb is one element that slides between tabs, so a
	   view change reads as one motion and the active view sits on the tray. */
	.view-tab-thumb {
		position: absolute;
		top: 3px;
		bottom: 3px;
		left: 0;
		z-index: 0;
		box-sizing: border-box;
		border: 1px solid color-mix(in oklab, var(--color-warm) 76%, white);
		border-radius: 9px;
		background: var(--color-paper);
		box-shadow:
			0 1px 2px rgb(29 29 29 / 0.08),
			0 5px 12px -7px rgb(29 29 29 / 0.16),
			inset 0 1px 0 rgb(255 255 255 / 0.9);
		pointer-events: none;
		transition:
			transform 220ms cubic-bezier(0.32, 0.72, 0, 1),
			width 220ms cubic-bezier(0.32, 0.72, 0, 1),
			opacity 120ms ease;
	}

	.view-tab.is-pending {
		opacity: 0.55;
	}

	.view-tab:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -1px;
	}

	.view-add {
		position: relative;
		z-index: 1;
		display: grid;
		width: 24px;
		height: 24px;
		flex: none;
		margin-left: 3px;
		place-items: center;
		border-radius: 7px;
		color: var(--color-quiet);
		text-decoration: none;
		opacity: 0.7;
		transition:
			background-color 120ms ease,
			color 120ms ease,
			opacity 120ms ease,
			transform 100ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.view-add::before {
		content: '';
		position: absolute;
		top: 3px;
		bottom: 3px;
		left: -4px;
		width: 1px;
		background: color-mix(in oklab, var(--color-warm) 58%, transparent);
	}

	.view-add:active {
		transform: scale(0.92);
	}

	.view-add:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.view-toolbar {
		display: flex;
		flex: 0 1 auto;
		min-width: 0;
		align-items: center;
		margin-left: auto;
		gap: 10px;
	}

	.view-toolbar-meta {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 8px;
		overflow: hidden;
	}

	.view-filter {
		display: inline-flex;
		min-width: 0;
		max-width: 210px;
		align-items: center;
		gap: 5px;
		padding: 2px 6px;
		overflow: hidden;
		border: 1px solid var(--color-chip-line);
		border-radius: 4px;
		background: var(--color-chip);
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 9px;
		line-height: 1.35;
	}

	.view-filter span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.view-warning {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 6px;
		border: 1px solid color-mix(in oklab, var(--color-alert) 22%, var(--color-line));
		border-radius: 4px;
		background: color-mix(in oklab, var(--color-alert) 4%, var(--color-paper));
		color: var(--color-alert-strong);
		font-size: 9.5px;
		white-space: nowrap;
	}

	.view-hidden {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		color: var(--color-quiet);
		font-size: 10px;
		white-space: nowrap;
		cursor: help;
	}

	.view-hidden :global(svg) {
		flex: none;
		opacity: 0.75;
	}

	.view-count {
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		line-height: 1.3;
		white-space: nowrap;
	}

	.view-count-number {
		color: var(--color-muted);
		font-variant-numeric: tabular-nums;
	}

	.view-total {
		margin-left: 3px;
		opacity: 0.7;
	}

	.view-progress {
		position: absolute;
		right: var(--board-inset);
		bottom: 0;
		left: var(--board-inset);
		z-index: 4;
		height: 1.5px;
		overflow: hidden;
		pointer-events: none;
	}

	.view-progress span {
		display: block;
		width: 34%;
		height: 100%;
		border-radius: 2px;
		background: var(--color-brand-strong);
		animation: view-sweep 1150ms linear infinite;
	}

	@keyframes view-sweep {
		from {
			transform: translateX(-110%);
		}
		to {
			transform: translateX(400%);
		}
	}

	.toolbar-label {
		color: var(--color-quiet);
		font-size: 8.5px;
		font-weight: 600;
		letter-spacing: 0.08em;
		line-height: 1;
		text-transform: uppercase;
	}

	.toolbar-select {
		height: 28px;
		max-width: 230px;
		padding: 0 22px 0 7px;
		border: 1px solid var(--color-line);
		border-radius: 5px;
		background-color: color-mix(in oklab, var(--color-paper) 72%, transparent);
		color: var(--color-ink);
		font-family: inherit;
		font-size: 11.5px;
		cursor: pointer;
	}

	.toolbar-select:focus-visible {
		outline: 2px solid color-mix(in oklab, var(--color-brand) 40%, transparent);
		outline-offset: 1px;
	}

	.toolbar-form {
		display: flex;
	}

	.toolbar-action,
	.toolbar-primary {
		display: inline-flex;
		height: 28px;
		align-items: center;
		justify-content: center;
		gap: 5px;
		padding: 0 9px;
		border-radius: 5px;
		font-family: inherit;
		font-size: 11.5px;
		font-weight: 500;
		text-decoration: none;
		cursor: pointer;
		white-space: nowrap;
		transition:
			background-color 120ms ease,
			border-color 120ms ease,
			color 120ms ease,
			transform 100ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.toolbar-action:active:not(:disabled),
	.toolbar-primary:active {
		transform: scale(0.96);
	}

	.toolbar-icon {
		display: inline-flex;
	}

	.toolbar-action {
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-muted);
	}

	.toolbar-action.is-icon-compact {
		width: 28px;
		padding: 0;
	}

	.toolbar-action.is-quiet {
		border-color: transparent;
		background: transparent;
		color: var(--color-brand-deep);
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.toolbar-action:disabled {
		cursor: default;
		opacity: 0.55;
	}

	.toolbar-primary {
		border: 1px solid transparent;
		background: transparent;
		color: var(--color-muted);
	}

	.toolbar-action:focus-visible,
	.toolbar-primary:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.is-spinning {
		animation: spin 900ms linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.board-note {
		margin: 8px var(--board-inset) 0;
		padding: 6px 12px;
		border: 1px solid color-mix(in oklab, var(--color-line) 72%, transparent);
		border-radius: 10px;
		background: color-mix(in oklab, var(--color-paper) 72%, transparent);
		color: var(--color-quiet);
		font-size: 10.5px;
		line-height: 1.5;
	}

	.board-note.is-warning {
		border-color: color-mix(in oklab, var(--color-alert) 20%, var(--color-line));
		background: color-mix(in oklab, var(--color-alert) 5%, var(--color-paper));
		color: var(--color-alert-strong);
	}

	.board-toast-anchor {
		position: absolute;
		bottom: 20px;
		left: 50%;
		z-index: 20;
		width: max-content;
		max-width: min(460px, calc(100% - 40px));
		transform: translateX(-50%);
		pointer-events: none;
	}

	.board-toast {
		display: flex;
		max-width: 100%;
		align-items: center;
		gap: 7px;
		padding: 7px 12px;
		border: 1px solid var(--color-warm);
		border-radius: 999px;
		background: var(--color-paper);
		box-shadow: 0 4px 18px -10px rgb(16 16 16 / 0.25);
		color: var(--color-muted);
		font-size: 11px;
		line-height: 1.4;
		pointer-events: auto;
	}

	.board-toast :global(svg) {
		flex: none;
	}

	.board-toast.is-error {
		border-color: color-mix(in oklab, var(--color-alert) 28%, var(--color-warm));
		color: var(--color-alert-strong);
	}

	.board-toast button {
		display: inline-flex;
		flex: none;
		padding: 2px;
		border: 0;
		border-radius: 3px;
		background: transparent;
		color: inherit;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			opacity 120ms ease;
	}

	.board-toast button:hover {
		background: color-mix(in oklab, currentColor 8%, transparent);
	}

	.board-scroll {
		display: flex;
		min-height: 0;
		flex: 1;
		padding: 0 var(--board-inset);
	}

	.view-sheet {
		display: flex;
		min-height: 0;
		flex: 1;
		margin: 4px var(--board-inset) 16px;
		overflow: hidden;
		border: 1px solid color-mix(in oklab, var(--color-warm) 88%, white);
		border-radius: 16px;
		background: color-mix(in oklab, var(--color-paper) 64%, transparent);
	}

	.board-columns {
		--board-column-width: 312px;
		--carousel-inset: max(8px, calc((100% - var(--board-column-width)) / 2));
		--carousel-edge-fade: 52px;
		position: relative;
		display: flex;
		width: 100%;
		min-height: 0;
		flex: 1;
		align-items: stretch;
		gap: 16px;
		padding: 4px var(--carousel-inset) 16px;
		overflow-x: auto;
		overflow-y: hidden;
		overscroll-behavior-x: contain;
		scroll-snap-type: x mandatory;
		/* Columns are rotated around their own centres into one shared
		   perspective; the front column is flat, its neighbours fan away. */
		perspective: 1600px;
		perspective-origin: 50% 45%;
		/* Let the edge columns disappear into the board instead of ending on a
		   cut. The mask keeps the middle fully opaque. */
		-webkit-mask-image: linear-gradient(
			to right,
			transparent 0,
			#000 var(--carousel-edge-fade),
			#000 calc(100% - var(--carousel-edge-fade)),
			transparent 100%
		);
		mask-image: linear-gradient(
			to right,
			transparent 0,
			#000 var(--carousel-edge-fade),
			#000 calc(100% - var(--carousel-edge-fade)),
			transparent 100%
		);
	}

	.board-columns.is-busy {
		opacity: 0.85;
		transition: opacity 160ms ease;
	}

	/* A card drag auto-scrolls this strip; snapping would fight the increments. */
	:global(html.card-dragging) .board-columns {
		scroll-snap-type: none;
	}

	.board-column {
		position: relative;
		display: flex;
		width: var(--board-column-width);
		min-width: var(--board-column-width);
		flex-direction: column;
		min-height: 0;
		border: 1px solid color-mix(in oklab, var(--color-warm) 88%, white);
		border-radius: 16px;
		background: color-mix(in oklab, var(--color-paper) 42%, transparent);
		scroll-snap-align: center;
		transform-origin: 50% 50%;
		will-change: transform;
		transition:
			border-color 140ms ease-out,
			background-color 140ms ease-out;
	}

	/* Depth shading: the edge turning away from the viewer darkens, while its
	   inner edge stays clear. The action drives the side and strength. */
	.carousel-shade {
		position: absolute;
		inset: 0;
		z-index: 5;
		border-radius: inherit;
		pointer-events: none;
		opacity: 0;
	}

	.carousel-shade.left {
		background: linear-gradient(to left, transparent 0%, rgb(52 38 24 / 0.26) 100%);
	}

	.carousel-shade.right {
		background: linear-gradient(to right, transparent 0%, rgb(52 38 24 / 0.26) 100%);
	}

	.board-column.is-over {
		border-color: color-mix(in oklab, var(--color-brand) 55%, var(--color-warm));
		background: color-mix(in oklab, var(--color-brand) 6%, var(--color-canvas));
		/* A drop target should read at full strength even at the fan's edge. */
		opacity: 1 !important;
	}

	.board-column.is-over .carousel-shade {
		opacity: 0 !important;
	}

	@media (prefers-reduced-motion: reduce) {
		.board-column {
			opacity: 1 !important;
			transform: none !important;
			will-change: auto;
		}

		.carousel-shade {
			display: none;
		}
	}

	.column-head {
		display: flex;
		height: 36px;
		min-height: 36px;
		align-items: center;
		gap: 8px;
		padding: 0 14px;
	}

	.column-dot {
		width: 6px;
		height: 6px;
		flex: none;
		border-radius: 2px;
		background: var(--dot);
	}

	.column-name {
		overflow: hidden;
		color: var(--color-quiet);
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.01em;
		line-height: 1.3;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.column-count {
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-variant-numeric: tabular-nums;
	}

	.column-saving {
		display: inline-flex;
		margin-left: -1px;
		color: var(--color-brand-deep);
	}

	.column-add {
		display: grid;
		width: 24px;
		height: 24px;
		margin-left: auto;
		place-items: center;
		border: 0;
		border-radius: 5px;
		background: transparent;
		color: var(--color-quiet);
		cursor: pointer;
		opacity: 0.5;
		transition:
			background-color 120ms ease,
			color 120ms ease,
			opacity 120ms ease,
			transform 100ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.column-add:active {
		transform: scale(0.92);
	}

	.column-add:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.board-column:focus-within .column-add {
		opacity: 1;
	}

	.column-cards {
		display: flex;
		min-height: 0;
		flex: 1;
		flex-direction: column;
		gap: 10px;
		/* The card ring paints 5px outside the border; the top inset has to
		   clear it or the first card's hover reads as a clipped edge. */
		padding: 6px 14px 14px;
		overflow-y: auto;
		/* Vertical wheel stays in the column; horizontal wheel chains out to
		   the board so a trackpad swipe over a card still pans sideways. */
		overscroll-behavior-x: auto;
		overscroll-behavior-y: contain;
		scrollbar-width: thin;
		scrollbar-color: var(--color-warm) transparent;
	}

	.board-card {
		position: relative;
		flex: none;
		border-radius: 16px;
		outline: none;
		user-select: none;
		transition: opacity 140ms ease;
	}

	.board-card:focus-visible {
		box-shadow:
			0 0 0 2px var(--color-paper),
			0 0 0 4px color-mix(in oklab, var(--color-brand) 65%, transparent);
	}

	.board-card.can-drag {
		cursor: grab;
	}

	.board-card.can-drag:active {
		cursor: grabbing;
	}

	.board-card.is-dragging {
		opacity: 0.28;
	}

	.board-card.is-dragging :global(.issue-card) {
		transform: none !important;
	}

	.board-card.is-moving :global(.issue-card) {
		cursor: progress;
	}

	.board-card.is-arriving :global(.issue-card) {
		animation: card-land 220ms cubic-bezier(0.23, 1, 0.32, 1) 120ms backwards;
	}

	@keyframes card-land {
		from {
			opacity: 0;
			transform: translateY(-5px) scale(0.994);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	.column-empty {
		display: flex;
		width: 100%;
		height: 60px;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 3px;
		border: 1px dashed color-mix(in oklab, var(--color-warm) 78%, transparent);
		border-radius: 12px;
		background: transparent;
		color: var(--color-quiet);
		font-family: inherit;
		font-size: 11px;
		cursor: pointer;
		transition:
			border-color 120ms ease-out,
			background-color 120ms ease-out;
	}

	.column-empty:active {
		background: color-mix(in oklab, var(--color-brand) 7%, transparent);
	}

	.column-empty-action {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		color: var(--color-brand-deep);
		font-weight: 500;
	}

	.column-empty:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	/* The board chrome has one stable two-line shape at every pane width:
	   identity and actions, then the view strip and its meta. Resizing the split
	   never moves the tabs or changes the header height. Widths are class-driven
	   (see the ResizeObserver above); container queries made WebKit recalculate
	   every card's style on every split-drag frame. */
	.project-board.is-tight .view-hidden {
		display: none;
	}

	.project-board.is-tight .view-filter {
		max-width: 140px;
	}

	/* Grouping context is the first thing to go when the chrome gets tight;
	   the column labels already spell the field's options out. */
	.project-board.is-condensed .project-subtitle {
		display: none;
	}

	/* At the narrow end the project switch and row actions give the title back
	   its room instead of letting the identity collapse to a number. */
	.project-board.is-narrow .toolbar-select {
		max-width: 130px;
	}

	.project-board.is-narrow .toolbar-primary {
		gap: 0;
		padding-inline: 9px;
		font-size: 0;
	}

	@media (max-width: 767px), (max-height: 540px) {
		.project-header {
			gap: 2px 10px;
			padding: 7px var(--board-inset) 3px;
		}

		.project-title {
			font-size: 12.5px;
		}

		.project-subtitle {
			display: none;
		}

		.project-link {
			width: 28px;
			height: 28px;
			margin: -6px;
		}

		.toolbar-action.is-icon-compact {
			width: 36px;
			height: 36px;
		}

		.view-tabs {
			border-radius: 13px;
		}

		.view-tab {
			height: 34px;
			font-size: 12px;
		}

		/* Concentric at the larger mobile metrics: 10px tab inside 13px tray. */
		.view-tab,
		.view-tab-thumb {
			border-radius: 10px;
		}

		.tab-ghost {
			border-radius: 10px;
			font-size: 12px;
		}

		/* Match the graph legend, which steps aside on the same breakpoint. */
		.view-count {
			display: none;
		}

		.view-filter {
			max-width: 120px;
		}

		.toolbar-select {
			max-width: 170px;
			height: 36px;
			font-size: 16px;
		}

		.toolbar-action,
		.toolbar-primary {
			height: 36px;
		}

		.view-sheet {
			margin: 2px var(--board-inset) 12px;
			border-radius: 14px;
		}

		.board-column {
			width: min(312px, calc(100vw - 2 * var(--board-inset)));
			min-width: min(312px, calc(100vw - 2 * var(--board-inset)));
		}

		.board-note {
			margin: 8px var(--board-inset) 0;
			padding-inline: 10px;
		}
	}

	.column-empty.is-readonly {
		cursor: default;
		opacity: 0.7;
	}

	@media (hover: hover) and (pointer: fine) {
		.state-primary:hover {
			background: #242424;
		}

		.state-secondary:hover,
		.toolbar-action:hover:not(:disabled) {
			background: var(--color-chip);
		}

		.toolbar-action.is-quiet:hover:not(:disabled) {
			background: transparent;
		}

		.toolbar-primary:hover {
			background: var(--color-chip);
			color: var(--color-ink);
		}

		.column-add:hover,
		.board-column:hover .column-add {
			background: var(--color-chip);
			color: var(--color-ink);
			opacity: 1;
		}

		.view-tab:not(.is-active):hover {
			background: rgb(255 253 250 / 0.48);
			color: var(--color-ink);
		}

		.view-tab:not(.is-active):hover .view-tab-icon {
			color: var(--color-muted);
		}

		.view-tab:hover .view-tab-grip {
			color: var(--color-muted);
			opacity: 0.85;
		}

		.view-tab.is-active:hover .view-tab-grip {
			color: var(--color-brand-deep);
		}

		.view-add:hover {
			background: var(--color-chip);
			color: var(--color-ink);
			opacity: 1;
		}

		.project-link:hover {
			background: var(--color-chip);
			color: var(--color-ink);
		}

		.column-empty:hover {
			border-color: var(--color-brand);
			background: color-mix(in oklab, var(--color-brand) 4%, transparent);
		}
	}

	@media (pointer: coarse) {
		.view-tab {
			height: 36px;
		}

		.view-add {
			width: 30px;
			height: 30px;
		}

		.column-add {
			width: 34px;
			height: 34px;
			opacity: 1;
		}

		.column-empty {
			height: 68px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.board-column,
		.board-card,
		.board-columns,
		.view-tab,
		.view-tab-grip,
		.view-tab-thumb,
		.view-add,
		.column-empty,
		.toolbar-action,
		.toolbar-primary,
		.project-link,
		.state-primary,
		.state-secondary,
		.column-add {
			transition: none;
		}

		.toolbar-action:active:not(:disabled),
		.toolbar-primary:active,
		.state-primary:active,
		.state-secondary:active,
		.column-add:active,
		.view-add:active,
		.view-tab:active,
		.project-link:active {
			transform: none;
		}

		.board-card.is-arriving :global(.issue-card) {
			animation: none;
		}

		.view-progress span {
			width: 100%;
			opacity: 0.55;
			animation: none;
		}

		.is-spinning {
			animation: none;
		}
	}
</style>
