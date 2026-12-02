<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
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
		/** Space covered by the desktop drawer; keep a focused card clear of it. */
		focusInsetRight?: number;
		/** The split gutter is being dragged; defer fitting until release. */
		isResizing?: boolean;
		onissueclick: (issueNumber: number) => void;
		onpaneclick: () => void;
	}

	let {
		nodes = $bindable(),
		edges = $bindable(),
		highlightNodeId = null,
		focusInsetRight = 220,
		isResizing = false,
		onissueclick,
		onpaneclick
	}: Props = $props();

	let hasEdges = $derived(edges.length > 0);

	// Selection is shared with the board pane. Svelte Flow owns click selection,
	// so mirror the external focus onto the node ring as well as the edges.
	$effect(() => {
		const highlighted = highlightNodeId;
		const nodeId = highlighted === null ? null : `issue-${highlighted}`;
		untrack(() => {
			let changed = false;
			const next = nodes.map((node) => {
				const selected = node.id === nodeId;
				if (Boolean(node.selected) === selected) return node;
				changed = true;
				return { ...node, selected };
			});
			if (changed) nodes = next;
		});
	});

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
	const FIT_PAD = 24;
	const FOCUS_DURATION = 300;

	let surface = $state<HTMLElement | null>(null);
	let fitFrame: number | null = null;
	let fitTimeout: ReturnType<typeof setTimeout> | null = null;
	let resizeTimer: ReturnType<typeof setTimeout> | null = null;
	let lastWidth = 0;
	let observedWidth = 0;
	let sizeObserver: ResizeObserver | null = null;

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
		if (resizeTimer !== null) clearTimeout(resizeTimer);
		sizeObserver?.disconnect();
	});

	// A fit queued just before the pointer grabbed the gutter must not fire
	// mid-drag and move the graph under the user. Any real pane resize during
	// the drag is settled once the pointer is released.
	let resizePending = false;
	$effect(() => {
		if (isResizing) {
			if (resizeTimer !== null) {
				clearTimeout(resizeTimer);
				resizeTimer = null;
			}
			return;
		}
		if (!resizePending) return;
		resizePending = false;
		scheduleResizeFit();
	});

	onMount(() => {
		lastWidth = window.innerWidth;
		observedWidth = surface?.clientWidth ?? 0;
		window.addEventListener('resize', handleResize);
		// The rail collapsing and the board pane opening resize the surface
		// without resizing the window; refit when the canvas itself changes.
		if (surface && typeof ResizeObserver !== 'undefined') {
			sizeObserver = new ResizeObserver((entries) => {
				const width = entries[0]?.contentRect.width ?? 0;
				if (!observedWidth) {
					observedWidth = width;
					return;
				}
				if (Math.abs(width - observedWidth) < 48) return;
				observedWidth = width;
				if (isResizing) {
					resizePending = true;
					return;
				}
				scheduleResizeFit();
			});
			sizeObserver.observe(surface);
		}
		return () => {
			window.removeEventListener('resize', handleResize);
			sizeObserver?.disconnect();
		};
	});

	/** Keep the graph readable when the window rotates or the pane resizes. */
	function handleResize(): void {
		if (Math.abs(window.innerWidth - lastWidth) < 48) return;
		lastWidth = window.innerWidth;
		if (isResizing) return;
		scheduleResizeFit();
	}

	function scheduleResizeFit(): void {
		if (resizeTimer !== null) clearTimeout(resizeTimer);
		resizeTimer = setTimeout(() => {
			resizeTimer = null;
			// A split opens around the issue already in focus; keep it on screen
			// instead of fitting the whole graph back to a texture.
			if (highlightNodeId !== null) focusIssue(highlightNodeId);
			else fitView();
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
			const availableWidth = Math.max(120, width - insets.left - FIT_PAD);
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
			const availableWidth = Math.max(120, width - insets.left - FIT_PAD);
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

	function boardInsets(): { left: number; top: number } {
		const compact = window.matchMedia(COMPACT_QUERY).matches;
		// Reserve the top band for the legend and the status pill; the board
		// starts underneath its own chrome instead of colliding with it.
		if (compact) return { left: 16, top: 84 };
		// The rail sits in the page layout beside the canvas, so the surface is
		// already clear of it; only the legend needs a small inset here.
		return { left: 20, top: 56 };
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
		// On desktop the drawer covers the right edge; in a split the drawer sits
		// over the board pane, so the graph card can stay centred.
		const drawerShift = window.innerWidth >= 1024 ? focusInsetRight : 0;
		void flow.setCenter(x + drawerShift, y, {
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
		border-radius: 999px;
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
		border-radius: 999px;
		background: #b7aea4;
	}

	/* The top band belongs to the status pill on a phone; the legend would be
	   a second piece of chrome saying the same thing. */
	@media (max-width: 767px), (max-height: 540px) {
		.board-surface :global(.svelte-flow__panel.top.left) {
			display: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.board-legend {
			transition: none;
		}
	}
</style>
