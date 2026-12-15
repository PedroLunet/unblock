<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { Controls, Panel, SvelteFlow, getNodesBounds, useSvelteFlow } from '@xyflow/svelte';
	import type { Edge, Node } from '@xyflow/svelte';
	import ChainFrame from './ChainFrame.svelte';
	import IssueNode from './IssueNode.svelte';
	import RoundedEdge from './RoundedEdge.svelte';
	import {
		EDGE_ACTIVE_COLOR,
		EDGE_ACTIVE_STROKE_WIDTH,
		edgeMarker,
		type BoardNode,
		type RoundedEdgeData
	} from './graph';

	interface Props {
		nodes: BoardNode[];
		edges: Edge[];
		highlightNodeId?: number | null;
		/** Width at the canvas right edge occupied by an open desktop drawer. */
		rightInset?: number;
		onissueclick: (issueNumber: number) => void;
		onpaneclick: () => void;
	}

	let {
		nodes = $bindable(),
		edges = $bindable(),
		highlightNodeId = null,
		rightInset = 0,
		onissueclick,
		onpaneclick
	}: Props = $props();

	let hasEdges = $derived(edges.length > 0);

	const nodeTypes = { issue: IssueNode, frame: ChainFrame };
	const edgeTypes = { rounded: RoundedEdge };

	const flow = useSvelteFlow();
	/** Issue cards read comfortably near 90% of their laid-out size. */
	const FOCUS_ZOOM = 0.9;
	/**
	 * Do not open a large board zoomed out into a texture. Below this scale the
	 * first view stays readable and is anchored to the top of the board; the
	 * fit control still gives the full overview. A graph whose whole shape is
	 * legible at OVERVIEW_MIN_ZOOM opens fitted, because topology is the point.
	 */
	const MIN_READ_ZOOM = 0.8;
	const OVERVIEW_MIN_ZOOM = 0.62;
	const COMPACT_ZOOM = 0.95;
	const COMPACT_QUERY = '(max-width: 767px), (max-height: 540px)';
	const DESKTOP_RAIL_QUERY = '(min-width: 768px) and (min-height: 541px)';
	const RAIL_TRANSITION_MS = 280;
	const RAIL_COLLAPSED_TRANSITION_MS = 220;
	const FIT_PAD = 24;
	const FOCUS_DURATION = 300;
	const CHROME_CLEARANCE = 12;
	const CHROME_SPRING_DAMPING = 0.8;
	const CHROME_SPRING_RESPONSE = 0.4;

	interface ChromeSlide {
		el: HTMLElement;
		x: number;
		vx: number;
		target: number;
	}

	let surface = $state<HTMLElement | null>(null);
	let chromeSlides: ChromeSlide[] = [];
	let chromeFrame: number | null = null;
	let chromeLastTime = 0;
	let fitFrame: number | null = null;
	let fitTimeout: ReturnType<typeof setTimeout> | null = null;
	let resizeTimer: ReturnType<typeof setTimeout> | null = null;
	let lastWidth = 0;

	let displayEdges = $derived.by(() => {
		const highlighted = highlightNodeId;
		if (highlighted === null) return edges;
		const nodeId = `issue-${highlighted}`;
		return edges.map((edge): Edge => {
			const connected = edge.source === nodeId || edge.target === nodeId;
			if (connected) {
				return {
					...edge,
					style: `stroke: ${EDGE_ACTIVE_COLOR}; stroke-width: ${EDGE_ACTIVE_STROKE_WIDTH};`,
					markerEnd: edgeMarker(EDGE_ACTIVE_COLOR)
				};
			}
			return {
				...edge,
				data: { ...(edge.data as RoundedEdgeData | undefined), dimmed: true }
			};
		});
	});

	function cancelFit(): void {
		if (fitFrame !== null) {
			cancelAnimationFrame(fitFrame);
			fitFrame = null;
		}
		if (fitTimeout !== null) {
			clearTimeout(fitTimeout);
			fitTimeout = null;
		}
	}

	onDestroy(() => {
		cancelFit();
		stopChromeAnimation();
		if (resizeTimer !== null) clearTimeout(resizeTimer);
	});

	onMount(() => {
		lastWidth = window.innerWidth;
		updateChromePlacement();
		window.addEventListener('resize', handleResize);
		window.addEventListener('unblock:railgeometry', updateChromePlacement);
		window.addEventListener('transitionend', handleTransitionEnd);
		return () => {
			window.removeEventListener('resize', handleResize);
			window.removeEventListener('unblock:railgeometry', updateChromePlacement);
			window.removeEventListener('transitionend', handleTransitionEnd);
		};
	});

	$effect(() => {
		// The legend mounts/leaves when the board gains or loses dependency edges;
		// the drawer inset shifts the right-side resting spot while a drawer is open.
		void hasEdges;
		void rightInset;
		updateChromePlacement();
	});

	function handleTransitionEnd(event: TransitionEvent): void {
		if (
			event.target instanceof Element &&
			event.target.classList.contains('rail') &&
			['transform', 'top', 'left', 'width', 'height'].includes(event.propertyName)
		) {
			updateChromePlacement();
		}
	}

	/**
	 * Keep the legend and zoom controls together on their default left edge
	 * unless the floating rail actually overlaps either corner they occupy.
	 * If it does, both move to the right side of the canvas together.
	 */
	function updateChromePlacement(): void {
		let blocked = false;
		if (surface) {
			const root = document.documentElement;
			const rail = document.querySelector<HTMLElement>('.rail');
			if (
				window.matchMedia(DESKTOP_RAIL_QUERY).matches &&
				root.classList.contains('rail-floating') &&
				!root.classList.contains('rail-collapsed') &&
				rail
			) {
				const railRect = rail.getBoundingClientRect();
				const hostRect = surface.getBoundingClientRect();
				if (railRect.width >= 2 && railRect.height >= 2) {
					const left = railRect.left - hostRect.left - CHROME_CLEARANCE;
					const right = railRect.right - hostRect.left + CHROME_CLEARANCE;
					const top = railRect.top - hostRect.top - CHROME_CLEARANCE;
					const bottom = railRect.bottom - hostRect.top + CHROME_CLEARANCE;
					const overlaps = (
						zoneLeft: number,
						zoneTop: number,
						zoneRight: number,
						zoneBottom: number
					) => left < zoneRight && right > zoneLeft && top < zoneBottom && bottom > zoneTop;
					const legend = surface.querySelector<HTMLElement>('.board-legend');
					if (legend) {
						const panel = legend.closest<HTMLElement>('.svelte-flow__panel');
						const styles = panel ? getComputedStyle(panel) : null;
						const marginLeft = Number.parseFloat(styles?.marginLeft ?? '') || 15;
						const marginTop = Number.parseFloat(styles?.marginTop ?? '') || 15;
						blocked = overlaps(
							marginLeft,
							marginTop,
							marginLeft + legend.offsetWidth,
							marginTop + legend.offsetHeight
						);
					}
					if (!blocked) {
						const controls = surface.querySelector<HTMLElement>('.svelte-flow__controls');
						if (controls) {
							const styles = getComputedStyle(controls);
							const marginLeft = Number.parseFloat(styles.marginLeft) || 15;
							const marginBottom = Number.parseFloat(styles.marginBottom) || 15;
							const zoneTop = surface.clientHeight - marginBottom - controls.offsetHeight;
							blocked = overlaps(
								marginLeft,
								zoneTop,
								marginLeft + controls.offsetWidth,
								surface.clientHeight - marginBottom
							);
						}
					}
				}
			}
		}
		syncChromeSlides(blocked);
	}

	function applyChromeSlide(slide: ChromeSlide): void {
		slide.el.style.transform =
			Math.abs(slide.x) < 0.01 ? '' : `translate3d(${slide.x.toFixed(2)}px, 0, 0)`;
	}

	function stopChromeAnimation(): void {
		if (chromeFrame === null) return;
		cancelAnimationFrame(chromeFrame);
		chromeFrame = null;
	}

	function startChromeAnimation(): void {
		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (reduced) {
			stopChromeAnimation();
			for (const slide of chromeSlides) {
				slide.x = slide.target;
				slide.vx = 0;
				slide.el.style.willChange = '';
				applyChromeSlide(slide);
			}
			return;
		}
		const unsettled = chromeSlides.some(
			(slide) => Math.abs(slide.x - slide.target) > 0.01 || Math.abs(slide.vx) > 0.01
		);
		if (!unsettled) return;
		for (const slide of chromeSlides) {
			if (Math.abs(slide.x - slide.target) > 0.01 || Math.abs(slide.vx) > 0.01) {
				slide.el.style.willChange = 'transform';
			}
		}
		if (chromeFrame !== null) return;
		chromeLastTime = performance.now();
		chromeFrame = requestAnimationFrame(stepChromeAnimation);
	}

	function stepChromeAnimation(now: number): void {
		const elapsed = Math.max(0, (now - chromeLastTime) / 1000);
		chromeLastTime = now;
		const dt = Math.min(elapsed || 1 / 60, 0.05);
		const omega = (2 * Math.PI) / CHROME_SPRING_RESPONSE;
		const stiffness = omega * omega;
		const damping = 2 * CHROME_SPRING_DAMPING * omega;
		const maxStep = 1 / 240;
		const steps = Math.max(1, Math.ceil(dt / maxStep));
		const h = dt / steps;
		let active = false;
		for (const slide of chromeSlides) {
			for (let i = 0; i < steps; i++) {
				const accel = -stiffness * (slide.x - slide.target) - damping * slide.vx;
				slide.vx += accel * h;
				slide.x += slide.vx * h;
			}
			if (Math.abs(slide.x - slide.target) < 0.25 && Math.abs(slide.vx) < 1.5) {
				slide.x = slide.target;
				slide.vx = 0;
				slide.el.style.willChange = '';
			} else {
				active = true;
			}
			applyChromeSlide(slide);
		}
		if (active) {
			chromeFrame = requestAnimationFrame(stepChromeAnimation);
		} else {
			chromeFrame = null;
		}
	}

	function syncChromeSlides(blocked: boolean): void {
		if (!surface) {
			stopChromeAnimation();
			return;
		}
		const elements: HTMLElement[] = [];
		const legend = surface.querySelector<HTMLElement>('.board-legend');
		if (legend?.parentElement) elements.push(legend.parentElement);
		const controls = surface.querySelector<HTMLElement>('.svelte-flow__controls');
		if (controls) elements.push(controls);
		chromeSlides = chromeSlides.filter(
			(slide) => slide.el.isConnected && elements.includes(slide.el)
		);
		for (const el of elements) {
			const styles = getComputedStyle(el);
			const marginLeft = Number.parseFloat(styles.marginLeft) || 15;
			const marginRight = Number.parseFloat(styles.marginRight) || 15;
			const target = blocked
				? Math.max(0, surface.clientWidth - rightInset - el.offsetWidth - marginLeft - marginRight)
				: 0;
			let slide = chromeSlides.find((entry) => entry.el === el);
			if (!slide) {
				slide = { el, x: target, vx: 0, target };
				chromeSlides.push(slide);
				applyChromeSlide(slide);
				continue;
			}
			if (Math.abs(slide.target - target) > 0.01) {
				slide.target = target;
				startChromeAnimation();
			}
		}
	}

	/** Keep the board readable when the window rotates or the rail resizes. */
	function handleResize(): void {
		updateChromePlacement();
		if (Math.abs(window.innerWidth - lastWidth) < 48) return;
		lastWidth = window.innerWidth;
		if (resizeTimer !== null) clearTimeout(resizeTimer);
		resizeTimer = setTimeout(() => {
			resizeTimer = null;
			fitView();
		}, 240);
	}

	export function fitView(): void {
		cancelFit();
		const fit = () => {
			fitFrame = null;
			const nodes = flow.getNodes();
			const width = surface?.clientWidth ?? 0;
			const height = surface?.clientHeight ?? 0;
			if (nodes.length === 0 || !width || !height) return;

			const bounds = getNodesBounds(nodes);
			const insets = boardInsets();
			const minRead = minReadZoom();
			const availableWidth = Math.max(120, width - insets.left - insets.right - FIT_PAD);
			const availableHeight = Math.max(120, height - insets.top - FIT_PAD);
			const natural = Math.min(
				availableWidth / Math.max(1, bounds.width),
				availableHeight / Math.max(1, bounds.height)
			);
			const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220;
			const floor = edges.length > 0 ? Math.min(OVERVIEW_MIN_ZOOM, minRead) : minRead;
			const centered = natural >= floor;
			const zoom = centered ? Math.min(natural, 1) : minRead;

			if (centered) {
				void flow.setViewport(
					{
						x: insets.left + (availableWidth - bounds.width * zoom) / 2 - bounds.x * zoom,
						y: insets.top + (availableHeight - bounds.height * zoom) / 2 - bounds.y * zoom,
						zoom
					},
					{ duration }
				);
				return;
			}

			// Too much independent board to fit legibly: show the top-left at
			// reading scale; the fit control still offers the whole overview.
			const anchor = topFrameBounds(nodes);
			void flow.setViewport(
				{
					x: insets.left - anchor.x * zoom,
					y: insets.top - anchor.y * zoom,
					zoom
				},
				{ duration }
			);
		};
		fitFrame = requestAnimationFrame(() => {
			fitFrame = requestAnimationFrame(fit);
		});
		// A second, instant fit once Svelte Flow has measured the rebuilt nodes.
		fitTimeout = setTimeout(() => {
			fitTimeout = null;
			const nodes = flow.getNodes();
			if (nodes.length === 0) return;
			const width = surface?.clientWidth ?? 0;
			const height = surface?.clientHeight ?? 0;
			if (!width || !height) return;
			const bounds = getNodesBounds(nodes);
			const insets = boardInsets();
			const minRead = minReadZoom();
			const availableWidth = Math.max(120, width - insets.left - insets.right - FIT_PAD);
			const availableHeight = Math.max(120, height - insets.top - FIT_PAD);
			const natural = Math.min(
				availableWidth / Math.max(1, bounds.width),
				availableHeight / Math.max(1, bounds.height)
			);
			const zoom = natural >= minRead ? Math.min(natural, 1) : minRead;
			const floor = edges.length > 0 ? Math.min(OVERVIEW_MIN_ZOOM, minRead) : minRead;
			const centered = natural >= floor;
			const zoomFinal = centered ? Math.min(natural, 1) : zoom;
			const anchor = topFrameBounds(nodes);
			const origin = centered ? bounds : anchor;
			const x = centered
				? insets.left + (availableWidth - bounds.width * zoomFinal) / 2 - origin.x * zoomFinal
				: insets.left - origin.x * zoomFinal;
			const y = centered
				? insets.top + (availableHeight - bounds.height * zoomFinal) / 2 - origin.y * zoomFinal
				: insets.top - origin.y * zoomFinal;
			void flow.setViewport({ x, y, zoom: zoomFinal }, { duration: 0 });
		}, 200);
	}

	interface FloatingPanelRect {
		left: number;
		right: number;
		width: number;
	}

	/** The expanded floating rail's rect in canvas-local pixels, if it is open. */
	function floatingPanelRect(): FloatingPanelRect | null {
		if (!surface || !window.matchMedia(DESKTOP_RAIL_QUERY).matches) return null;
		const root = document.documentElement;
		if (!root.classList.contains('rail-floating')) return null;
		// The tiny collapsed bubble is a cursor-sized shortcut, not a panel
		// worth reserving board space around.
		if (root.classList.contains('rail-collapsed')) return null;
		const rail = document.querySelector<HTMLElement>('.rail');
		if (!rail) return null;
		const rect = rail.getBoundingClientRect();
		const host = surface.getBoundingClientRect();
		if (rect.width < 2 || rect.height < 2) return null;
		return {
			left: rect.left - host.left,
			right: rect.right - host.left,
			width: rect.width
		};
	}

	function boardInsets(): { left: number; right: number; top: number } {
		const compact = window.matchMedia(COMPACT_QUERY).matches;
		// Reserve the top band for the legend and the status chip; the board
		// starts underneath its own chrome instead of colliding with it.
		if (compact) return { left: 16, right: 0, top: 84 };
		let left = 20;
		let right = 0;
		const panel = floatingPanelRect();
		if (panel && surface) {
			const width = surface.clientWidth;
			const gap = 16;
			// A floating card may sit anywhere; keep the board on the wider
			// remaining side of it instead of always assuming a left column.
			if (panel.left + panel.width / 2 < width / 2) {
				left = Math.max(left, panel.right + gap);
			} else {
				right = Math.max(right, width - panel.left + gap);
			}
		}
		return { left, right, top: 56 };
	}

	function minReadZoom(): number {
		return window.matchMedia(COMPACT_QUERY).matches ? COMPACT_ZOOM : MIN_READ_ZOOM;
	}

	/** The topmost frame (the chains, when present) anchors the readable view. */
	function topFrameBounds(nodes: Node[]): { x: number; y: number } {
		const frames = nodes.filter((node) => node.type === 'frame');
		const pool = frames.length > 0 ? frames : nodes;
		const top = pool.reduce((best, node) => {
			if (node.position.y < best.position.y) return node;
			if (node.position.y === best.position.y && node.position.x < best.position.x) return node;
			return best;
		});
		const rect = getNodesBounds([top]);
		return { x: rect.x, y: rect.y };
	}

	function focusEase(t: number): number {
		return 1 - (1 - t) ** 3;
	}

	/** CSS cubic-bezier(0.32, 0.72, 0, 1), matching the rail's layout transition. */
	function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
		const cx = 3 * x1;
		const bx = 3 * (x2 - x1) - cx;
		const ax = 1 - cx - bx;
		const cy = 3 * y1;
		const by = 3 * (y2 - y1) - cy;
		const ay = 1 - cy - by;
		const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
		const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
		const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
		return (x: number) => {
			let t = x;
			for (let i = 0; i < 6; i++) {
				const delta = sampleX(t) - x;
				if (Math.abs(delta) < 1e-4) break;
				const slope = slopeX(t);
				if (Math.abs(slope) < 1e-6) break;
				t -= delta / slope;
			}
			t = Math.min(1, Math.max(0, t));
			return sampleY(t);
		};
	}

	const railEase = cubicBezier(0.32, 0.72, 0, 1);

	/**
	 * Keep the graph anchored on screen while the rail detaches from or rejoins
	 * the shell layout. The viewport translation cancels the shell padding
	 * change over the same duration and easing as the CSS transition.
	 */
	export function compensateRailChange(nextFloating: boolean): void {
		if (!surface || !window.matchMedia(DESKTOP_RAIL_QUERY).matches) return;
		const root = document.documentElement;
		const railWidth =
			Number.parseFloat(getComputedStyle(root).getPropertyValue('--rail-width')) || 0;
		const currentLeft = surface.getBoundingClientRect().left;
		const nextLeft = nextFloating ? 0 : railWidth;
		const dx = currentLeft - nextLeft;
		if (Math.abs(dx) < 1) return;
		const viewport = flow.getViewport();
		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const duration = reduced
			? 0
			: root.classList.contains('rail-collapsed')
				? RAIL_COLLAPSED_TRANSITION_MS
				: RAIL_TRANSITION_MS;
		void flow.setViewport(
			{ x: viewport.x + dx, y: viewport.y, zoom: viewport.zoom },
			{ duration, ease: railEase }
		);
	}

	/**
	 * Mirror a search selection into Svelte Flow's own selection so the opened
	 * issue shows the same ring a clicked card would. The previous card is
	 * deselected in the same pass, keeping the ring on the current drawer.
	 */
	export function selectIssue(issueNumber: number): void {
		const target = `issue-${issueNumber}`;
		for (const node of flow.getNodes()) {
			const selected = node.id === target;
			if (node.selected !== selected) flow.updateNode(node.id, { selected });
		}
	}

	export function focusIssue(issueNumber: number): void {
		const node = flow.getInternalNode(`issue-${issueNumber}`);
		if (!node) return;

		const width = node.measured.width ?? node.width ?? 0;
		const height = node.measured.height ?? node.height ?? 0;
		if (!width || !height) return;

		cancelFit();
		const x = node.internals.positionAbsolute.x + width / 2;
		const y = node.internals.positionAbsolute.y + height / 2;
		const zoom = Math.max(flow.getZoom(), FOCUS_ZOOM);
		// Center the focused card in the area left clear by a floating rail and
		// the 460px desktop drawer, instead of letting either cover the card.
		const hostWidth = surface?.clientWidth ?? window.innerWidth;
		let usableLeft = 0;
		let usableRight = hostWidth;
		const panel = floatingPanelRect();
		if (panel) {
			if (panel.left + panel.width / 2 < hostWidth / 2) usableLeft = panel.right;
			else usableRight = panel.left;
		}
		if (window.innerWidth >= 1024) usableRight = Math.min(usableRight, hostWidth - 460);
		const usableCenter = (usableLeft + usableRight) / 2;
		const screenShift = usableCenter - hostWidth / 2;
		const shift = -screenShift / zoom;
		void flow.setCenter(x + shift, y, {
			zoom,
			duration: FOCUS_DURATION,
			ease: focusEase
		});
	}

	function handleNodeClick(event: { node: BoardNode }): void {
		const node = event.node;
		if (node.type !== 'issue') return;
		const match = /^issue-(\d+)$/.exec(node.id);
		if (!match) return;
		const issueNumber = Number(match[1]);
		focusIssue(issueNumber);
		onissueclick(issueNumber);
	}
</script>

<div
	bind:this={surface}
	class="board-surface h-full w-full"
	role="region"
	aria-label="Issue dependency canvas"
>
	<SvelteFlow
		bind:nodes
		edges={displayEdges}
		{nodeTypes}
		{edgeTypes}
		minZoom={0.1}
		maxZoom={1.5}
		nodesConnectable={false}
		nodesDraggable={false}
		panOnScroll={true}
		panOnScrollSpeed={0.6}
		zoomOnPinch={true}
		zoomOnDoubleClick={false}
		onlyRenderVisibleElements
		forceColorMode="light"
		onnodeclick={handleNodeClick}
		{onpaneclick}
	>
		{#if hasEdges}
			<Panel position="top-left">
				<div class="board-legend">
					<span class="legend-line" aria-hidden="true"></span>
					blocks
				</div>
			</Panel>
		{/if}
		<Controls position="bottom-left" showZoom showFitView showLock={false} />
	</SvelteFlow>
</div>

<style>
	.board-legend {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 11px;
		border: 1px solid color-mix(in oklab, var(--color-warm) 86%, white);
		border-radius: 6px;
		background: color-mix(in oklab, var(--color-paper) 92%, transparent);
		box-shadow: 0 1px 2px rgb(16 16 16 / 0.04);
		color: var(--color-muted);
		font-family: var(--font-sans);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.07em;
		line-height: 1;
		text-transform: uppercase;
		-webkit-backdrop-filter: blur(8px);
		backdrop-filter: blur(8px);
	}

	.legend-line {
		width: 20px;
		height: 2px;
		background: #b7aea4;
	}

	/* Both left-anchored chrome pieces stay at left:0 and slide with transforms
	   when the floating rail overlaps either corner they occupy. */

	/* The top band belongs to the status chip on a phone; the legend would be
	   a second piece of chrome saying the same thing. */
	@media (max-width: 767px), (max-height: 540px) {
		.board-surface :global(.svelte-flow__panel.top.left) {
			display: none;
		}
	}
</style>
