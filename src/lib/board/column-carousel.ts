/**
 * Cover Flow for the board's horizontal column strip.
 *
 * Every column that fits fully in the scrollport stays dead flat, so the flat
 * front grows with the board pane. Once a column starts to clip at the edge it
 * leans back into the shared perspective and dims slightly. No content is
 * cloned; only the column elements themselves are transformed.
 */

/** Lean in degrees for each column step of overhang past the flat front. */
const ANGLE_PER_STEP = 20;
/** Backward travel in pixels for each step of overhang. */
const DEPTH_PER_STEP = 60;
/** How many overhang steps the fan keeps growing before it clamps. */
const MAX_STEPS = 1.4;

export function columnCarousel(node: HTMLElement): { destroy: () => void } {
	interface Shades {
		left: HTMLElement | null;
		right: HTMLElement | null;
	}

	let columns: HTMLElement[] = [];
	let centers: number[] = [];
	let shades: Shades[] = [];
	let width = 0;
	let pitch = 328;
	let recenterOnMeasure = false;
	let destroyed = false;

	function measure(): void {
		width = node.clientWidth;
		columns = Array.from(node.querySelectorAll<HTMLElement>(':scope > .board-column'));
		centers = columns.map((column) => column.offsetLeft + column.offsetWidth / 2);
		shades = columns.map((column) => ({
			left: column.querySelector<HTMLElement>(':scope > .carousel-shade.left'),
			right: column.querySelector<HTMLElement>(':scope > .carousel-shade.right')
		}));
		if (centers.length > 1) {
			const next = centers[1] - centers[0];
			if (next > 1) pitch = next;
		}
	}

	function update(): void {
		if (destroyed) return;
		// A pane resize should reflow the flat band even if the resize observer
		// is delivered a frame late.
		if (node.clientWidth !== width) measure();
		if (columns.length === 0) return;
		const viewportCenter = width / 2;
		const scroll = node.scrollLeft;
		for (let index = 0; index < columns.length; index++) {
			const column = columns[index];
			const distance = centers[index] - scroll - viewportCenter;
			// Stay perfectly flat while the whole column fits in the board. As it
			// starts to clip at the viewport edge, ease it into the fan. A wider
			// pane therefore has a wider flat front, not one fixed column.
			const flatHalf = Math.max(0, (width - column.offsetWidth) / 2);
			const excess = Math.max(0, Math.abs(distance) - flatHalf);
			const steps = Math.min(MAX_STEPS, excess / pitch);
			const angle = Math.sign(distance) * steps * ANGLE_PER_STEP;
			const depth = steps * DEPTH_PER_STEP;
			column.style.transform = `translateZ(${(-depth).toFixed(2)}px) rotateY(${angle.toFixed(3)}deg)`;
			// The further a column is into the fan, the more it recedes. The flat
			// front stays at full strength.
			column.style.opacity = `${(1 - Math.min(0.3, steps * 0.22)).toFixed(3)}`;
			// Shade the outer edge of the lean, so the column reads as a surface
			// turning away rather than a flat panel with reduced opacity.
			const shade = Math.min(1, steps * 0.9).toFixed(3);
			const pair = shades[index];
			if (pair?.left) pair.left.style.opacity = distance < -0.5 ? shade : '0';
			if (pair?.right) pair.right.style.opacity = distance > 0.5 ? shade : '0';
			// Keep the front column above its neighbours where the browser falls
			// back to flat paint order, but stay below the drag ghost and toasts.
			column.style.zIndex = `${Math.max(0, 3 - Math.round(steps * 2))}`;
		}
	}

	function recenterNearest(): void {
		if (centers.length === 0) return;
		const viewportCenter = node.scrollLeft + width / 2;
		let nearest = centers[0];
		for (const center of centers) {
			if (Math.abs(center - viewportCenter) < Math.abs(nearest - viewportCenter)) {
				nearest = center;
			}
		}
		const max = Math.max(0, node.scrollWidth - width);
		const next = Math.min(max, Math.max(0, nearest - width / 2));
		if (Math.abs(next - node.scrollLeft) > 0.5) node.scrollLeft = next;
	}

	function refresh(): void {
		measure();
		if (recenterOnMeasure) {
			recenterOnMeasure = false;
			recenterNearest();
		}
		update();
	}

	const onScroll = (): void => update();
	const onResize = (): void => refresh();
	const onMutation = (): void => {
		recenterOnMeasure = true;
		refresh();
	};

	node.addEventListener('scroll', onScroll, { passive: true });
	const resizeObserver =
		typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
	resizeObserver?.observe(node);
	const mutationObserver =
		typeof MutationObserver !== 'undefined' ? new MutationObserver(onMutation) : null;
	mutationObserver?.observe(node, { childList: true });

	refresh();

	return {
		destroy(): void {
			destroyed = true;
			node.removeEventListener('scroll', onScroll);
			resizeObserver?.disconnect();
			mutationObserver?.disconnect();
			for (const column of columns) {
				column.style.removeProperty('transform');
				column.style.removeProperty('z-index');
				column.style.removeProperty('opacity');
			}
			columns = [];
			centers = [];
			shades = [];
		}
	};
}
