/**
 * Cover Flow for the board's horizontal column strip.
 *
 * Each real column is rotated by its distance from the scrollport centre and
 * pushed back into the shared perspective. The active column sits flat; its
 * neighbours lean and recede. No content is cloned; only the column elements
 * themselves are transformed.
 */

/** Maximum lean in degrees at one column step from the centre. */
const ANGLE_PER_STEP = 20;
/** Maximum extra backward travel in pixels at one column step. */
const DEPTH_PER_STEP = 60;
/** How many column steps the fan keeps growing before it clamps. */
const MAX_STEPS = 1.4;

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function columnCarousel(node: HTMLElement): { destroy: () => void } {
	let columns: HTMLElement[] = [];
	let centers: number[] = [];
	let width = 0;
	let pitch = 328;
	let recenterOnMeasure = false;
	let destroyed = false;

	function measure(): void {
		width = node.clientWidth;
		columns = Array.from(node.querySelectorAll<HTMLElement>(':scope > .board-column'));
		centers = columns.map((column) => column.offsetLeft + column.offsetWidth / 2);
		if (centers.length > 1) {
			const next = centers[1] - centers[0];
			if (next > 1) pitch = next;
		}
	}

	function update(): void {
		if (destroyed) return;
		// A pane resize should reflow the fan even if the resize observer is
		// delivered a frame late.
		if (node.clientWidth !== width) measure();
		if (columns.length === 0) return;
		const viewportCenter = width / 2;
		const scroll = node.scrollLeft;
		for (let index = 0; index < columns.length; index++) {
			const column = columns[index];
			const distance = centers[index] - scroll - viewportCenter;
			const steps = clamp(distance / pitch, -MAX_STEPS, MAX_STEPS);
			const angle = steps * ANGLE_PER_STEP;
			const depth = Math.abs(steps) * DEPTH_PER_STEP;
			column.style.transform = `translateZ(${(-depth).toFixed(2)}px) rotateY(${angle.toFixed(3)}deg)`;
			// Keep the front column above its neighbours where the browser falls
			// back to flat paint order, but stay below the drag ghost and toasts.
			column.style.zIndex = `${Math.max(0, 3 - Math.round(Math.abs(steps) * 2))}`;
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
			}
			columns = [];
			centers = [];
		}
	};
}
