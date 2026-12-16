<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { cubicOut, linear } from 'svelte/easing';
	import { MediaQuery } from 'svelte/reactivity';
	import { fade } from 'svelte/transition';
	import type { TransitionConfig } from 'svelte/transition';
	import { Issue, Ring } from 'loadsv';
	import { browser } from '$app/env';
	import { resolve } from '$app/paths';
	import AuthControls from '#lib/auth/AuthControls.svelte';
	import GithubCatButton from '#lib/auth/GithubCatButton.svelte';
	import { session } from '#lib/auth/session.svelte.ts';
	import mark from '#lib/assets/unblock-mark.svg';
	import CommandPalette from '#lib/board/CommandPalette.svelte';
	import { NO_ITERATION } from '#lib/board/graph.ts';
	import type { BoardCounts, FilterOptions } from '#lib/board/graph.ts';
	import type { FetchScope, ProjectIterations } from '#lib/github';
	import Drawer from '#lib/ui/Drawer.svelte';
	import Icon from '#lib/ui/Icon.svelte';

	type MenuId = 'scope' | 'milestone' | 'iteration' | 'assignee' | 'stats' | 'account';

	interface FloatPosition {
		x: number;
		y: number;
	}

	interface DockMorphStart {
		left: string;
		top: string;
		width: string;
		height: string;
		transform: string;
		borderRadius: string;
		borderTopWidth: string;
		borderRightColor: string;
		borderBottomWidth: string;
		borderLeftWidth: string;
		boxShadow: string;
		compact: boolean;
		dense: boolean;
	}

	interface Props {
		owner: string;
		repo: string;
		scope: FetchScope;
		milestones: string[];
		iterations: string[];
		assignees: string[];
		hasOpenPR: boolean;
		options: FilterOptions;
		projectIterations: ProjectIterations;
		counts: BoardCounts | null;
		warnings: string[];
		loading: boolean;
		refreshing: boolean;
		progress: string;
		updatedAt: string | null;
		authNext: string;
		onscopechange: (scope: FetchScope) => void;
		onmilestoneschange: (value: string[]) => void;
		oniterationschange: (value: string[]) => void;
		onassigneeschange: (value: string[]) => void;
		onhasprchange: (value: boolean) => void;
		onrefresh: () => void;
		onsignout: () => void | Promise<void>;
		/** In-scope issues for quick search. */
		issueIndex?: { number: number; title: string; state: 'open' | 'closed' }[];
		onissueselect?: (issueNumber: number) => void;
		/** Called just before the rail detaches from or rejoins the board layout. */
		onfloatmodechange?: (nextFloating: boolean) => void;
	}

	let {
		owner,
		repo,
		scope,
		milestones,
		iterations,
		assignees,
		hasOpenPR,
		options,
		projectIterations,
		counts,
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
		onfloatmodechange
	}: Props = $props();

	const MENU_GAP = 14;
	const VIEWPORT_PAD = 12;
	const RAIL_COLLAPSED_KEY = 'unblock:rail-collapsed';
	const RAIL_FLOATING_KEY = 'unblock:rail-floating';
	const RAIL_FLOAT_POSITION_KEY = 'unblock:rail-float-position';
	const RAIL_FLOAT_WIDTH_KEY = 'unblock:rail-float-width';
	const RAIL_FLOAT_HEIGHT_KEY = 'unblock:rail-float-height';
	const RAIL_FLOAT_EDGE_PAD = 8;
	const RAIL_BUBBLE_SIZE = 52;
	const RAIL_FLOAT_MIN_WIDTH = 240;
	const RAIL_FLOAT_MAX_WIDTH = 520;
	const RAIL_FLOAT_MIN_HEIGHT = 330;
	const RAIL_FLOAT_COMPACT_BELOW = 460;
	const RAIL_FLOAT_DENSE_BELOW = 400;
	const RAIL_DOCK_TRIGGER = 28;
	const FLOATING_DECELERATION = 0.99;
	const FLOATING_SPRING_RESPONSE = 0.4;
	const DOCK_MORPH_MS = 280;
	const DOCK_MORPH_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
	const DOCK_SETTLE_MS = 180;
	const DOCK_SETTLE_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';
	const DOCK_MORPH_CLEANUP_MS = 360;
	const DOCK_PROMOTE_CLEANUP_MS = 220;
	const motion = new MediaQuery('(prefers-reduced-motion: reduce)', false);
	const compact = new MediaQuery('(max-width: 767px), (max-height: 540px)', false);
	const updatedTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
	const updatedDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
	let isMobile = $derived(compact.current);

	/**
	 * The collapsed flag is mirrored onto `<html>` (see app.html), so the rail
	 * paints in its resting width before hydration and never flashes open.
	 */
	let collapsed = $state(
		browser ? document.documentElement.classList.contains('rail-collapsed') : false
	);
	let railCollapsed = $derived(collapsed && !isMobile);
	let floating = $state(
		browser ? document.documentElement.classList.contains('rail-floating') : false
	);
	let railFloating = $derived(floating && !isMobile);
	let floatPos = $state<FloatPosition>(initialFloatPosition());
	let floatWidth = $state(initialFloatWidth());
	let floatHeight = $state<number | null>(initialFloatHeight());
	let floatHeightCustom = readFloatHeight() !== null;
	let dockPreviewEl = $state<HTMLElement | null>(null);
	let dockMorphDensity = $state<{ compact: boolean; dense: boolean } | null>(null);
	let railStyle = $derived.by(() => {
		const parts: string[] = [];
		if (railFloating) {
			const gutter = railGutter();
			parts.push(`transform:translate3d(${floatPos.x - gutter}px, ${floatPos.y - gutter}px, 0)`);
		}
		parts.push(`--rail-float-width:${floatWidth}px`);
		if (floatHeight !== null) parts.push(`--rail-float-height:${floatHeight}px`);
		return parts.join(';');
	});
	let floatDensity = $derived.by(() => {
		if (!railFloating || railCollapsed) return 'regular';
		const height = floatHeight;
		if (height === null) return 'regular';
		if (height < RAIL_FLOAT_DENSE_BELOW) return 'dense';
		if (height < RAIL_FLOAT_COMPACT_BELOW) return 'compact';
		return 'regular';
	});
	let floatCondensed = $derived(floatDensity !== 'regular');
	let showCompact = $derived(dockMorphDensity ? dockMorphDensity.compact : floatCondensed);
	let showDense = $derived(dockMorphDensity ? dockMorphDensity.dense : floatDensity === 'dense');
	let panelOpen = $state(false);

	interface FloatDrag {
		pointerId: number;
		mode: 'grip' | 'bubble';
		handle: HTMLElement;
		startClientX: number;
		startClientY: number;
		originX: number;
		originY: number;
		width: number;
		height: number;
		moved: boolean;
		wasAnimating: boolean;
		samples: { x: number; y: number; t: number }[];
	}

	type ResizeEdge = 'left' | 'right' | 'top' | 'bottom';

	interface FloatResize {
		pointerId: number;
		handle: HTMLElement;
		edge: ResizeEdge;
		startClient: number;
		startSize: number;
		startX: number;
		startY: number;
		startCustom: boolean;
		moved: boolean;
		pendingClient: number | null;
	}

	let floatDrag: FloatDrag | null = null;
	let floatResize: FloatResize | null = null;
	let resizeFrame: number | null = null;
	let floatSpringFrame: number | null = null;
	let floatVisualX = 0;
	let floatVisualY = 0;
	let dockArmed = false;
	let dockTransitionCleanup: (() => void) | null = null;
	let dockTransitionToken = 0;
	let suppressBubbleClick = false;
	let suppressBubbleTimer: ReturnType<typeof setTimeout> | null = null;
	let menu = $state<MenuId | null>(null);
	let railHint = $derived(railCollapsed && menu === null);
	let shownMenu = $state<MenuId | null>(null);
	let menuTrigger = $state<HTMLElement | null>(null);
	let menuEl = $state<HTMLElement | null>(null);
	let menuStyle = $state('left:-9999px;top:-9999px;');
	let railEl = $state<HTMLElement | null>(null);
	let panelToggleEl = $state<HTMLButtonElement | null>(null);
	let paletteOpen = $state(false);
	let paletteOrigin = $state<{ x: number; y: number; width: number; height: number } | null>(null);
	let isApple = $state(false);
	let shortcut = $derived(isApple ? '⌘K' : 'Ctrl K');
	let alternateShortcut = $derived(isApple ? '⌘⌥K' : 'Ctrl Alt K');
	let shortcutHint = $derived(`Find an issue · ${shortcut}, ${alternateShortcut} or /`);
	let keyShortcuts = $derived(isApple ? 'Meta+K Meta+Alt+K /' : 'Control+K Control+Alt+K /');
	let dockShortcut = $derived(isApple ? '⌘\\' : 'Ctrl \\');
	let dockKeyShortcuts = $derived(isApple ? 'Meta+\\' : 'Control+\\');
	let dockLabel = $derived(railFloating ? 'Dock sidebar' : 'Float sidebar');
	let dockHint = $derived(`${dockLabel} · ${dockShortcut}`);

	onMount(() => {
		isApple = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
		const clampedWidth = clampFloatWidth(floatWidth);
		if (clampedWidth !== floatWidth) floatWidth = clampedWidth;
		if (floatHeightCustom && floatHeight !== null) {
			floatHeight = clampFloatHeight(floatHeight);
		}
		if (railFloating) {
			if (!floatHeightCustom || floatHeight === null) {
				const measured = measureFloatingNaturalHeight();
				if (measured) floatHeight = measured;
			}
			clampFloatNow(false);
		}
		const sync = (event: StorageEvent) => {
			if (
				event.key !== null &&
				event.key !== RAIL_COLLAPSED_KEY &&
				event.key !== RAIL_FLOATING_KEY &&
				event.key !== RAIL_FLOAT_POSITION_KEY &&
				event.key !== RAIL_FLOAT_WIDTH_KEY &&
				event.key !== RAIL_FLOAT_HEIGHT_KEY
			) {
				return;
			}
			if (event.key === null || event.key === RAIL_COLLAPSED_KEY) {
				const stored = readCollapsed();
				if (stored !== null && stored !== collapsed) {
					applyCollapsed(stored, false);
					if (stored) closeMenu(false);
				}
			}
			if (event.key === null || event.key === RAIL_FLOATING_KEY) {
				const storedFloat = readFloating();
				if (storedFloat !== null && storedFloat !== floating) {
					closeMenu(false);
					applyFloating(storedFloat, false);
				}
			}
			if (event.key === null || event.key === RAIL_FLOAT_WIDTH_KEY) {
				const storedWidth = readFloatWidth();
				if (storedWidth !== null && !floatResize && !floatDrag) {
					const next = clampFloatWidth(storedWidth);
					if (next !== floatWidth) applyFloatWidth(next, false);
				}
			}
			if (event.key === null || event.key === RAIL_FLOAT_HEIGHT_KEY) {
				if (!floatResize && !floatDrag) {
					const storedHeight = readFloatHeight();
					if (storedHeight !== null) {
						floatHeightCustom = true;
						applyFloatHeight(storedHeight, false);
					} else {
						resetFloatHeightPreference(false);
					}
				}
			}
			if (event.key === null || event.key === RAIL_FLOAT_POSITION_KEY) {
				const storedPos = readFloatPosition();
				if (storedPos && !floatDrag && !floatResize) {
					const size = railTargetSize(!railCollapsed);
					const clamped = clampFloatPosition(storedPos.x, storedPos.y, size.width, size.height);
					if (clamped.x !== floatPos.x || clamped.y !== floatPos.y) floatPos = clamped;
				}
			}
		};
		window.addEventListener('storage', sync);
		return () => window.removeEventListener('storage', sync);
	});

	onDestroy(() => {
		stopFloatSpring();
		cancelResizeFrame();
		clearSuppressBubble();
		finishDockTransition();
		if (floatDrag) detachFloatDrag(floatDrag);
		if (floatResize) detachFloatResize(floatResize);
		setDockArmed(false);
		document.documentElement.style.removeProperty('--rail-float-chrome-left');
	});

	$effect(() => {
		syncFloatChromeInset();
	});

	$effect(() => {
		const geometry = [railFloating, railCollapsed, floatPos.x, floatPos.y, floatWidth, floatHeight];
		if (geometry.length > 0) notifyRailGeometry();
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
				: session.error
					? 'Session check failed'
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

	function openPalette(trigger?: HTMLElement | null): void {
		closeMenu(false);
		const rect = trigger?.getBoundingClientRect();
		if (
			rect &&
			rect.width > 0 &&
			rect.height > 0 &&
			rect.bottom > 0 &&
			rect.right > 0 &&
			rect.top < window.innerHeight &&
			rect.left < window.innerWidth
		) {
			paletteOrigin = {
				x: rect.left + rect.width / 2,
				y: rect.top + rect.height / 2,
				width: rect.width,
				height: rect.height
			};
		} else {
			paletteOrigin = null;
		}
		if (isMobile) panelOpen = false;
		paletteOpen = true;
	}

	function selectFromPalette(issueNumber: number): void {
		paletteOpen = false;
		closeMenu(false);
		if (isMobile) panelOpen = false;
		onissueselect?.(issueNumber);
	}

	let menuTitle = $derived.by(() => {
		switch (shownMenu) {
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

	// Svelte validates the transition signature even though these are property-only.
	function popIn(node: Element): TransitionConfig {
		void node;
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

	function popOut(node: Element): TransitionConfig {
		void node;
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

	/** `null` means storage is unavailable; callers leave the rail alone. */
	function readCollapsed(): boolean | null {
		try {
			return localStorage.getItem(RAIL_COLLAPSED_KEY) === '1';
		} catch {
			return null;
		}
	}

	/**
	 * Apply a width without persisting it when `persist` is false: the search
	 * peek should not overwrite a deliberately collapsed workspace.
	 */
	function applyCollapsed(value: boolean, persist = true): void {
		finishDockTransition();
		if (value !== collapsed) {
			settleActiveFloatMotion();
		}
		if (value !== collapsed && railFloating && !value) {
			if (!floatHeightCustom || floatHeight === null) {
				const measured = measureFloatingNaturalHeight();
				if (measured) floatHeight = measured;
			}
			const size = railTargetSize(true);
			const clamped = clampFloatPosition(floatPos.x, floatPos.y, size.width, size.height);
			if (clamped.x !== floatPos.x || clamped.y !== floatPos.y) {
				floatPos = clamped;
				writeFloatPosition(clamped);
			}
		}
		collapsed = value;
		document.documentElement.classList.toggle('rail-collapsed', value);
		if (!persist) return;
		try {
			localStorage.setItem(RAIL_COLLAPSED_KEY, value ? '1' : '0');
		} catch {
			// A blocked storage API should not block collapsing the rail.
		}
	}

	function toggleCollapsed(): void {
		closeMenu(false);
		applyCollapsed(!collapsed);
	}

	/** `null` means storage is unavailable; callers leave the rail docked. */
	function readFloating(): boolean | null {
		try {
			return localStorage.getItem(RAIL_FLOATING_KEY) === '1';
		} catch {
			return null;
		}
	}

	function applyFloating(value: boolean, persist = true): void {
		if (value !== floating) {
			const fromDrag = !value && dockArmed;
			finishDockTransition();
			settleActiveFloatMotion();
			const morphStart =
				!value && floating && !isMobile && !motion.current && !fromDrag ? captureDockMorph() : null;
			if (value) {
				const nextWidth = clampFloatWidth(floatWidth);
				if (nextWidth !== floatWidth) {
					floatWidth = nextWidth;
					writeFloatWidth(nextWidth);
				}
				if (floatHeightCustom && floatHeight !== null) {
					floatHeight = clampFloatHeight(floatHeight);
				} else {
					const measured = measureFloatingNaturalHeight();
					if (measured) floatHeight = measured;
				}
				const size = railTargetSize(!collapsed);
				const clamped = clampFloatPosition(floatPos.x, floatPos.y, size.width, size.height);
				if (clamped.x !== floatPos.x || clamped.y !== floatPos.y) {
					floatPos = clamped;
					writeFloatPosition(clamped);
				}
			}
			onfloatmodechange?.(value);
			floating = value;
			const rail = railEl;
			if (!value && !isMobile && !motion.current && rail) {
				rail.classList.add('is-docking');
				document.documentElement.classList.toggle('rail-floating', false);
				const token = ++dockTransitionToken;
				if (fromDrag) {
					startDockPromote(rail, token);
				} else if (morphStart) {
					void tick().then(() => startDockMorph(rail, morphStart, token));
				} else {
					finishDockTransition();
				}
			} else {
				document.documentElement.classList.toggle('rail-floating', value);
			}
		}
		if (!persist) return;
		try {
			localStorage.setItem(RAIL_FLOATING_KEY, value ? '1' : '0');
		} catch {
			// A blocked storage API should not block floating the rail.
		}
	}

	function toggleFloating(): void {
		if (isMobile) return;
		closeMenu(false);
		applyFloating(!floating);
	}

	function railGutter(): number {
		if (!browser) return 10;
		const value = Number.parseFloat(
			getComputedStyle(document.documentElement).getPropertyValue('--rail-float-gutter')
		);
		return Number.isFinite(value) ? value : 10;
	}

	function railExpandedWidth(): number {
		if (!browser) return 300;
		const value = Number.parseFloat(
			getComputedStyle(document.documentElement).getPropertyValue('--rail-expanded-width')
		);
		return Number.isFinite(value) ? value : 300;
	}

	function syncFloatChromeInset(): void {
		if (!browser) return;
		const root = document.documentElement;
		if (!railFloating || railCollapsed) {
			root.style.removeProperty('--rail-float-chrome-left');
			return;
		}
		const width = floatWidth;
		if (floatPos.x + width / 2 < window.innerWidth / 2) {
			root.style.setProperty('--rail-float-chrome-left', `${Math.round(floatPos.x + width)}px`);
		} else {
			root.style.removeProperty('--rail-float-chrome-left');
		}
	}

	function notifyRailGeometry(): void {
		if (!browser) return;
		window.dispatchEvent(new CustomEvent('unblock:railgeometry'));
	}

	function readFloatWidth(): number | null {
		if (!browser) return null;
		try {
			const raw = localStorage.getItem(RAIL_FLOAT_WIDTH_KEY);
			if (!raw) return null;
			const value = Number.parseFloat(raw);
			return Number.isFinite(value) ? value : null;
		} catch {
			return null;
		}
	}

	function initialFloatWidth(): number {
		const stored = readFloatWidth();
		if (stored !== null) {
			return browser ? clampFloatWidth(stored) : stored;
		}
		return railExpandedWidth();
	}

	function writeFloatWidth(width: number): void {
		try {
			localStorage.setItem(RAIL_FLOAT_WIDTH_KEY, String(Math.round(width)));
		} catch {
			// A blocked storage API should not block resizing the floating rail.
		}
	}

	function clampFloatWidth(width: number): number {
		if (!browser)
			return Math.min(RAIL_FLOAT_MAX_WIDTH, Math.max(RAIL_FLOAT_MIN_WIDTH, Math.round(width)));
		const maxViewport = Math.max(
			RAIL_FLOAT_MIN_WIDTH,
			Math.min(RAIL_FLOAT_MAX_WIDTH, window.innerWidth - RAIL_FLOAT_EDGE_PAD * 2)
		);
		return Math.min(maxViewport, Math.max(RAIL_FLOAT_MIN_WIDTH, Math.round(width)));
	}

	function maxFloatWidthAt(x: number): number {
		if (!browser) return RAIL_FLOAT_MAX_WIDTH;
		return Math.max(
			RAIL_FLOAT_MIN_WIDTH,
			Math.min(RAIL_FLOAT_MAX_WIDTH, window.innerWidth - RAIL_FLOAT_EDGE_PAD - x)
		);
	}

	function applyFloatWidth(rawWidth: number, persist = true): void {
		const width = clampFloatWidth(rawWidth);
		if (width === floatWidth) {
			if (persist) writeFloatWidth(width);
			return;
		}
		floatWidth = width;
		if (railFloating && !railCollapsed) {
			const size = railTargetSize(true);
			const clamped = clampFloatPosition(floatPos.x, floatPos.y, size.width, size.height);
			if (clamped.x !== floatPos.x || clamped.y !== floatPos.y) {
				floatPos = clamped;
				writeFloatPosition(clamped);
			}
		}
		if (persist) writeFloatWidth(width);
	}

	function readFloatHeight(): number | null {
		if (!browser) return null;
		try {
			const raw = localStorage.getItem(RAIL_FLOAT_HEIGHT_KEY);
			if (!raw) return null;
			const value = Number.parseFloat(raw);
			return Number.isFinite(value) ? value : null;
		} catch {
			return null;
		}
	}

	function initialFloatHeight(): number | null {
		const stored = readFloatHeight();
		if (stored === null) return null;
		return browser ? clampFloatHeight(stored) : stored;
	}

	function writeFloatHeight(height: number): void {
		try {
			localStorage.setItem(RAIL_FLOAT_HEIGHT_KEY, String(Math.round(height)));
		} catch {
			// A blocked storage API should not block resizing the floating rail.
		}
	}

	function clearFloatHeightPreference(): void {
		try {
			localStorage.removeItem(RAIL_FLOAT_HEIGHT_KEY);
		} catch {
			// Storage is optional.
		}
	}

	function maxFloatHeight(): number {
		if (!browser) return 600;
		return Math.max(RAIL_FLOAT_MIN_HEIGHT, window.innerHeight - railGutter() * 2);
	}

	function maxFloatHeightAt(y: number): number {
		if (!browser) return 600;
		return Math.max(RAIL_FLOAT_MIN_HEIGHT, window.innerHeight - RAIL_FLOAT_EDGE_PAD - y);
	}

	function clampFloatHeight(height: number): number {
		return Math.min(maxFloatHeight(), Math.max(RAIL_FLOAT_MIN_HEIGHT, Math.round(height)));
	}

	function applyFloatHeight(rawHeight: number, persist = true): void {
		const height = clampFloatHeight(rawHeight);
		if (height === floatHeight) {
			if (persist) {
				floatHeightCustom = true;
				writeFloatHeight(height);
			}
			return;
		}
		floatHeight = height;
		if (railFloating && !railCollapsed) {
			const size = railTargetSize(true);
			const clamped = clampFloatPosition(floatPos.x, floatPos.y, size.width, size.height);
			if (clamped.x !== floatPos.x || clamped.y !== floatPos.y) {
				floatPos = clamped;
				writeFloatPosition(clamped);
			}
		}
		if (persist) {
			floatHeightCustom = true;
			writeFloatHeight(height);
		}
	}

	function resetFloatHeightPreference(persist = true): void {
		floatHeightCustom = false;
		if (persist) clearFloatHeightPreference();
		const regular = measureRegularNaturalHeight();
		if (!regular) return;
		const next = clampFloatHeight(regular);
		floatHeight = next;
		if (railFloating && !railCollapsed) {
			const size = railTargetSize(true);
			const clamped = clampFloatPosition(floatPos.x, floatPos.y, size.width, size.height);
			if (clamped.x !== floatPos.x || clamped.y !== floatPos.y) {
				floatPos = clamped;
				writeFloatPosition(clamped);
			}
		}
	}

	function readFloatPosition(): FloatPosition | null {
		if (!browser) return null;
		try {
			const raw = localStorage.getItem(RAIL_FLOAT_POSITION_KEY);
			if (!raw) return null;
			const parsed: unknown = JSON.parse(raw);
			if (typeof parsed !== 'object' || parsed === null) return null;
			const { x, y } = parsed as Partial<FloatPosition>;
			if (
				typeof x !== 'number' ||
				typeof y !== 'number' ||
				!Number.isFinite(x) ||
				!Number.isFinite(y)
			) {
				return null;
			}
			return { x, y };
		} catch {
			return null;
		}
	}

	function initialFloatPosition(): FloatPosition {
		const stored = readFloatPosition();
		if (stored) return stored;
		const gutter = railGutter();
		return { x: gutter, y: gutter };
	}

	function writeFloatPosition(pos: FloatPosition): void {
		try {
			localStorage.setItem(
				RAIL_FLOAT_POSITION_KEY,
				JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) })
			);
		} catch {
			// A blocked storage API should not block moving the floating rail.
		}
	}

	function measureFloatingNaturalHeight(): number {
		const rail = railEl;
		if (!rail) return 0;
		const main = rail.querySelector<HTMLElement>('.rail-main');
		const head = rail.querySelector<HTMLElement>('.rail-head');
		const inner = rail.querySelector<HTMLElement>('.rail-sections-inner');
		const foot = rail.querySelector<HTMLElement>('.rail-foot');
		if (!main || !head || !inner || !foot) return 0;
		const mainStyle = getComputedStyle(main);
		const padding =
			(Number.parseFloat(mainStyle.paddingTop) || 0) +
			(Number.parseFloat(mainStyle.paddingBottom) || 0);
		const natural = head.offsetHeight + inner.scrollHeight + padding + foot.offsetHeight + 2;
		return Math.min(natural, maxFloatHeight());
	}

	/** Height the full regular layout wants, even while compact/dense is active. */
	function measureRegularNaturalHeight(): number {
		const rail = railEl;
		if (!rail) return measureFloatingNaturalHeight();
		const hadCompact = rail.classList.contains('is-compact');
		const hadDense = rail.classList.contains('is-dense');
		if (!hadCompact && !hadDense) return measureFloatingNaturalHeight();
		rail.classList.remove('is-compact', 'is-dense');
		const measured = measureFloatingNaturalHeight();
		rail.classList.toggle('is-compact', hadCompact);
		rail.classList.toggle('is-dense', hadDense);
		return measured;
	}

	function refreshFloatHeight(): void {
		if (!railFloating || floatHeightCustom) return;
		const measured = measureFloatingNaturalHeight();
		if (!measured) return;
		if (floatHeight === null || Math.abs(measured - floatHeight) > 0.5) {
			floatHeight = measured;
		}
	}

	function railTargetSize(expanded: boolean): { width: number; height: number } {
		if (!expanded) return { width: RAIL_BUBBLE_SIZE, height: RAIL_BUBBLE_SIZE };
		if (!browser) return { width: floatWidth, height: 600 };
		const maxHeight = maxFloatHeight();
		const measured = floatHeight ?? measureFloatingNaturalHeight();
		return { width: floatWidth, height: Math.min(measured || maxHeight, maxHeight) };
	}

	function clampFloatPosition(x: number, y: number, width: number, height: number): FloatPosition {
		const pad = RAIL_FLOAT_EDGE_PAD;
		const maxX = Math.max(pad, window.innerWidth - width - pad);
		const maxY = Math.max(pad, window.innerHeight - height - pad);
		return {
			x: Math.min(maxX, Math.max(pad, x)),
			y: Math.min(maxY, Math.max(pad, y))
		};
	}

	function clampFloatNow(persist = true): void {
		if (!railFloating) return;
		const size = railTargetSize(!railCollapsed);
		const next = clampFloatPosition(floatPos.x, floatPos.y, size.width, size.height);
		if (next.x === floatPos.x && next.y === floatPos.y) return;
		floatPos = next;
		if (persist) writeFloatPosition(next);
	}

	function stopFloatSpring(): void {
		if (floatSpringFrame === null) return;
		cancelAnimationFrame(floatSpringFrame);
		floatSpringFrame = null;
	}

	function clearSuppressBubble(): void {
		if (suppressBubbleTimer === null) return;
		clearTimeout(suppressBubbleTimer);
		suppressBubbleTimer = null;
	}

	function suppressNextBubbleClick(): void {
		suppressBubbleClick = true;
		clearSuppressBubble();
		suppressBubbleTimer = setTimeout(() => {
			suppressBubbleClick = false;
			suppressBubbleTimer = null;
		}, 320);
	}

	function setDragTransform(x: number, y: number): void {
		const rail = railEl;
		if (!rail) return;
		const dx = x - rail.offsetLeft;
		const dy = y - rail.offsetTop;
		rail.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
		notifyRailGeometry();
	}

	function floatViewportBounds(width: number, height: number) {
		const pad = RAIL_FLOAT_EDGE_PAD;
		return {
			minX: pad,
			maxX: Math.max(pad, window.innerWidth - width - pad),
			minY: pad,
			maxY: Math.max(pad, window.innerHeight - height - pad)
		};
	}

	function rubberBand(overshoot: number, size: number): number {
		const constant = 0.55;
		// Keep edge give proportional to the panel itself: a few pixels for the
		// tiny bubble, a comfortable pull for the full card, never off-screen.
		const dimension = Math.min(120, Math.max(14, size * 0.25));
		return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
	}

	function softenAxis(value: number, min: number, max: number, size: number): number {
		if (value < min) return min - rubberBand(min - value, size);
		if (value > max) return max + rubberBand(value - max, size);
		return value;
	}

	function settleActiveFloatMotion(disarmPreview = true): void {
		const active = floatDrag !== null || floatSpringFrame !== null;
		if (floatDrag) detachFloatDrag(floatDrag, !disarmPreview);
		stopFloatSpring();
		if (disarmPreview) setDockArmed(false);
		if (floatResize) {
			const resizing = floatResize;
			detachFloatResize(resizing);
			railEl?.classList.remove('is-resizing', 'is-resizing-y');
			const horizontal = resizing.edge === 'left' || resizing.edge === 'right';
			if (horizontal) {
				writeFloatWidth(floatWidth);
				if (floatPos.x !== resizing.startX || floatPos.y !== resizing.startY) {
					writeFloatPosition(floatPos);
				}
			} else if (resizing.moved && floatHeight !== null) {
				floatHeightCustom = true;
				writeFloatHeight(floatHeight);
				if (floatPos.x !== resizing.startX || floatPos.y !== resizing.startY) {
					writeFloatPosition(floatPos);
				}
			} else {
				floatHeightCustom = resizing.startCustom;
				floatHeight = resizing.startSize;
				floatPos = { x: resizing.startX, y: resizing.startY };
			}
		}
		if (!active) return;
		railEl?.classList.remove('is-dragging');
		const size = railTargetSize(!railCollapsed);
		const target = clampFloatPosition(floatVisualX, floatVisualY, size.width, size.height);
		floatVisualX = target.x;
		floatVisualY = target.y;
		floatPos = { x: Math.round(target.x), y: Math.round(target.y) };
		writeFloatPosition(floatPos);
	}

	function setDockArmed(next: boolean): void {
		if (dockArmed === next) return;
		dockArmed = next;
		document.documentElement.classList.toggle('rail-dock-armed', next);
	}

	function dockFloatingToEdge(): void {
		const rail = railEl;
		if (!rail) return;
		rail.classList.remove('is-dragging');
		applyFloating(false);
	}

	function sanitizeCloneTree(root: HTMLElement): void {
		for (const el of [root, ...root.querySelectorAll<HTMLElement>('*')]) {
			el.removeAttribute('id');
			el.removeAttribute('style');
			el.removeAttribute('inert');
			el.removeAttribute('tabindex');
			for (const attr of Array.from(el.attributes)) {
				if (attr.name.startsWith('aria-') || attr.name.startsWith('on')) {
					el.removeAttribute(attr.name);
				}
			}
		}
	}

	function captureDockMorph(): DockMorphStart | null {
		const rail = railEl;
		if (!rail) return null;
		const styles = getComputedStyle(rail);
		return {
			left: styles.left,
			top: styles.top,
			width: styles.width,
			height: styles.height,
			transform: styles.transform,
			borderRadius: styles.borderRadius,
			borderTopWidth: styles.borderTopWidth,
			borderRightColor: styles.borderRightColor,
			borderBottomWidth: styles.borderBottomWidth,
			borderLeftWidth: styles.borderLeftWidth,
			boxShadow: styles.boxShadow,
			compact: rail.classList.contains('is-compact'),
			dense: rail.classList.contains('is-dense')
		};
	}

	function finishDockTransition(): void {
		dockTransitionToken++;
		dockTransitionCleanup?.();
		dockTransitionCleanup = null;
		dockMorphDensity = null;
		railEl?.classList.remove('is-docking');
	}

	function startDockPromote(rail: HTMLElement, token: number): void {
		if (token !== dockTransitionToken) return;
		const animations: Animation[] = [];
		for (const child of rail.querySelectorAll<HTMLElement>('.rail-main, .rail-foot')) {
			animations.push(
				child.animate(
					[
						{ opacity: 0.55, filter: 'saturate(0.6) brightness(0.92)' },
						{ opacity: 1, filter: 'none' }
					],
					{ duration: DOCK_SETTLE_MS, easing: DOCK_SETTLE_EASE }
				)
			);
		}

		let timer: ReturnType<typeof setTimeout> | null = null;
		const finish = () => {
			if (token !== dockTransitionToken) return;
			finishDockTransition();
		};
		dockTransitionCleanup = () => {
			if (timer !== null) clearTimeout(timer);
			for (const animation of animations) animation.cancel();
		};
		timer = setTimeout(finish, DOCK_PROMOTE_CLEANUP_MS);
		if (animations.length) {
			Promise.all(animations.map((animation) => animation.finished)).then(finish, () => {});
		} else {
			finish();
		}
	}

	function startDockMorph(rail: HTMLElement, start: DockMorphStart, token: number): void {
		if (token !== dockTransitionToken) return;
		dockMorphDensity = { compact: start.compact, dense: start.dense };
		const targetWidth = railCollapsed ? 64 : railExpandedWidth();
		const targetHeight = window.innerHeight;
		const morph = rail.animate(
			[
				{
					left: start.left,
					top: start.top,
					width: start.width,
					height: start.height,
					transform: start.transform,
					borderRadius: start.borderRadius,
					borderTopWidth: start.borderTopWidth,
					borderRightColor: start.borderRightColor,
					borderBottomWidth: start.borderBottomWidth,
					borderLeftWidth: start.borderLeftWidth,
					boxShadow: start.boxShadow
				},
				{
					left: '0px',
					top: '0px',
					width: `${targetWidth}px`,
					height: `${targetHeight}px`,
					transform: 'translate3d(0px, 0px, 0px)',
					borderRadius: '0px',
					borderTopWidth: '0px',
					borderRightColor: 'rgba(255, 253, 250, 0.09)',
					borderBottomWidth: '0px',
					borderLeftWidth: '0px',
					boxShadow: 'none'
				}
			],
			{ duration: DOCK_MORPH_MS, easing: DOCK_MORPH_EASE, fill: 'forwards' }
		);

		let frame: number | null = null;
		const trackDensity = () => {
			frame = null;
			if (token !== dockTransitionToken) return;
			const height = rail.getBoundingClientRect().height;
			const compact = !railCollapsed && height < RAIL_FLOAT_COMPACT_BELOW;
			const dense = !railCollapsed && height < RAIL_FLOAT_DENSE_BELOW;
			if (
				!dockMorphDensity ||
				dockMorphDensity.compact !== compact ||
				dockMorphDensity.dense !== dense
			) {
				dockMorphDensity = { compact, dense };
			}
			if (height < targetHeight - 0.5 && morph.playState === 'running') {
				frame = requestAnimationFrame(trackDensity);
			}
		};
		frame = requestAnimationFrame(trackDensity);

		let timer: ReturnType<typeof setTimeout> | null = null;
		const finish = () => {
			if (token !== dockTransitionToken) return;
			finishDockTransition();
		};
		dockTransitionCleanup = () => {
			if (timer !== null) clearTimeout(timer);
			if (frame !== null) cancelAnimationFrame(frame);
			frame = null;
			morph.cancel();
		};
		timer = setTimeout(finish, DOCK_MORPH_CLEANUP_MS);
		morph.finished.then(finish, () => {});
	}

	function prepareDockPreview(): void {
		const preview = dockPreviewEl;
		if (!preview) return;
		const rail = railEl;
		const ghost = document.createElement('div');
		ghost.className = 'rail-dock-ghost';
		if (rail && !railCollapsed) {
			for (const selector of ['.rail-main', '.rail-foot']) {
				const source = rail.querySelector<HTMLElement>(selector);
				if (!source) continue;
				const clone = source.cloneNode(true) as HTMLElement;
				sanitizeCloneTree(clone);
				for (const control of clone.querySelectorAll(
					'.rail-grip, .rail-resize, .rail-resize-y, .rail-bubble'
				)) {
					control.remove();
				}
				ghost.appendChild(clone);
			}
		}
		if (!ghost.childElementCount) {
			const strip = document.createElement('div');
			strip.className = 'rail-dock-ghost-strip';
			const img = document.createElement('img');
			img.src = mark;
			img.alt = '';
			img.width = 22;
			img.height = 22;
			img.draggable = false;
			strip.appendChild(img);
			ghost.appendChild(strip);
		}
		preview.replaceChildren(ghost);
	}

	function pushFloatSample(x: number, y: number, t: number): void {
		if (!floatDrag) return;
		floatDrag.samples.push({ x, y, t });
		const cutoff = t - 100;
		while (floatDrag.samples.length > 1 && floatDrag.samples[0].t < cutoff) {
			floatDrag.samples.shift();
		}
	}

	function floatReleaseVelocity(samples: FloatDrag['samples']): { vx: number; vy: number } {
		if (samples.length < 2) return { vx: 0, vy: 0 };
		const first = samples[0];
		const last = samples[samples.length - 1];
		const elapsed = Math.max(1, last.t - first.t);
		return {
			vx: ((last.x - first.x) / elapsed) * 1000,
			vy: ((last.y - first.y) / elapsed) * 1000
		};
	}

	function beginFloatDrag(event: PointerEvent, mode: FloatDrag['mode']): void {
		if (!railFloating || isMobile) return;
		if (!event.isPrimary) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		if (floatDrag || floatResize) return;

		const rail = railEl;
		if (!rail) return;
		closeMenu(false);
		if (mode !== 'bubble') event.preventDefault();
		else {
			suppressBubbleClick = false;
			clearSuppressBubble();
		}
		prepareDockPreview();
		setDockArmed(false);
		const wasAnimating = floatSpringFrame !== null;
		stopFloatSpring();
		const rect = rail.getBoundingClientRect();
		floatVisualX = rect.left;
		floatVisualY = rect.top;
		rail.classList.add('is-dragging');
		setDragTransform(floatVisualX, floatVisualY);

		const handle = event.currentTarget instanceof HTMLElement ? event.currentTarget : rail;
		floatDrag = {
			pointerId: event.pointerId,
			mode,
			handle,
			startClientX: event.clientX,
			startClientY: event.clientY,
			originX: rect.left,
			originY: rect.top,
			width: rect.width,
			height: rect.height,
			moved: false,
			wasAnimating,
			samples: [{ x: event.clientX, y: event.clientY, t: event.timeStamp }]
		};
		try {
			handle.setPointerCapture(event.pointerId);
		} catch {
			// The pointer may already be gone.
		}
		window.addEventListener('pointermove', handleFloatPointerMove);
		window.addEventListener('pointerup', handleFloatPointerUp);
		window.addEventListener('pointercancel', handleFloatPointerCancel);
	}

	function handleFloatPointerMove(event: PointerEvent): void {
		const drag = floatDrag;
		if (!drag || event.pointerId !== drag.pointerId) return;
		if (!event.isPrimary) {
			finishFloatDrag(false);
			return;
		}
		const dx = event.clientX - drag.startClientX;
		const dy = event.clientY - drag.startClientY;
		if (!drag.moved && Math.hypot(dx, dy) > 3) {
			drag.moved = true;
		}
		const rawX = drag.originX + dx;
		const rawY = drag.originY + dy;
		const pushingIntoEdge = drag.originX > RAIL_DOCK_TRIGGER || dx <= -8;
		setDockArmed(drag.moved && rawX <= RAIL_DOCK_TRIGGER && pushingIntoEdge);
		const bounds = floatViewportBounds(drag.width, drag.height);
		const x = softenAxis(rawX, bounds.minX, bounds.maxX, drag.width);
		const y = softenAxis(rawY, bounds.minY, bounds.maxY, drag.height);
		floatVisualX = x;
		floatVisualY = y;
		setDragTransform(x, y);
		pushFloatSample(event.clientX, event.clientY, event.timeStamp);
		event.preventDefault();
	}

	function handleFloatPointerUp(event: PointerEvent): void {
		const drag = floatDrag;
		if (!drag || event.pointerId !== drag.pointerId) return;
		pushFloatSample(event.clientX, event.clientY, event.timeStamp);
		finishFloatDrag(true);
	}

	function handleFloatPointerCancel(event: PointerEvent): void {
		const drag = floatDrag;
		if (!drag || event.pointerId !== drag.pointerId) return;
		finishFloatDrag(false);
	}

	function detachFloatDrag(drag: FloatDrag, keepArmed = false): void {
		if (floatDrag === drag) floatDrag = null;
		if (!keepArmed) setDockArmed(false);
		window.removeEventListener('pointermove', handleFloatPointerMove);
		window.removeEventListener('pointerup', handleFloatPointerUp);
		window.removeEventListener('pointercancel', handleFloatPointerCancel);
		const handle = drag.handle;
		try {
			if (handle.hasPointerCapture(drag.pointerId)) handle.releasePointerCapture(drag.pointerId);
		} catch {
			// The capture may already have been released.
		}
	}

	function applyVisualAndCommit(x: number, y: number): void {
		const rail = railEl;
		const next = { x: Math.round(x), y: Math.round(y) };
		floatVisualX = next.x;
		floatVisualY = next.y;
		if (rail) {
			setDragTransform(next.x, next.y);
			rail.classList.remove('is-dragging');
		}
		floatPos = next;
		writeFloatPosition(next);
	}

	function capVelocity(value: number): number {
		if (!Number.isFinite(value)) return 0;
		return Math.max(-4000, Math.min(4000, value));
	}

	function projectedDistance(velocity: number): number {
		return (velocity / 1000) * (FLOATING_DECELERATION / (1 - FLOATING_DECELERATION));
	}

	function startFloatSpring(
		target: FloatPosition,
		velocity: { vx: number; vy: number },
		width: number,
		height: number,
		rail: HTMLElement
	): void {
		stopFloatSpring();
		rail.classList.add('is-dragging');
		const bounds = floatViewportBounds(width, height);
		const y0x = floatVisualX - target.x;
		const y0y = floatVisualY - target.y;
		const vx = capVelocity(velocity.vx);
		const vy = capVelocity(velocity.vy);
		const omega = (2 * Math.PI) / FLOATING_SPRING_RESPONSE;
		const start = performance.now();
		const step = (now: number): void => {
			const t = Math.max(0, (now - start) / 1000);
			const decay = Math.exp(-omega * t);
			const offsetX = (y0x + (vx + omega * y0x) * t) * decay;
			const offsetY = (y0y + (vy + omega * y0y) * t) * decay;
			const velocityX = (vx - omega * (vx + omega * y0x) * t) * decay;
			const velocityY = (vy - omega * (vy + omega * y0y) * t) * decay;
			const settled =
				t > 0.04 &&
				Math.abs(offsetX) < 0.4 &&
				Math.abs(offsetY) < 0.4 &&
				Math.abs(velocityX) < 4 &&
				Math.abs(velocityY) < 4;
			if (!settled && t < 1.2) {
				const x = softenAxis(target.x + offsetX, bounds.minX, bounds.maxX, width);
				const y = softenAxis(target.y + offsetY, bounds.minY, bounds.maxY, height);
				floatVisualX = x;
				floatVisualY = y;
				setDragTransform(x, y);
				floatSpringFrame = requestAnimationFrame(step);
				return;
			}
			floatSpringFrame = null;
			applyVisualAndCommit(target.x, target.y);
		};
		floatSpringFrame = requestAnimationFrame(step);
	}

	function finishFloatDrag(commitVelocity: boolean): void {
		const drag = floatDrag;
		if (!drag) return;
		if (drag.mode === 'bubble' && drag.moved && commitVelocity) {
			suppressNextBubbleClick();
		}
		const dockHere = commitVelocity && dockArmed && railFloating;
		const samples = drag.samples;
		detachFloatDrag(drag, dockHere);
		const rail = railEl;
		if (!rail) return;
		if (dockHere) {
			dockFloatingToEdge();
			return;
		}
		if (!drag.moved && !drag.wasAnimating) {
			rail.classList.remove('is-dragging');
			setDragTransform(floatPos.x, floatPos.y);
			return;
		}
		if (!drag.moved && drag.wasAnimating) {
			const target = clampFloatPosition(floatVisualX, floatVisualY, drag.width, drag.height);
			startFloatSpring(target, { vx: 0, vy: 0 }, drag.width, drag.height, rail);
			return;
		}
		const velocity = commitVelocity ? floatReleaseVelocity(samples) : { vx: 0, vy: 0 };
		const vx = capVelocity(velocity.vx);
		const vy = capVelocity(velocity.vy);
		const reduced = motion.current;
		const target = reduced
			? clampFloatPosition(floatVisualX, floatVisualY, drag.width, drag.height)
			: clampFloatPosition(
					floatVisualX + projectedDistance(vx),
					floatVisualY + projectedDistance(vy),
					drag.width,
					drag.height
				);
		if (reduced) {
			applyVisualAndCommit(target.x, target.y);
			return;
		}
		startFloatSpring(target, { vx, vy }, drag.width, drag.height, rail);
	}

	function handleBubbleClick(event: MouseEvent): void {
		if (suppressBubbleClick) {
			event.preventDefault();
			suppressBubbleClick = false;
			clearSuppressBubble();
			return;
		}
		if (!railFloating || !railCollapsed) return;
		toggleCollapsed();
	}

	function nudgeFloat(dx: number, dy: number): void {
		if (!railFloating) return;
		settleActiveFloatMotion();
		const size = railTargetSize(!railCollapsed);
		const next = clampFloatPosition(floatPos.x + dx, floatPos.y + dy, size.width, size.height);
		if (next.x === floatPos.x && next.y === floatPos.y) return;
		floatPos = next;
		writeFloatPosition(next);
	}

	function handleGripKeydown(event: KeyboardEvent): void {
		const step = event.shiftKey ? 48 : 16;
		let dx = 0;
		let dy = 0;
		if (event.key === 'ArrowLeft') dx = -step;
		else if (event.key === 'ArrowRight') dx = step;
		else if (event.key === 'ArrowUp') dy = -step;
		else if (event.key === 'ArrowDown') dy = step;
		else return;
		event.preventDefault();
		nudgeFloat(dx, dy);
	}

	function applyFloatWidthFromEdge(edge: 'left' | 'right', rawWidth: number, persist = true): void {
		if (edge === 'right') {
			applyFloatWidth(rawWidth, persist);
			return;
		}
		const rightEdge = floatPos.x + floatWidth;
		const maxWidth = Math.max(
			RAIL_FLOAT_MIN_WIDTH,
			Math.min(RAIL_FLOAT_MAX_WIDTH, rightEdge - RAIL_FLOAT_EDGE_PAD)
		);
		const width = Math.min(maxWidth, Math.max(RAIL_FLOAT_MIN_WIDTH, Math.round(rawWidth)));
		const nextX = rightEdge - width;
		const changed = width !== floatWidth || nextX !== floatPos.x;
		if (width !== floatWidth) floatWidth = width;
		if (nextX !== floatPos.x) floatPos = { ...floatPos, x: nextX };
		if (changed) {
			refreshFloatHeight();
			syncFloatChromeInset();
		}
		if (persist) {
			writeFloatWidth(width);
			if (changed) writeFloatPosition(floatPos);
		}
	}

	function applyFloatHeightFromEdge(
		edge: 'top' | 'bottom',
		rawHeight: number,
		persist = true
	): void {
		if (edge === 'bottom') {
			applyFloatHeight(rawHeight, persist);
			return;
		}
		const current = floatHeight ?? measureFloatingNaturalHeight();
		const bottomEdge = floatPos.y + current;
		const maxHeight = Math.max(
			RAIL_FLOAT_MIN_HEIGHT,
			Math.min(maxFloatHeight(), bottomEdge - RAIL_FLOAT_EDGE_PAD)
		);
		const height = Math.min(maxHeight, Math.max(RAIL_FLOAT_MIN_HEIGHT, Math.round(rawHeight)));
		const nextY = bottomEdge - height;
		const changed = height !== floatHeight || nextY !== floatPos.y;
		if (height !== floatHeight) floatHeight = height;
		if (nextY !== floatPos.y) floatPos = { ...floatPos, y: nextY };
		if (persist) {
			floatHeightCustom = true;
			writeFloatHeight(height);
			if (changed) writeFloatPosition(floatPos);
		}
	}

	function beginFloatResize(event: PointerEvent, edge: ResizeEdge): void {
		if (!railFloating || railCollapsed || isMobile) return;
		if (!event.isPrimary) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		if (floatDrag || floatResize) return;
		const rail = railEl;
		if (!rail) return;
		settleActiveFloatMotion();
		closeMenu(false);
		const horizontal = edge === 'left' || edge === 'right';
		const handle = event.currentTarget instanceof HTMLElement ? event.currentTarget : rail;
		let startSize: number;
		if (horizontal) {
			startSize = floatWidth;
		} else {
			startSize = floatHeight ?? measureFloatingNaturalHeight();
			if (floatHeight === null) floatHeight = startSize;
		}
		floatResize = {
			pointerId: event.pointerId,
			handle,
			edge,
			startClient: horizontal ? event.clientX : event.clientY,
			startSize,
			startX: floatPos.x,
			startY: floatPos.y,
			startCustom: floatHeightCustom,
			moved: false,
			pendingClient: null
		};
		rail.classList.add(horizontal ? 'is-resizing' : 'is-resizing-y');
		try {
			handle.setPointerCapture(event.pointerId);
		} catch {
			// The pointer may already be gone.
		}
		window.addEventListener('pointermove', handleFloatResizeMove);
		window.addEventListener('pointerup', handleFloatResizeUp);
		window.addEventListener('pointercancel', handleFloatResizeCancel);
	}

	function cancelResizeFrame(): void {
		if (resizeFrame === null) return;
		cancelAnimationFrame(resizeFrame);
		resizeFrame = null;
	}

	function applyFloatResizePointer(): void {
		const resize = floatResize;
		if (!resize || resize.pendingClient === null) return;
		const pending = resize.pendingClient;
		resize.pendingClient = null;
		const delta = pending - resize.startClient;
		resize.moved = true;
		if (resize.edge === 'right') {
			const next = Math.min(
				maxFloatWidthAt(resize.startX),
				Math.max(RAIL_FLOAT_MIN_WIDTH, Math.round(resize.startSize + delta))
			);
			if (next !== floatWidth) floatWidth = next;
		} else if (resize.edge === 'left') {
			const rightEdge = resize.startX + resize.startSize;
			const maxWidth = Math.max(
				RAIL_FLOAT_MIN_WIDTH,
				Math.min(RAIL_FLOAT_MAX_WIDTH, rightEdge - RAIL_FLOAT_EDGE_PAD)
			);
			const next = Math.min(
				maxWidth,
				Math.max(RAIL_FLOAT_MIN_WIDTH, Math.round(resize.startSize - delta))
			);
			if (next !== floatWidth) floatWidth = next;
			const nextX = rightEdge - next;
			if (floatPos.x !== nextX) floatPos = { ...floatPos, x: nextX };
		} else if (resize.edge === 'bottom') {
			floatHeightCustom = true;
			const next = Math.min(
				maxFloatHeightAt(resize.startY),
				Math.max(RAIL_FLOAT_MIN_HEIGHT, Math.round(resize.startSize + delta))
			);
			if (next !== floatHeight) floatHeight = next;
			if (floatPos.y !== resize.startY) floatPos = { ...floatPos, y: resize.startY };
		} else {
			floatHeightCustom = true;
			const bottomEdge = resize.startY + resize.startSize;
			const maxHeight = Math.max(
				RAIL_FLOAT_MIN_HEIGHT,
				Math.min(maxFloatHeight(), bottomEdge - RAIL_FLOAT_EDGE_PAD)
			);
			const next = Math.min(
				maxHeight,
				Math.max(RAIL_FLOAT_MIN_HEIGHT, Math.round(resize.startSize - delta))
			);
			if (next !== floatHeight) floatHeight = next;
			const nextY = bottomEdge - next;
			if (floatPos.y !== nextY) floatPos = { ...floatPos, y: nextY };
		}
	}

	function handleFloatResizeMove(event: PointerEvent): void {
		const resize = floatResize;
		if (!resize || event.pointerId !== resize.pointerId) return;
		if (!event.isPrimary) {
			finishFloatResize(false);
			return;
		}
		const horizontal = resize.edge === 'left' || resize.edge === 'right';
		resize.pendingClient = horizontal ? event.clientX : event.clientY;
		if (resizeFrame === null) {
			resizeFrame = requestAnimationFrame(() => {
				resizeFrame = null;
				applyFloatResizePointer();
			});
		}
		event.preventDefault();
	}

	function handleFloatResizeUp(event: PointerEvent): void {
		const resize = floatResize;
		if (!resize || event.pointerId !== resize.pointerId) return;
		cancelResizeFrame();
		const hadMoved = resize.moved || resize.pendingClient !== null;
		if (hadMoved) {
			const horizontal = resize.edge === 'left' || resize.edge === 'right';
			resize.pendingClient = horizontal ? event.clientX : event.clientY;
			applyFloatResizePointer();
		}
		finishFloatResize(true);
	}

	function handleFloatResizeCancel(event: PointerEvent): void {
		const resize = floatResize;
		if (!resize || event.pointerId !== resize.pointerId) return;
		cancelResizeFrame();
		finishFloatResize(false);
	}

	function detachFloatResize(resize: FloatResize): void {
		if (floatResize === resize) floatResize = null;
		cancelResizeFrame();
		window.removeEventListener('pointermove', handleFloatResizeMove);
		window.removeEventListener('pointerup', handleFloatResizeUp);
		window.removeEventListener('pointercancel', handleFloatResizeCancel);
		const handle = resize.handle;
		try {
			if (handle.hasPointerCapture(resize.pointerId))
				handle.releasePointerCapture(resize.pointerId);
		} catch {
			// The capture may already have been released.
		}
	}

	function finishFloatResize(commit: boolean): void {
		const resize = floatResize;
		if (!resize) return;
		detachFloatResize(resize);
		railEl?.classList.remove('is-resizing', 'is-resizing-y');
		const horizontal = resize.edge === 'left' || resize.edge === 'right';
		if (!commit) {
			if (horizontal) {
				floatWidth = resize.startSize;
			} else {
				floatHeight = resize.startSize;
				floatHeightCustom = resize.startCustom;
			}
			floatPos = { x: resize.startX, y: resize.startY };
			return;
		}
		if (horizontal) {
			writeFloatWidth(floatWidth);
			if (resize.edge === 'left') {
				const rightEdge = resize.startX + resize.startSize;
				floatPos = { ...floatPos, x: rightEdge - floatWidth, y: resize.startY };
			} else {
				floatPos = { ...floatPos, x: resize.startX };
			}
			if (floatPos.x !== resize.startX || floatPos.y !== resize.startY) {
				writeFloatPosition(floatPos);
			}
			refreshFloatHeight();
			clampFloatNow(true);
			syncFloatChromeInset();
			return;
		}
		if (!resize.moved && !resize.startCustom) {
			floatHeightCustom = false;
			return;
		}
		floatHeightCustom = true;
		const height = Math.max(RAIL_FLOAT_MIN_HEIGHT, floatHeight ?? resize.startSize);
		if (resize.edge === 'bottom') {
			const finalHeight = Math.min(maxFloatHeightAt(resize.startY), height);
			floatHeight = finalHeight;
			floatPos = { ...floatPos, y: resize.startY };
		} else {
			const bottomEdge = resize.startY + resize.startSize;
			const maxHeight = Math.max(
				RAIL_FLOAT_MIN_HEIGHT,
				Math.min(maxFloatHeight(), bottomEdge - RAIL_FLOAT_EDGE_PAD)
			);
			const finalHeight = Math.min(maxHeight, height);
			floatHeight = finalHeight;
			floatPos = { ...floatPos, y: bottomEdge - finalHeight };
		}
		writeFloatHeight(floatHeight);
		if (floatPos.x !== resize.startX || floatPos.y !== resize.startY) {
			writeFloatPosition(floatPos);
		}
		clampFloatNow(true);
		syncFloatChromeInset();
	}

	function handleFloatResizeKeydown(event: KeyboardEvent, edge: ResizeEdge): void {
		if (!railFloating || railCollapsed) return;
		const step = event.shiftKey ? 48 : 16;
		const horizontal = edge === 'left' || edge === 'right';
		if (horizontal) {
			const growKey = edge === 'right' ? 'ArrowRight' : 'ArrowLeft';
			const shrinkKey = edge === 'right' ? 'ArrowLeft' : 'ArrowRight';
			const next =
				event.key === growKey
					? floatWidth + step
					: event.key === shrinkKey
						? floatWidth - step
						: event.key === 'Home'
							? RAIL_FLOAT_MIN_WIDTH
							: event.key === 'End'
								? RAIL_FLOAT_MAX_WIDTH
								: null;
			if (next === null) return;
			event.preventDefault();
			applyFloatWidthFromEdge(edge, next);
			return;
		}
		const current = floatHeight ?? measureFloatingNaturalHeight();
		const growKey = edge === 'bottom' ? 'ArrowDown' : 'ArrowUp';
		const shrinkKey = edge === 'bottom' ? 'ArrowUp' : 'ArrowDown';
		const next =
			event.key === growKey
				? current + step
				: event.key === shrinkKey
					? current - step
					: event.key === 'Home'
						? RAIL_FLOAT_MIN_HEIGHT
						: event.key === 'End'
							? maxFloatHeight()
							: null;
		if (next === null) return;
		event.preventDefault();
		applyFloatHeightFromEdge(edge, next);
	}

	function resetFloatWidth(edge: 'left' | 'right' = 'right'): void {
		if (!railFloating || railCollapsed) return;
		applyFloatWidthFromEdge(edge, railExpandedWidth());
	}

	function resetFloatHeight(edge: 'top' | 'bottom' = 'bottom'): void {
		if (!railFloating || railCollapsed) return;
		if (edge === 'bottom') {
			resetFloatHeightPreference(true);
			return;
		}
		floatHeightCustom = false;
		clearFloatHeightPreference();
		const regular = measureRegularNaturalHeight();
		if (!regular) return;
		const current = floatHeight ?? regular;
		const bottomEdge = floatPos.y + current;
		const maxHeight = Math.max(
			RAIL_FLOAT_MIN_HEIGHT,
			Math.min(maxFloatHeight(), bottomEdge - RAIL_FLOAT_EDGE_PAD)
		);
		const next = Math.min(maxHeight, Math.max(RAIL_FLOAT_MIN_HEIGHT, Math.round(regular)));
		const nextY = bottomEdge - next;
		floatHeight = next;
		if (nextY !== floatPos.y) {
			floatPos = { ...floatPos, y: nextY };
			writeFloatPosition(floatPos);
		}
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

		paletteOpen = false;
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
		menu = null;
		menuTrigger = null;
		if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
	}

	function chooseScope(value: FetchScope): void {
		onscopechange(value);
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
		if (menu === null) return;
		// On compact screens the Drawer owns the scrim and outside dismissal.
		if (isMobile) return;
		if (railEl?.contains(target) || menuEl?.contains(target)) return;
		closeMenu(false);
	}

	function isTypingTarget(target: EventTarget | null): boolean {
		if (!(target instanceof HTMLElement)) return false;
		return target.isContentEditable || target.closest('input, textarea, select') !== null;
	}

	function handleKeydown(event: KeyboardEvent): void {
		const command = (event.metaKey || event.ctrlKey) && !event.shiftKey;
		const isK = event.key.toLowerCase() === 'k' || event.code === 'KeyK';
		// Firefox owns Cmd/Ctrl+Option+K and some browsers own Cmd/Ctrl+K, so
		// the palette also has a plain `/` shortcut while the user isn't typing.
		const alternate = command && event.altKey && isK && !event.getModifierState('AltGraph');
		const primary = command && !event.altKey && isK;
		const dockModifier = command && !event.altKey;
		const isBackslash = event.key === '\\' || event.code === 'Backslash';

		if (!event.defaultPrevented && !event.repeat && !isMobile && dockModifier && isBackslash) {
			event.preventDefault();
			toggleFloating();
			return;
		}

		if (!event.defaultPrevented && !event.repeat && (primary || alternate)) {
			event.preventDefault();
			// Keyboard toggles are high-frequency: open in place with a fast fade
			// instead of replaying the rail-to-center travel used on click.
			if (paletteOpen) paletteOpen = false;
			else openPalette(null);
			return;
		}

		if (
			!event.defaultPrevented &&
			!event.repeat &&
			!paletteOpen &&
			event.key === '/' &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.altKey &&
			!isTypingTarget(event.target)
		) {
			event.preventDefault();
			openPalette(null);
			return;
		}

		if (menu !== null) {
			// Mobile focus trapping and Escape belong to the Drawer shell.
			if (!isMobile && event.key === 'Escape') {
				event.preventDefault();
				closeMenu();
			}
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
		if (!railFloating) return;
		if (!floatResize) {
			const nextWidth = clampFloatWidth(floatWidth);
			if (nextWidth !== floatWidth) {
				floatWidth = nextWidth;
				writeFloatWidth(nextWidth);
			}
			if (floatHeightCustom && floatHeight !== null) {
				const nextHeight = clampFloatHeight(floatHeight);
				if (nextHeight !== floatHeight) {
					floatHeight = nextHeight;
					writeFloatHeight(nextHeight);
				}
			}
		}
		refreshFloatHeight();
		if (floatDrag || floatSpringFrame !== null || floatResize) return;
		const size = railTargetSize(!railCollapsed);
		const next = clampFloatPosition(floatPos.x, floatPos.y, size.width, size.height);
		if (next.x !== floatPos.x || next.y !== floatPos.y) {
			floatPos = next;
			writeFloatPosition(next);
		}
		syncFloatChromeInset();
	}

	$effect(() => {
		const current = menu;
		const mobile = isMobile;
		// The Drawer shell focuses its own panel on compact screens.
		if (current === null || mobile) return;

		void tick().then(() => {
			if (menu !== current || !menuEl) return;
			positionMenu();
			menuEl.focus({ preventScroll: true });
		});
	});

	$effect(() => {
		const el = railEl;
		if (!el || isMobile) return;

		// The rail animates its width when collapsed; keep a popover that is
		// opened mid-transition on the same 14px gutter. Content changes also
		// refresh the floating card's measured height.
		const observer = new ResizeObserver(() => {
			positionMenu();
			refreshFloatHeight();
		});
		observer.observe(el);
		const inner = el.querySelector<HTMLElement>('.rail-sections-inner');
		const foot = el.querySelector<HTMLElement>('.rail-foot');
		if (inner) observer.observe(inner);
		if (foot) observer.observe(foot);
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
	class:is-compact={showCompact}
	class:is-dense={showDense}
	style={railStyle}
	aria-label="Board controls"
>
	<div class="rail-main" inert={railFloating && railCollapsed}>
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

			<button
				type="button"
				class="rail-grip"
				aria-label="Move floating sidebar"
				title="Drag to move · arrow keys nudge"
				onpointerdown={(event) => beginFloatDrag(event, 'grip')}
				onkeydown={handleGripKeydown}
			>
				<Icon name="grip" size={16} />
			</button>

			<a
				class="rail-repo"
				href={`https://github.com/${owner}/${repo}`}
				target="_blank"
				rel="external noreferrer"
				aria-label={`Open ${owner}/${repo} on GitHub`}
				title={railHint || floatCondensed ? `${owner}/${repo} on GitHub` : undefined}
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
						<div class="rail-overview-inner">
							<dl class="overview-grid">
								<div class="overview-stat" title="Issues">
									<dt>Issues</dt>
									<dd>{counts?.issues ?? '—'}</dd>
								</div>
								<div class="overview-stat" title="Dependencies">
									<dt>Dependencies</dt>
									<dd>{counts?.edges ?? '—'}</dd>
								</div>
								<div class="overview-stat" title="Chains">
									<dt>Chains</dt>
									<dd>{counts?.chains ?? '—'}</dd>
								</div>
								<div class="overview-stat" title="Independent">
									<dt>Independent</dt>
									<dd>{counts?.independent ?? '—'}</dd>
								</div>
							</dl>
							<button
								type="button"
								class="overview-notes"
								class:is-warning={warnings.length > 0}
								aria-haspopup="dialog"
								aria-expanded={menu === 'stats'}
								aria-label={notesValue}
								title={floatCondensed ? notesValue : undefined}
								onclick={(event) => toggleMenu('stats', event.currentTarget)}
							>
								<Icon name={warnings.length > 0 ? 'alert' : 'info'} size={12} />
								<span class="overview-notes-label">{notesValue}</span>
								<Icon name="chevron-right" size={12} class="overview-notes-chevron" />
							</button>
						</div>
					</div>
				</div>

				<div class="rail-search" role="search">
					<button
						type="button"
						class="rail-item rail-search-trigger"
						aria-label="Find an issue"
						aria-keyshortcuts={keyShortcuts}
						title={shortcutHint}
						tabindex={railCollapsed ? undefined : -1}
						onclick={(event) => openPalette(event.currentTarget)}
					>
						<span class="rail-icon"><Icon name="search" size={15} /></span>
					</button>
					<button
						type="button"
						class="rail-search-field"
						aria-label="Find an issue"
						aria-keyshortcuts={keyShortcuts}
						title={shortcutHint}
						tabindex={railCollapsed ? -1 : undefined}
						onclick={(event) => openPalette(event.currentTarget)}
					>
						<span class="rail-search-icon" aria-hidden="true">
							<Icon name="search" size={13} />
						</span>
						<span class="rail-search-label">Find an issue…</span>
						<kbd class="rail-search-kbd" aria-hidden="true">{shortcut}</kbd>
					</button>
				</div>

				<div class="rail-group">
					<div class="rail-section-wrap">
						<div class="rail-section-inner">
							<h2 class="rail-section">Filters</h2>
						</div>
					</div>

					<button
						type="button"
						class="rail-item"
						class:is-open={menu === 'scope'}
						class:is-set={scope === 'all'}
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
						class:is-set={milestones.length > 0}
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
						class:is-set={iterations.length > 0}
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
						class:is-set={assignees.length > 0}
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
						class:is-set={hasOpenPR}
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

	<div class="rail-foot" inert={railFloating && railCollapsed}>
		<button
			type="button"
			class="rail-item rail-account"
			class:is-open={menu === 'account'}
			aria-haspopup="dialog"
			aria-expanded={menu === 'account'}
			aria-label={`GitHub account. ${accountValue}`}
			title={railHint || floatCondensed ? `GitHub account · ${accountValue}` : undefined}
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

		<button
			type="button"
			class="rail-item rail-utility rail-float-toggle"
			aria-label={dockLabel}
			aria-keyshortcuts={dockKeyShortcuts}
			title={dockHint}
			onclick={toggleFloating}
		>
			<span class="rail-icon">
				<Icon name={railFloating ? 'dock' : 'float'} size={15} />
			</span>
			<span class="rail-label">{dockLabel}</span>
		</button>

		<button
			type="button"
			class="rail-item rail-utility rail-collapse"
			aria-controls="board-controls-panel"
			aria-expanded={!railCollapsed}
			aria-label={railCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
			title={railHint || floatCondensed
				? railCollapsed
					? 'Expand sidebar'
					: 'Collapse sidebar'
				: undefined}
			onclick={toggleCollapsed}
		>
			<span class="rail-icon">
				<Icon name={railCollapsed ? 'chevrons-right' : 'chevrons-left'} size={15} />
			</span>
			<span class="rail-label">Collapse sidebar</span>
		</button>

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

	<button
		type="button"
		class="rail-bubble"
		aria-label="Expand sidebar"
		title="Expand sidebar · drag to move"
		onpointerdown={(event) => beginFloatDrag(event, 'bubble')}
		onclick={handleBubbleClick}
	>
		<span class="rail-bubble-mark" aria-hidden="true">
			<img src={mark} alt="" width="22" height="22" draggable="false" />
		</span>
		{#if filtersActive}
			<span class="rail-bubble-dot" aria-hidden="true"></span>
		{/if}
	</button>

	<button
		type="button"
		class="rail-resize-left"
		role="slider"
		aria-orientation="horizontal"
		aria-label="Resize floating sidebar from the left edge"
		aria-valuemin={RAIL_FLOAT_MIN_WIDTH}
		aria-valuemax={RAIL_FLOAT_MAX_WIDTH}
		aria-valuenow={Math.round(floatWidth)}
		title="Drag to resize · double-click to reset"
		onpointerdown={(event) => beginFloatResize(event, 'left')}
		ondblclick={() => resetFloatWidth('left')}
		onkeydown={(event) => handleFloatResizeKeydown(event, 'left')}
	></button>

	<button
		type="button"
		class="rail-resize"
		role="slider"
		aria-orientation="horizontal"
		aria-label="Resize floating sidebar from the right edge"
		aria-valuemin={RAIL_FLOAT_MIN_WIDTH}
		aria-valuemax={Math.round(maxFloatWidthAt(floatPos.x))}
		aria-valuenow={Math.round(floatWidth)}
		title="Drag to resize · double-click to reset"
		onpointerdown={(event) => beginFloatResize(event, 'right')}
		ondblclick={() => resetFloatWidth('right')}
		onkeydown={(event) => handleFloatResizeKeydown(event, 'right')}
	></button>

	<button
		type="button"
		class="rail-resize-top"
		role="slider"
		aria-orientation="vertical"
		aria-label="Resize floating sidebar from the top edge"
		aria-valuemin={RAIL_FLOAT_MIN_HEIGHT}
		aria-valuemax={Math.round(maxFloatHeight())}
		aria-valuenow={Math.round(floatHeight ?? maxFloatHeight())}
		title="Drag to resize · double-click to reset"
		onpointerdown={(event) => beginFloatResize(event, 'top')}
		ondblclick={() => resetFloatHeight('top')}
		onkeydown={(event) => handleFloatResizeKeydown(event, 'top')}
	></button>

	<button
		type="button"
		class="rail-resize-y"
		role="slider"
		aria-orientation="vertical"
		aria-label="Resize floating sidebar from the bottom edge"
		aria-valuemin={RAIL_FLOAT_MIN_HEIGHT}
		aria-valuemax={Math.round(maxFloatHeightAt(floatPos.y))}
		aria-valuenow={Math.round(floatHeight ?? maxFloatHeight())}
		title="Drag to resize · double-click to reset"
		onpointerdown={(event) => beginFloatResize(event, 'bottom')}
		ondblclick={() => resetFloatHeight('bottom')}
		onkeydown={(event) => handleFloatResizeKeydown(event, 'bottom')}
	></button>
</nav>

<div class="rail-dock-preview" aria-hidden="true" inert bind:this={dockPreviewEl}></div>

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
	{#if shownMenu === 'scope'}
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
						<GithubCatButton type="submit" label="Sign in to see iterations" size={18} />
					</form>
					<p class="menu-note">Needs read access to GitHub Projects</p>
				{:else if session.loading}
					<p class="menu-note menu-loading">
						<Ring size={11} />
						Checking GitHub session…
					</p>
				{:else if session.error}
					<p class="menu-note">
						Couldn't check your GitHub session. Try again from the account menu.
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

<CommandPalette
	open={paletteOpen}
	issues={issueIndex}
	origin={paletteOrigin}
	onclose={() => (paletteOpen = false)}
	onselect={selectFromPalette}
/>

<svelte:window
	onpointerdown={handlePointerDown}
	onkeydown={handleKeydown}
	onfocusin={handleFocusIn}
	onresize={handleResize}
/>

<style>
	.rail,
	.rail-dock-preview {
		--rail-ease: cubic-bezier(0.32, 0.72, 0, 1);
		--rail-out: cubic-bezier(0.23, 1, 0.32, 1);
		/* One rhythm: every row, header and hairline derives its alignment
		   from these knobs so the rail never drifts out of column. */
		--rail-pad-x: 12px;
		--rail-row-px: 10.5px;
		--rail-row-h: 34px;
		--rail-row-gap: 10px;
		--rail-icon-box: 18px;
		--rail-radius: 8px;
		--rail-hairline: rgb(255 253 250 / 0.075);
		--rail-surface: rgb(255 253 250 / 0.035);
		--rail-surface-hover: rgb(255 253 250 / 0.06);
		--rail-hover: rgb(255 253 250 / 0.05);
		--rail-active: rgb(255 253 250 / 0.08);
		--rail-press: rgb(255 253 250 / 0.11);
		--rail-text: rgb(255 253 250 / 0.86);
		--rail-text-strong: #fffdfa;
		--rail-muted: rgb(255 253 250 / 0.5);
		--rail-quiet: rgb(255 253 250 / 0.46);
		--rail-icon: rgb(255 253 250 / 0.52);
		--rail-periwinkle: #aab5ff;
		--rail-periwinkle-soft: #b9c3ff;
	}

	.rail {
		position: fixed;
		top: 0;
		left: 0;
		height: 100dvh;
		z-index: 50;
		display: flex;
		flex-direction: column;
		width: var(--rail-width);
		border-right: 1px solid var(--color-line);
		background: var(--color-paper);
		color: var(--color-ink);
		/* Collapsing leaves faster than it arrives: the board should feel
		   immediate when it reclaims the column. */
		transition:
			width 220ms var(--rail-ease),
			height 220ms var(--rail-ease),
			top 220ms var(--rail-ease),
			left 220ms var(--rail-ease),
			transform 220ms var(--rail-ease),
			border-radius 220ms var(--rail-ease),
			border-color 220ms var(--rail-ease),
			box-shadow 220ms var(--rail-ease);
	}

	:global(.rail.is-docking) {
		overflow: hidden;
		transition: none !important;
		user-select: none;
	}

	:global(.rail.is-dragging) {
		transition: none !important;
		user-select: none;
		will-change: transform;
	}

	:global(.rail.is-dragging),
	:global(.rail.is-dragging *) {
		cursor: grabbing !important;
	}

	:global(.rail.is-resizing) {
		transition: none !important;
		user-select: none;
	}

	:global(.rail.is-resizing),
	:global(.rail.is-resizing *) {
		cursor: col-resize !important;
	}

	:global(.rail.is-resizing-y) {
		transition: none !important;
		user-select: none;
	}

	:global(.rail.is-resizing-y),
	:global(.rail.is-resizing-y *) {
		cursor: row-resize !important;
	}

	@media (prefers-reduced-motion: no-preference) {
		:global(html:not(.rail-collapsed)) .rail {
			transition-duration: 280ms;
		}
	}

	.rail-main,
	.rail-foot {
		transition:
			opacity 140ms var(--rail-out),
			visibility 0s linear 0s;
	}

	.rail-main {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-height: 0;
		padding: 12px var(--rail-pad-x) 8px;
		overflow-x: clip;
		overflow-y: auto;
		overscroll-behavior: contain;
		scrollbar-width: thin;
		scrollbar-color: var(--color-warm) transparent;
	}

	.rail-head {
		position: relative;
		display: flex;
		flex: none;
		flex-direction: column;
		gap: 4px;
		padding-bottom: 10px;
	}

	.rail-grip {
		display: none;
		position: absolute;
		top: 4px;
		right: 1px;
		place-items: center;
		width: 30px;
		height: 30px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: #8f8f8f;
		cursor: grab;
		touch-action: none;
		transition:
			background-color 130ms ease,
			color 130ms ease,
			transform 100ms ease-out;
	}

	.rail-grip:active {
		cursor: grabbing;
		transform: scale(0.94);
	}

	.rail-grip:focus-visible {
		outline: 2px solid #aab5ff;
		outline-offset: 1px;
	}

	@media (hover: hover) and (pointer: fine) {
		.rail-grip:hover {
			background: rgb(255 253 250 / 0.08);
			color: var(--color-paper);
		}
	}

	.rail-bubble {
		display: none;
	}

	.rail-resize,
	.rail-resize-left {
		position: absolute;
		top: 0;
		bottom: 0;
		z-index: 6;
		display: none;
		width: 10px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		appearance: none;
		touch-action: none;
		cursor: col-resize;
	}

	.rail-resize {
		right: 0;
	}

	.rail-resize-left {
		left: 0;
	}

	.rail-resize:focus-visible,
	.rail-resize-left:focus-visible,
	.rail-resize-top:focus-visible,
	.rail-resize-y:focus-visible {
		outline: none;
	}

	.rail-resize::after,
	.rail-resize-left::after {
		content: '';
		position: absolute;
		top: 50%;
		width: 3px;
		height: 30px;
		border-radius: 999px;
		background: rgb(255 253 250 / 0.35);
		opacity: 0;
		transform: translateY(-50%) scaleY(0.6);
		transition:
			opacity 130ms ease,
			transform 160ms var(--rail-out);
	}

	.rail-resize::after {
		right: 2px;
	}

	.rail-resize-left::after {
		left: 2px;
	}

	@media (hover: hover) and (pointer: fine) {
		.rail-resize:hover::after,
		.rail-resize-left:hover::after {
			opacity: 1;
			transform: translateY(-50%) scaleY(1);
		}
	}

	.rail-resize:focus-visible::after,
	.rail-resize-left:focus-visible::after,
	:global(.rail.is-resizing) .rail-resize::after,
	:global(.rail.is-resizing) .rail-resize-left::after {
		opacity: 1;
		transform: translateY(-50%) scaleY(1);
	}

	.rail-resize-y,
	.rail-resize-top {
		position: absolute;
		right: 0;
		left: 0;
		z-index: 7;
		display: none;
		height: 8px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: transparent;
		appearance: none;
		touch-action: none;
		cursor: ns-resize;
	}

	.rail-resize-y {
		bottom: 0;
	}

	.rail-resize-top {
		top: 0;
		z-index: 8;
	}

	.rail-resize-y::after,
	.rail-resize-top::after {
		content: '';
		position: absolute;
		left: 50%;
		width: 30px;
		height: 3px;
		border-radius: 999px;
		background: rgb(255 253 250 / 0.35);
		opacity: 0;
		transform: translateX(-50%) scaleX(0.6);
		transition:
			opacity 130ms ease,
			transform 160ms var(--rail-out);
	}

	.rail-resize-y::after {
		bottom: 2px;
	}

	.rail-resize-top::after {
		top: 2px;
	}

	@media (hover: hover) and (pointer: fine) {
		.rail-resize-y:hover::after,
		.rail-resize-top:hover::after {
			opacity: 1;
			transform: translateX(-50%) scaleX(1);
		}
	}

	.rail-resize-y:focus-visible::after,
	.rail-resize-top:focus-visible::after,
	:global(.rail.is-resizing-y) .rail-resize-y::after,
	:global(.rail.is-resizing-y) .rail-resize-top::after {
		opacity: 1;
		transform: translateX(-50%) scaleX(1);
	}

	.rail-dock-preview {
		--rail-ease: cubic-bezier(0.32, 0.72, 0, 1);
		--rail-out: cubic-bezier(0.23, 1, 0.32, 1);
		position: fixed;
		top: 0;
		bottom: 0;
		left: 0;
		z-index: 45;
		width: var(--rail-width);
		overflow: hidden;
		border-right: 1px solid rgb(255 253 250 / 0.14);
		background: #0b0b0b;
		color: var(--color-paper);
		color-scheme: dark;
		pointer-events: none;
		box-shadow: none;
		transform: translate3d(-102%, 0, 0);
		transition:
			transform 260ms var(--rail-out),
			box-shadow 180ms ease-out;
		will-change: transform;
	}

	:global(html.rail-dock-armed) .rail-dock-preview {
		box-shadow: 24px 0 60px -32px rgb(16 16 16 / 0.38);
		transform: translate3d(0, 0, 0);
		transition:
			transform 420ms var(--rail-ease),
			box-shadow 260ms ease-out;
	}

	:global(.rail-dock-ghost) {
		display: flex;
		flex-direction: column;
		width: 100%;
		height: 100%;
		overflow: hidden;
		opacity: 0.55;
		filter: saturate(0.6) brightness(0.92);
		transform: translate3d(-22px, 0, 0);
		transition: transform 220ms var(--rail-out);
		will-change: transform;
	}

	:global(html.rail-dock-armed) .rail-dock-preview :global(.rail-dock-ghost) {
		transform: translate3d(0, 0, 0);
		transition: transform 600ms var(--rail-ease);
	}

	.rail-dock-preview :global(.rail-dock-ghost .rail-main) {
		flex: 1 1 auto;
		min-height: 0;
		overflow: hidden;
		scrollbar-width: none;
	}

	.rail-dock-preview :global(.rail-dock-ghost .overview-notes) {
		color: #8f8f8f;
	}

	.rail-dock-preview :global(.rail-dock-ghost .overview-notes.is-warning) {
		color: #ff9d7e;
	}

	.rail-dock-preview :global(.rail-dock-ghost-strip) {
		display: grid;
		place-items: start center;
		width: 100%;
		height: 100%;
		padding-top: 22px;
		opacity: 0.55;
		filter: saturate(0.6) brightness(0.92);
	}

	.rail-dock-preview :global(.rail-dock-ghost-strip img) {
		width: 22px;
		height: 22px;
		filter: brightness(0) invert(1);
	}

	.rail-brand {
		display: flex;
		align-items: center;
		gap: 9px;
		height: 38px;
		padding: 0 var(--rail-row-px) 0 calc(var(--rail-row-px) - 1px);
		overflow: clip;
		border-radius: var(--rail-radius);
		color: var(--color-ink);
		text-decoration: none;
		transition:
			background-color 130ms ease,
			transform 100ms ease-out;
	}

	.rail-brand:active {
		transform: scale(0.985);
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
		gap: var(--rail-row-gap);
		height: 34px;
		padding: 0 var(--rail-row-px);
		overflow: clip;
		border-radius: 9px;
		background: var(--rail-surface);
		box-shadow: inset 0 0 0 1px rgb(255 253 250 / 0.065);
		color: var(--color-muted);
		text-decoration: none;
		transition:
			background-color 130ms ease,
			box-shadow 130ms ease,
			color 130ms ease,
			transform 100ms ease-out;
	}

	.rail-repo:active {
		transform: scale(0.99);
	}

	.rail-repo .rail-trailing {
		opacity: 0.6;
		transition:
			opacity 130ms ease,
			transform 150ms var(--rail-out);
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
		min-height: 0;
		overflow: hidden;
		opacity: 1;
		visibility: visible;
		transition:
			opacity 110ms var(--rail-out) 70ms,
			visibility 0s linear 0s;
	}

	.rail-overview-inner {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 11px var(--rail-row-px) 9px;
		border-top: 1px solid var(--color-line);
	}

	.overview-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 7px 16px;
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
		font-size: 12.5px;
		font-variant-numeric: tabular-nums;
		font-weight: 500;
		letter-spacing: -0.03em;
		line-height: 1.1;
	}

	.overview-notes {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 24px;
		margin: 0 -4px;
		padding: 0 4px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--color-quiet);
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 500;
		text-align: left;
		cursor: pointer;
		transition:
			color 120ms ease,
			background-color 120ms ease;
	}

	.overview-notes.is-warning {
		color: color-mix(in oklab, var(--color-launch) 72%, var(--color-ink));
	}

	.overview-notes :global(svg:last-child) {
		margin-left: auto;
		opacity: 0.55;
		transition:
			opacity 130ms ease,
			transform 150ms var(--rail-out);
	}

	.overview-notes:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.rail-search {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		min-width: 0;
		margin: 4px 0 0;
	}

	.rail-search .rail-search-trigger {
		grid-area: 1 / 1;
		height: var(--rail-row-h);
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
		gap: var(--rail-row-gap);
		box-sizing: border-box;
		width: 100%;
		min-width: 0;
		height: var(--rail-row-h);
		margin: 0;
		padding: 0 calc(var(--rail-row-px) - 1px);
		overflow: clip;
		border: 1px solid var(--color-line);
		border-radius: 9px;
		background: var(--color-canvas);
		color: var(--color-quiet);
		font-family: inherit;
		font-size: 12px;
		text-align: left;
		cursor: pointer;
		touch-action: manipulation;
		opacity: 1;
		visibility: visible;
		transition:
			border-color 130ms ease,
			background-color 130ms ease,
			box-shadow 130ms ease,
			opacity 110ms var(--rail-out),
			visibility 0s linear 0s;
	}

	.rail-search-field:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.rail-search-field:focus-visible .rail-search-icon,
	.rail-search-field:focus-visible .rail-search-label {
		color: var(--color-ink);
	}

	.rail-search-icon {
		display: grid;
		flex: none;
		place-items: center;
		width: var(--rail-icon-box);
		height: var(--rail-icon-box);
		color: var(--color-quiet);
		transition: color 130ms ease;
	}

	.rail-search-label {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: var(--color-quiet);
		font-size: 12.5px;
		line-height: 1.3;
		text-overflow: ellipsis;
		white-space: nowrap;
		transition: color 130ms ease;
	}

	.rail-search-kbd {
		flex: none;
		padding: 2px 5px;
		border: 1px solid var(--color-chip-line);
		border-radius: 5px;
		background: var(--color-chip);
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		line-height: 1;
		letter-spacing: -0.01em;
		white-space: nowrap;
	}

	.rail-group {
		display: flex;
		flex: none;
		flex-direction: column;
		gap: 1px;
		margin-top: 0;
		padding-top: 0;
		border-top: 1px solid transparent;
		transition:
			margin-top 180ms var(--rail-ease),
			padding-top 180ms var(--rail-ease),
			border-color 180ms ease;
	}

	@media (prefers-reduced-motion: no-preference) {
		:global(html:not(.rail-collapsed)) .rail-group {
			transition-duration: 260ms;
		}
	}

	.rail-section-wrap {
		display: grid;
		flex: none;
		grid-template-rows: 1fr;
		overflow: hidden;
		transition: grid-template-rows 180ms var(--rail-ease);
	}

	@media (prefers-reduced-motion: no-preference) {
		:global(html:not(.rail-collapsed)) .rail-section-wrap {
			transition-duration: 260ms;
		}
	}

	.rail-section-inner {
		min-height: 0;
		overflow: hidden;
	}

	/* Section labels sit on the icon column, not the hover box edge. */
	.rail-section {
		display: block;
		margin: 0;
		padding: 14px var(--rail-row-px) 5px;
		color: var(--color-quiet);
		font-family: var(--font-sans);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.09em;
		line-height: 1.2;
		text-transform: uppercase;
	}

	.rail-item {
		position: relative;
		display: flex;
		flex: none;
		align-items: center;
		gap: var(--rail-row-gap);
		box-sizing: border-box;
		width: 100%;
		height: var(--rail-row-h);
		margin: 0;
		padding: 0 var(--rail-row-px);
		overflow: clip;
		border: 0;
		border-radius: var(--rail-radius);
		background: transparent;
		color: var(--color-muted);
		font-family: inherit;
		font-size: inherit;
		text-align: left;
		text-decoration: none;
		cursor: pointer;
		touch-action: manipulation;
		transition:
			background-color 120ms ease,
			color 120ms ease,
			transform 100ms ease-out;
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

	.rail-item:active:not(:disabled) {
		background: var(--rail-press);
		transform: scale(0.985);
	}

	.rail-icon {
		position: relative;
		display: grid;
		flex: none;
		place-items: center;
		width: var(--rail-icon-box);
		height: var(--rail-icon-box);
		color: var(--color-quiet);
		transition: color 120ms ease;
	}

	.rail-label {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: var(--color-ink);
		font-size: 12.5px;
		font-weight: 500;
		letter-spacing: -0.005em;
		line-height: 1.25;
		text-overflow: ellipsis;
		white-space: nowrap;
		transition: color 120ms ease;
	}

	.rail-value {
		flex: 0 1 auto;
		max-width: 46%;
		overflow: hidden;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 10px;
		font-variant-numeric: tabular-nums;
		line-height: 1.3;
		letter-spacing: -0.01em;
		text-overflow: ellipsis;
		white-space: nowrap;
		transition: color 120ms ease;
	}

	.rail-item.is-set .rail-value {
		color: #aeb8ff;
	}

	.rail-trailing {
		display: grid;
		flex: none;
		place-items: center;
		width: 14px;
		height: 14px;
		color: var(--color-quiet);
		opacity: 0;
		transform: translateX(-2px);
		transition:
			opacity 120ms ease,
			transform 160ms var(--rail-out),
			color 120ms ease;
	}

	.rail-item.is-open .rail-trailing {
		opacity: 0.9;
		transform: translateX(0);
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
		width: 26px;
		height: 15px;
		border-radius: 999px;
		background: color-mix(in oklab, var(--color-warm) 80%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-warm) 70%, var(--color-quiet));
		transition: background-color 160ms ease;
	}

	.rail-switch > span {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 11px;
		height: 11px;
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
		transform: translateX(11px);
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

	/* Docked expansion: let the column open first, then return the copy so
	   the labels arrive with the width instead of ahead of it. Collapsing
	   stays immediate. */
	@media (min-width: 768px) and (min-height: 541px) and (prefers-reduced-motion: no-preference) {
		:global(html:not(.rail-collapsed):not(.rail-floating)) .brand-title,
		:global(html:not(.rail-collapsed):not(.rail-floating)) .repo-name,
		:global(html:not(.rail-collapsed):not(.rail-floating)) .rail-label,
		:global(html:not(.rail-collapsed):not(.rail-floating)) .rail-value,
		:global(html:not(.rail-collapsed):not(.rail-floating)) .rail-section {
			transition-delay: 70ms, 70ms, 0ms;
		}

		:global(html:not(.rail-collapsed):not(.rail-floating)) .rail-switch {
			transition-delay: 0ms, 70ms, 70ms, 0ms;
		}
	}

	.rail-actions {
		flex: none;
		margin: 12px 0 0;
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
		position: relative;
		display: flex;
		flex: none;
		flex-direction: column;
		gap: 1px;
		margin: 0;
		padding: 8px var(--rail-pad-x) 10px;
	}

	.rail-foot::before {
		content: '';
		position: absolute;
		top: 0;
		right: var(--rail-pad-x);
		left: var(--rail-pad-x);
		height: 1px;
		background: var(--color-line);
		transition:
			left 180ms var(--rail-ease),
			right 180ms var(--rail-ease);
	}

	@media (prefers-reduced-motion: no-preference) {
		:global(html:not(.rail-collapsed)) .rail-foot::before {
			transition-duration: 260ms;
		}
	}

	.rail-foot .rail-item {
		height: var(--rail-row-h);
	}

	.rail-avatar {
		flex: none;
		width: 22px;
		height: 22px;
		margin: 0 -2px;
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

		.rail-search-field:hover {
			border-color: var(--color-chip-line);
			background: color-mix(in oklab, var(--color-canvas) 35%, var(--color-paper));
		}

		.rail-search-field:hover .rail-search-icon,
		.rail-search-field:hover .rail-search-label {
			color: var(--color-ink);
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

		.rail-search-kbd {
			display: none;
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

		.rail-overview-inner {
			padding-top: 9px;
			padding-bottom: 5px;
		}

		.rail-section {
			padding-top: 12px;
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
			height: auto;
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
			background: transparent;
			box-shadow: none;
			color: rgb(255 253 250 / 0.72);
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

		.rail-foot::before {
			display: none;
		}

		.rail-account {
			display: none;
		}

		.rail-collapse,
		.rail-float-toggle {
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

		.rail-overview-inner {
			margin-top: 4px;
			padding-top: 10px;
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
			padding-top: 10px;
		}
	}

	@media (prefers-contrast: more) {
		.rail {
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
		.rail-brand,
		.rail-repo,
		.rail-repo .rail-trailing,
		.rail-icon,
		.rail-trailing,
		.rail-switch,
		.rail-switch > span,
		.rail-dot,
		.rail-search-field,
		.rail-search-trigger,
		.rail-section,
		.rail-section-wrap,
		.rail-group,
		.rail-foot::before,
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
		.overview-notes,
		.overview-notes :global(svg:last-child) {
			transition-duration: 0ms;
		}

		.rail-item:active:not(:disabled),
		.rail-brand:active,
		.rail-repo:active {
			transform: none;
		}

		.rail-repo:hover .rail-trailing,
		.overview-notes:hover :global(svg:last-child) {
			transform: none;
		}

		.menu-close:active,
		.menu-reset:active {
			transform: none;
		}

		.rail-search .rail-search-trigger,
		.rail-search-field,
		.rail-overview,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-search-field,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-overview {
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
		border-right-color: rgb(255 253 250 / 0.08);
		background: #0b0b0b;
		color: var(--color-paper);
		color-scheme: dark;
	}

	.rail-main,
	.rail-sections-inner {
		scrollbar-color: rgb(255 253 250 / 0.16) transparent;
	}

	.brand-mark img {
		filter: brightness(0) invert(1);
	}

	.brand-title {
		color: var(--rail-text-strong);
	}

	.rail-label {
		color: var(--rail-text);
	}

	.rail-repo {
		color: rgb(255 253 250 / 0.72);
	}

	.rail-icon {
		color: var(--rail-icon);
	}

	.rail-repo .rail-icon {
		color: rgb(255 253 250 / 0.55);
	}

	.rail-value {
		color: var(--rail-muted);
	}

	.rail-trailing {
		color: rgb(255 253 250 / 0.42);
	}

	.rail-repo .rail-trailing {
		color: rgb(255 253 250 / 0.42);
	}

	.rail-overview-inner {
		border-top-color: var(--rail-hairline);
	}

	.overview-stat dt {
		color: var(--rail-muted);
	}

	.overview-stat dd {
		color: var(--rail-text-strong);
	}

	.rail .overview-notes {
		color: var(--rail-muted);
	}

	.rail .overview-notes.is-warning {
		color: #ff9d7e;
	}

	.rail .overview-notes:active {
		background: var(--rail-hover);
		color: var(--rail-text-strong);
	}

	.rail-search-field {
		border-color: transparent;
		background: rgb(255 253 250 / 0.055);
		box-shadow: inset 0 0 0 1px rgb(255 253 250 / 0.035);
	}

	.rail-search-field:focus-visible {
		outline-color: var(--rail-periwinkle);
	}

	.rail-search-field:active {
		background: rgb(255 253 250 / 0.1);
	}

	.rail-search-field:focus-visible .rail-search-icon,
	.rail-search-field:focus-visible .rail-search-label {
		color: var(--rail-text-strong);
	}

	.rail-search-icon {
		color: var(--rail-muted);
	}

	.rail-search-label {
		color: var(--rail-muted);
	}

	.rail-search-kbd {
		border-color: rgb(255 253 250 / 0.09);
		background: rgb(255 253 250 / 0.055);
		color: rgb(255 253 250 / 0.52);
	}

	.rail-section {
		color: var(--rail-quiet);
	}

	.rail-item {
		color: var(--rail-text);
	}

	.rail-item.is-busy .rail-icon {
		color: var(--rail-periwinkle-soft);
	}

	.rail-item.is-open {
		background: var(--rail-active);
		color: var(--rail-text-strong);
	}

	.rail-item.is-open .rail-icon,
	.rail-item.is-open .rail-label,
	.rail-item.is-open .rail-trailing {
		color: var(--rail-periwinkle-soft);
	}

	.rail-item.is-open .rail-value {
		color: rgb(255 253 250 / 0.72);
	}

	.rail-utility .rail-label {
		color: rgb(255 253 250 / 0.68);
	}

	.rail-utility .rail-icon {
		color: rgb(255 253 250 / 0.42);
	}

	.rail-item:focus-visible,
	.rail-brand:focus-visible,
	.rail-repo:focus-visible {
		outline-color: var(--rail-periwinkle);
	}

	.rail-brand:focus-visible,
	.rail-repo:focus-visible {
		outline: 2px solid var(--rail-periwinkle);
		outline-offset: 2px;
	}

	.rail-dot {
		box-shadow: 0 0 0 2px #0b0b0b;
	}

	.rail-switch {
		background: rgb(255 253 250 / 0.1);
		box-shadow: inset 0 0 0 1px rgb(255 253 250 / 0.14);
	}

	.rail-switch > span {
		background: var(--color-paper);
	}

	.rail-actions {
		border-top-color: var(--rail-hairline);
	}

	.rail-foot::before {
		background: var(--rail-hairline);
	}

	.rail-avatar {
		background: #242424;
		box-shadow: 0 0 0 1px rgb(255 253 250 / 0.18);
	}

	@media (hover: hover) and (pointer: fine) {
		.rail-brand:hover {
			background: var(--rail-hover);
		}

		.rail-brand:hover .brand-title {
			color: var(--rail-text-strong);
		}

		.rail-repo:hover {
			background: var(--rail-surface-hover);
			box-shadow: inset 0 0 0 1px rgb(255 253 250 / 0.1);
			color: var(--rail-text-strong);
		}

		.rail-repo:hover .rail-icon {
			color: var(--rail-text-strong);
		}

		.rail-repo:hover .rail-trailing {
			opacity: 1;
			transform: translate(1px, -1px);
		}

		.rail-item:hover:not(:disabled) {
			background: var(--rail-hover);
			color: var(--rail-text-strong);
		}

		.rail-item:hover:not(:disabled) .rail-label {
			color: var(--rail-text-strong);
		}

		.rail-item:hover:not(:disabled):not(.is-open) .rail-icon {
			color: rgb(255 253 250 / 0.82);
		}

		.rail-item:hover:not(:disabled) .rail-value {
			color: rgb(255 253 250 / 0.68);
		}

		.rail-item.is-set:hover:not(:disabled) .rail-value {
			color: #c5cdff;
		}

		.rail-item:hover:not(:disabled) .rail-trailing {
			opacity: 0.7;
			transform: translateX(0);
			color: rgb(255 253 250 / 0.55);
		}

		.rail-item.is-open:hover:not(:disabled) .rail-trailing {
			opacity: 1;
			color: var(--rail-periwinkle-soft);
		}

		.rail-item:active:not(:disabled) {
			background: var(--rail-press);
		}

		.overview-notes:hover {
			background: var(--rail-hover);
			color: var(--rail-text-strong);
		}

		.overview-notes:hover :global(svg:last-child) {
			opacity: 1;
			transform: translateX(2px);
		}

		.rail-search-field:hover {
			background: rgb(255 253 250 / 0.08);
			box-shadow: inset 0 0 0 1px rgb(255 253 250 / 0.06);
		}

		.rail-search-field:hover .rail-search-icon,
		.rail-search-field:hover .rail-search-label {
			color: var(--rail-text-strong);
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
	/* Floating workspace rail                                             */
	/* Detached from the board layout: a rounded, elevated card over the   */
	/* canvas. The shell drops its padding so the board fills the viewport; */
	/* BoardCanvas reserves the overlay's width in its fit insets.          */
	/* ------------------------------------------------------------------ */

	@media (min-width: 768px) and (min-height: 541px) {
		:global(html.rail-floating) .rail {
			top: var(--rail-float-gutter);
			left: var(--rail-float-gutter);
			width: var(--rail-float-width, var(--rail-expanded-width));
			height: var(--rail-float-height, calc(100dvh - 2 * var(--rail-float-gutter)));
			max-height: calc(100dvh - 2 * var(--rail-float-gutter));
			overflow: hidden;
			border: 1px solid rgb(255 253 250 / 0.14);
			border-radius: 18px;
			box-shadow:
				0 24px 56px -24px rgb(16 16 16 / 0.42),
				0 10px 22px -14px rgb(16 16 16 / 0.22),
				inset 0 1px 0 rgb(255 253 250 / 0.08);
		}

		:global(html.rail-floating.rail-collapsed) .rail {
			width: 52px;
			height: 52px;
			max-height: none;
			border-radius: 16px;
			box-shadow:
				0 18px 40px -18px rgb(16 16 16 / 0.45),
				0 8px 18px -10px rgb(16 16 16 / 0.22),
				inset 0 1px 0 rgb(255 253 250 / 0.1);
		}

		:global(html.rail-floating.rail-collapsed) .rail-main,
		:global(html.rail-floating.rail-collapsed) .rail-foot {
			/* Keep the inner layout at its expanded width while hidden so the
			   bubble can measure the height it will return to without wrapping. */
			flex: none;
			width: calc(var(--rail-float-width, var(--rail-expanded-width)) - 2px);
			height: auto;
			opacity: 0;
			visibility: hidden;
			pointer-events: none;
			transition:
				opacity 110ms var(--rail-out),
				visibility 0s linear 110ms;
		}

		.rail-bubble {
			position: absolute;
			inset: 0;
			display: grid;
			place-items: center;
			width: 100%;
			height: 100%;
			margin: 0;
			padding: 0;
			border: 0;
			border-radius: inherit;
			background: transparent;
			color: var(--color-paper);
			cursor: grab;
			touch-action: none;
			opacity: 0;
			visibility: hidden;
			pointer-events: none;
			transform: scale(0.86);
			transition:
				opacity 120ms var(--rail-out),
				transform 140ms var(--rail-out),
				visibility 0s linear 140ms;
		}

		.rail-bubble:active {
			cursor: grabbing;
		}

		.rail-bubble:focus-visible {
			outline: 2px solid #aab5ff;
			outline-offset: -4px;
		}

		.rail-bubble-mark {
			display: grid;
			place-items: center;
			width: 26px;
			height: 26px;
			pointer-events: none;
		}

		.rail-bubble-mark img {
			display: block;
			width: 22px;
			height: 22px;
			filter: brightness(0) invert(1);
		}

		.rail-bubble-dot {
			position: absolute;
			top: 9px;
			right: 9px;
			width: 6px;
			height: 6px;
			border-radius: 50%;
			background: #9aa5ff;
			box-shadow: 0 0 0 2px #0b0b0b;
			pointer-events: none;
		}

		:global(html.rail-floating.rail-collapsed) .rail-bubble {
			opacity: 1;
			visibility: visible;
			pointer-events: auto;
			transform: scale(1);
			transition:
				opacity 240ms var(--rail-out) 60ms,
				transform 320ms var(--rail-ease) 60ms,
				visibility 0s linear 0s;
		}

		@media (hover: hover) and (pointer: fine) {
			.rail-bubble:hover {
				background: rgb(255 253 250 / 0.07);
			}
		}

		:global(html.rail-floating:not(.rail-collapsed)) .rail-grip {
			display: grid;
		}

		:global(html.rail-floating:not(.rail-collapsed)) .rail-resize,
		:global(html.rail-floating:not(.rail-collapsed)) .rail-resize-left,
		:global(html.rail-floating:not(.rail-collapsed)) .rail-resize-top,
		:global(html.rail-floating:not(.rail-collapsed)) .rail-resize-y {
			display: block;
		}
	}

	/* ------------------------------------------------------------------ */
	/* Collapsed workspace rail                                            */
	/* A 64px icon strip. Every control keeps its hit target and menu;     */
	/* only the copy goes away, so the task never changes.                 */
	/* ------------------------------------------------------------------ */

	@media (min-width: 768px) and (min-height: 541px) {
		:global(html.rail-collapsed:not(.rail-floating)) .rail-main {
			padding: 12px 10px 8px;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-foot {
			padding: 8px 10px 10px;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-foot::before {
			right: 10px;
			left: 10px;
		}

		/* Keep every icon on the expanded icon column through the transition:
		   the row padding changes by the same 2px the main padding loses, so
		   only the rail's width and the copy animate — nothing hops or
		   slides across the fading labels. */
		:global(html.rail-collapsed:not(.rail-floating)) .rail-brand {
			padding: 0 0 0 11.5px;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-repo {
			padding: 0 0 0 12.5px;
			background: transparent;
			box-shadow: none;
			color: rgb(255 253 250 / 0.55);
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-item {
			padding: 0 0 0 12.5px;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .brand-title,
		:global(html.rail-collapsed:not(.rail-floating)) .repo-name,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-label,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-value,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-trailing,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-switch {
			display: none;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-overview-wrap {
			grid-template-rows: 0fr;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-overview {
			opacity: 0;
			visibility: hidden;
			transition:
				opacity 110ms var(--rail-out),
				visibility 0s linear 110ms;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .brand-title,
		:global(html.rail-collapsed:not(.rail-floating)) .repo-name,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-section,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-label,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-value,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-trailing,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-switch {
			opacity: 0;
			transform: translateX(-4px);
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-section-wrap {
			grid-template-rows: 0fr;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-search .rail-search-trigger {
			opacity: 1;
			visibility: visible;
			pointer-events: auto;
			transition:
				opacity 110ms var(--rail-out),
				visibility 0s linear 0s,
				background-color 130ms ease,
				color 130ms ease;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-search-field {
			opacity: 0;
			visibility: hidden;
			pointer-events: none;
			transition:
				opacity 110ms var(--rail-out),
				visibility 0s linear 110ms;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-group {
			margin-top: 8px;
			padding-top: 8px;
			border-top-color: var(--rail-hairline);
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-actions {
			margin-right: 0;
			margin-left: 0;
			padding-right: 0;
			padding-left: 0;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-actions .rail-notes {
			display: flex;
			opacity: 1;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-notes.is-warning .rail-icon {
			color: #ff9d7e;
		}
	}

	@media (min-width: 768px) and (min-height: 541px) and (hover: hover) and (pointer: fine) {
		:global(html.rail-collapsed:not(.rail-floating)) .rail-brand:hover,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-repo:hover {
			background: var(--rail-hover);
			box-shadow: none;
		}

		:global(html.rail-collapsed:not(.rail-floating)) .rail-repo:hover .rail-icon {
			color: var(--rail-text-strong);
		}
	}

	/* The notes shortcut enters only when collapsed; the collapsed rule above
	   outranks the shared starting style, so give it a matching entry state. */
	@starting-style {
		:global(html.rail-collapsed:not(.rail-floating)) .rail-actions .rail-notes {
			opacity: 0;
			transform: translateX(-4px);
		}
	}

	/* The collapsed state sets its own transition shorthands; give reduced
	   motion the last word for every crossfade it introduces. */
	/* ------------------------------------------------------------------ */
	/* Vertical density for the floating rail                              */
	/* Shortening the card folds secondary chrome away instead of letting  */
	/* the controls clip or scroll: repo becomes an icon, stats become a   */
	/* quiet values strip with a notes icon, and the footer turns into one */
	/* line of icon buttons. The dense step drops the overview entirely.   */
	/* ------------------------------------------------------------------ */

	.rail.is-compact .rail-main {
		padding: 10px 12px 6px;
	}

	.rail.is-compact .rail-head {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto;
		grid-template-areas: 'brand repo grip';
		align-items: center;
		gap: 2px;
		padding-bottom: 4px;
	}

	.rail.is-compact .rail-brand {
		grid-area: brand;
		height: 34px;
		padding: 0 8px;
		gap: 7px;
	}

	.rail.is-compact .rail-grip {
		grid-area: grip;
		position: static;
		width: 28px;
		height: 28px;
	}

	.rail.is-compact .rail-repo {
		grid-area: repo;
		justify-content: center;
		width: 30px;
		height: 30px;
		padding: 0;
		gap: 0;
	}

	.rail.is-compact .rail-repo .repo-name,
	.rail.is-compact .rail-repo .rail-trailing {
		display: none;
	}

	.rail.is-compact .rail-trailing,
	.rail.is-dense .rail-trailing {
		display: none;
	}

	.rail.is-compact .rail-overview-inner {
		flex-direction: row;
		align-items: center;
		gap: 6px;
		margin: 0;
		padding: 7px 8px 5px;
	}

	.rail.is-compact .overview-grid {
		display: flex;
		align-items: center;
		gap: 0;
		flex: 1;
		min-width: 0;
		margin: 0;
	}

	.rail.is-compact .overview-stat {
		flex: 1 1 0;
		min-width: 0;
		justify-content: center;
		padding: 0 2px;
	}

	.rail.is-compact .overview-stat + .overview-stat {
		border-left: 1px solid rgb(255 253 250 / 0.09);
	}

	.rail.is-compact .overview-stat dt {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.rail.is-compact .overview-stat dd {
		color: #b9b9b9;
		font-size: 11px;
	}

	.rail.is-compact .overview-notes {
		flex: none;
		justify-content: center;
		width: 26px;
		height: 26px;
		min-height: 0;
		margin: 0;
		padding: 0;
		gap: 0;
		border-radius: 6px;
	}

	.rail.is-compact .overview-notes-label,
	.rail.is-compact :global(.overview-notes-chevron) {
		display: none;
	}

	.rail.is-compact .rail-section {
		display: none;
	}

	.rail.is-compact .rail-group {
		margin-top: 4px;
		padding-top: 4px;
		border-top: 1px solid rgb(255 253 250 / 0.09);
	}

	.rail.is-compact .rail-item {
		height: 32px;
	}

	.rail.is-compact .rail-search-field,
	.rail.is-compact .rail-search .rail-search-trigger {
		height: 32px;
	}

	.rail.is-compact .rail-actions {
		margin-top: 6px;
		padding-top: 5px;
	}

	.rail.is-compact .rail-foot {
		flex-direction: row;
		align-items: center;
		gap: 2px;
		padding: 6px 12px 8px;
	}

	.rail.is-compact .rail-foot .rail-item {
		flex: 1 1 0;
		justify-content: center;
		width: auto;
		height: 34px;
		padding: 0;
		gap: 0;
	}

	.rail.is-compact .rail-foot .rail-label,
	.rail.is-compact .rail-foot .rail-value,
	.rail.is-compact .rail-foot .rail-trailing {
		display: none;
	}

	.rail.is-dense .rail-overview-wrap {
		grid-template-rows: 0fr;
	}

	.rail.is-dense .rail-overview {
		opacity: 0;
		visibility: hidden;
		transition:
			opacity 110ms var(--rail-out),
			visibility 0s linear 110ms;
	}

	.rail.is-dense .rail-main {
		padding: 8px 12px 4px;
	}

	.rail.is-dense .rail-head {
		padding-bottom: 2px;
	}

	.rail.is-dense .rail-brand {
		height: 32px;
	}

	.rail.is-dense .rail-grip {
		width: 26px;
		height: 26px;
	}

	.rail.is-dense .rail-repo {
		width: 28px;
		height: 28px;
	}

	.rail.is-dense .rail-group {
		margin-top: 3px;
		padding-top: 3px;
	}

	.rail.is-dense .rail-item {
		height: 30px;
	}

	.rail.is-dense .rail-search-field,
	.rail.is-dense .rail-search .rail-search-trigger {
		height: 30px;
	}

	.rail.is-dense .rail-actions {
		margin-top: 4px;
		padding-top: 4px;
	}

	.rail.is-dense .rail-foot {
		padding-top: 4px;
		padding-bottom: 8px;
	}

	.rail.is-dense .rail-foot .rail-item {
		height: 30px;
	}

	@media (prefers-reduced-motion: reduce) {
		.rail-main,
		.rail-foot,
		.rail-grip,
		.rail-bubble,
		.rail-resize::after,
		.rail-resize-left::after,
		.rail-resize-y::after,
		.rail-resize-top::after,
		.rail-dock-preview,
		:global(.rail-dock-ghost),
		.rail-section-wrap,
		.rail-group,
		.rail-foot::before,
		.rail-overview,
		.rail-actions .rail-notes,
		.rail-search .rail-search-trigger,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-search .rail-search-trigger,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-search-field,
		:global(html.rail-collapsed:not(.rail-floating)) .rail-overview {
			transition-duration: 0ms;
			transition-delay: 0ms;
		}
	}
</style>
