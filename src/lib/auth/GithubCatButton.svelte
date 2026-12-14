<script lang="ts">
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import {
		GITHUB_MARK,
		LEG_WIDTH,
		REST_POSE,
		VIEW,
		buildCat,
		leap,
		returnHome,
		smoothstep,
		watchPose,
		type CatGeometry,
		type Pose
	} from './cat';

	type Variant = 'primary' | 'compact';

	interface Props extends Omit<HTMLButtonAttributes, 'children'> {
		label?: string;
		variant?: Variant;
		/** Size of the GitHub mark, which also sets the cat's scale. */
		size?: number;
	}

	let {
		label = 'Continue with GitHub',
		variant = 'primary',
		size = 18,
		class: className = '',
		type = 'button',
		...rest
	}: Props = $props();

	const uid = $props.id();
	const clipPath = `M-2000 -200h4000v400h-4000ZM${VIEW.x - VIEW.r} ${VIEW.y}a${VIEW.r} ${VIEW.r} 0 1 0 ${2 * VIEW.r} 0a${VIEW.r} ${VIEW.r} 0 1 0 ${-(2 * VIEW.r)} 0Z`;

	let buttonEl = $state<HTMLButtonElement | null>(null);
	let markEl = $state<HTMLSpanElement | null>(null);
	let catAnchor = $state<SVGGElement | null>(null);
	let holeRoot = $state<SVGGElement | null>(null);
	let inkRoot = $state<SVGGElement | null>(null);
	let holeEyeLeft = $state<SVGEllipseElement | null>(null);
	let holeEyeRight = $state<SVGEllipseElement | null>(null);
	let inkEyeLeft = $state<SVGEllipseElement | null>(null);
	let inkEyeRight = $state<SVGEllipseElement | null>(null);

	function drawInto(
		root: SVGGElement | null,
		eyes: readonly [SVGEllipseElement | null, SVGEllipseElement | null],
		tone: 'hole' | 'ink',
		pose: Pose | null
	): void {
		if (!root) return;
		const geometry: CatGeometry | null = pose ? buildCat(pose) : null;
		const visible = geometry !== null && (tone === 'hole' || geometry.clip >= 1);
		root.style.display = visible ? '' : 'none';
		if (!geometry || !visible) return;

		for (const part of ['body', 'legs', 'tail', 'head'] as const) {
			for (const node of root.querySelectorAll<SVGPathElement>(`[data-part="${part}"]`)) {
				node.setAttribute('d', geometry[part]);
			}
		}

		eyes.forEach((eye, index) => {
			if (!eye) return;
			const shape = geometry.eyes[index];
			eye.setAttribute('cx', String(shape.cx));
			eye.setAttribute('cy', String(shape.cy));
			eye.setAttribute('rx', String(shape.rx));
			eye.setAttribute('ry', String(shape.ry));
			eye.setAttribute('transform', `rotate(${shape.turn} ${shape.cx} ${shape.cy})`);
		});
	}

	$effect(() => {
		const el = buttonEl;
		const mark = markEl;
		const anchor = catAnchor;
		const hole = holeRoot;
		const ink = inkRoot;
		if (!el || !mark || !anchor || !hole || !ink) return;

		const button = el;
		const markNode = mark;
		const anchorNode = anchor;

		if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			delete button.dataset.alive;
			return;
		}

		const holeEyes = [holeEyeLeft, holeEyeRight] as const;
		const inkEyes = [inkEyeLeft, inkEyeRight] as const;
		const scale = size / 24;

		let state: 'rest' | 'watch' | 'calm' | 'bolt' | 'gone' | 'back' = 'rest';
		let frameId = 0;
		let lastTime = 0;
		let pointerX = VIEW.x;
		let pointerY = VIEW.y;
		let inside = false;
		let watchEye = 0;
		let alert = 0;
		let yaw = 0;
		let yawVelocity = 0;
		let pitch = 0;
		let pitchVelocity = 0;
		let jumpStart = 0;
		let boltStart = 0;
		let leftAt = 0;
		let boltFrom: Pose = REST_POSE;
		let boltX = REST_POSE.x;
		let anchorX = 0;
		let anchorY = 0;
		let buttonWidth = 0;
		let tapTimer: ReturnType<typeof setTimeout> | undefined;

		function measure(): void {
			anchorX = markNode.offsetLeft;
			anchorY = markNode.offsetTop;
			buttonWidth = button.offsetWidth;
			anchorNode.setAttribute('transform', `translate(${anchorX} ${anchorY}) scale(${scale})`);
		}

		function offscreen(direction: -1 | 1): number {
			return direction < 0 ? -anchorX / scale : (buttonWidth - anchorX) / scale;
		}

		function draw(pose: Pose | null): void {
			drawInto(hole, holeEyes, 'hole', pose);
			drawInto(ink, inkEyes, 'ink', pose);
		}

		function rest(): void {
			state = 'rest';
			watchEye = 0;
			alert = 0;
			delete button.dataset.alive;
		}

		function frame(now: number): void {
			const time = now / 1000;
			const dt = lastTime ? Math.min(0.05, time - lastTime) : 1 / 60;
			lastTime = time;

			const targetYaw = inside ? Math.max(-1, Math.min(1, (pointerX - VIEW.x) / 40)) : 0;
			const targetPitch = inside ? Math.max(-1, Math.min(1, (pointerY - VIEW.y) / 26)) : 0;

			yawVelocity += ((targetYaw - yaw) * 300 - 27 * yawVelocity) * dt;
			yaw += yawVelocity * dt;
			pitchVelocity += ((targetPitch - pitch) * 300 - 27 * pitchVelocity) * dt;
			pitch += pitchVelocity * dt;

			let nextPose: Pose | null = null;
			let keepGoing = true;

			if (state === 'watch') {
				watchEye = Math.min(1, watchEye + dt / 0.09);
				const distance = Math.hypot(pointerX - VIEW.x, pointerY - VIEW.y);
				alert = Math.min(1, alert + dt / (distance > 13 ? 0.5 : 0.22));
				const watched = watchPose(yaw, pitch, watchEye, smoothstep(0.4, 1, alert), time);
				nextPose = watched;

				if (inside) {
					if (alert >= 1) {
						state = 'bolt';
						boltStart = time;
						boltFrom = watched;
						boltX = REST_POSE.x;
					}
				} else {
					state = 'calm';
					jumpStart = time;
				}
			} else if (state === 'calm') {
				alert = Math.max(0, alert - dt / 0.3);
				if (time - jumpStart > 0.45) {
					watchEye = Math.max(0, watchEye - dt / 0.12);
				}
				nextPose = watchPose(yaw, pitch, watchEye, smoothstep(0.4, 1, alert), time);

				if (inside) {
					state = 'watch';
				} else if (watchEye <= 0) {
					rest();
					nextPose = null;
					keepGoing = false;
				}
			} else if (state === 'bolt') {
				const result = leap(time - boltStart, -1, boltFrom, boltX, offscreen(-1) - 9);
				nextPose = result.pose;
				if (result.done) {
					state = 'gone';
					boltStart = time;
					nextPose = null;
				}
			} else if (state === 'gone') {
				if (inside) {
					keepGoing = false;
				} else if (time - Math.max(boltStart, leftAt) > 0.55) {
					state = 'back';
					jumpStart = time;
				}
			} else if (state === 'back') {
				const result = returnHome(time - jumpStart, -1, offscreen(-1));
				nextPose = result.pose;

				if (inside && !result.busy) {
					state = 'bolt';
					boltStart = time;
					boltFrom = result.pose;
					boltX = result.x;
				} else if (result.done) {
					if (inside) {
						state = 'watch';
						watchEye = 0;
						alert = 0.3;
					} else {
						rest();
						nextPose = null;
						keepGoing = false;
					}
				}
			}

			if (state !== 'rest') draw(nextPose);
			frameId = keepGoing ? requestAnimationFrame(frame) : 0;
		}

		function ensureFrame(): void {
			if (frameId) return;
			lastTime = 0;
			frameId = requestAnimationFrame(frame);
		}

		function track(event: PointerEvent): void {
			const rect = button.getBoundingClientRect();
			const cssScale = button.offsetWidth / rect.width;
			pointerX = ((event.clientX - rect.left) * cssScale - anchorX) / scale;
			pointerY = ((event.clientY - rect.top) * cssScale - anchorY) / scale;
		}

		function leave(): void {
			if (!inside) return;
			inside = false;
			leftAt = performance.now() / 1000;
			ensureFrame();
		}

		function enter(event: PointerEvent): void {
			if (button.disabled) return;
			if (tapTimer !== undefined) {
				clearTimeout(tapTimer);
				tapTimer = undefined;
			}
			if (event.pointerType !== 'mouse') {
				tapTimer = setTimeout(() => {
					tapTimer = undefined;
					leave();
				}, 900);
			}
			if (state === 'rest') {
				measure();
				draw(REST_POSE);
				button.dataset.alive = '';
				state = 'watch';
			}
			track(event);
			inside = true;
			ensureFrame();
		}

		function move(event: PointerEvent): void {
			if (inside) track(event);
		}

		function pointerleave(event: PointerEvent): void {
			if (event.pointerType === 'mouse') leave();
		}

		const resizeObserver = new ResizeObserver(measure);
		resizeObserver.observe(button);
		button.addEventListener('pointerenter', enter);
		button.addEventListener('pointermove', move);
		button.addEventListener('pointerleave', pointerleave);
		measure();

		return () => {
			cancelAnimationFrame(frameId);
			if (tapTimer !== undefined) clearTimeout(tapTimer);
			resizeObserver.disconnect();
			button.removeEventListener('pointerenter', enter);
			button.removeEventListener('pointermove', move);
			button.removeEventListener('pointerleave', pointerleave);
			delete button.dataset.alive;
		};
	});
</script>

{#snippet catParts(stroke: number)}
	<path data-part="body" />
	<path
		data-part="legs"
		fill="none"
		stroke="currentColor"
		stroke-width={LEG_WIDTH + 0.1 + stroke}
		stroke-linecap="round"
		stroke-linejoin="round"
	/>
	<path data-part="tail" stroke-width={stroke} />
	<path data-part="head" />
{/snippet}

<button
	bind:this={buttonEl}
	{...rest}
	{type}
	class={['cat-button', `variant-${variant}`, className]}
>
	<span
		bind:this={markEl}
		class="mark"
		style:width={`${size}px`}
		style:height={`${size}px`}
		aria-hidden="true"
	>
		<svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
			<path class="whole" d={GITHUB_MARK} />
			<g class="disc">
				<mask id={`${uid}-hole`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
					<rect width="24" height="24" fill="#fff" />
					<g bind:this={holeRoot} fill="#000" color="#000" stroke="none" style="display: none">
						{@render catParts(0)}
						<ellipse bind:this={holeEyeLeft} fill="#fff" />
						<ellipse bind:this={holeEyeRight} fill="#fff" />
					</g>
				</mask>
				<circle cx="12" cy="12" r="10" mask={`url(#${uid}-hole)`} />
			</g>
		</svg>
	</span>

	<span class="label">{label}</span>

	<svg class="cat" aria-hidden="true">
		<g bind:this={catAnchor}>
			<g bind:this={inkRoot} clip-path={`url(#${uid}-outside)`} style="display: none">
				<defs>
					<clipPath id={`${uid}-outside`}>
						<path d={clipPath} clip-rule="evenodd" />
					</clipPath>
				</defs>
				<g class="ground" stroke-width="2" stroke-linejoin="round">
					{@render catParts(2)}
				</g>
				<g class="ink" stroke-width="0">
					{@render catParts(0)}
				</g>
				<ellipse bind:this={inkEyeLeft} class="ground" stroke-width="0" />
				<ellipse bind:this={inkEyeRight} class="ground" stroke-width="0" />
			</g>
		</g>
	</svg>
</button>

<style>
	.cat-button {
		--cat-bg: #0b0b0b;
		--cat-bg-hover: #242424;
		--cat: var(--cat-bg);
		position: relative;
		isolation: isolate;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		border: 0;
		background-color: var(--cat);
		color: var(--color-paper);
		font-family: inherit;
		font-weight: 500;
		white-space: nowrap;
		cursor: pointer;
		transition:
			background-color 140ms ease,
			transform 100ms ease;
	}

	.cat-button:active:not(:disabled) {
		transform: scale(0.985);
	}

	.cat-button:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.cat-button:disabled {
		cursor: default;
	}

	.variant-primary {
		width: 100%;
		height: 44px;
		gap: 8px;
		padding: 0 16px;
		border-radius: 8px;
		font-size: 13px;
	}

	.variant-compact {
		height: 36px;
		gap: 7px;
		padding: 0 12px;
		border-radius: 7px;
		font-size: 12.5px;
	}

	.variant-compact:focus-visible {
		outline-offset: 3px;
	}

	.mark {
		display: block;
		flex: none;
	}

	.mark svg {
		display: block;
	}

	.disc {
		display: none;
	}

	.cat-button[data-alive] .whole {
		display: none;
	}

	.cat-button[data-alive] .disc {
		display: block;
	}

	.cat {
		position: absolute;
		inset: 0;
		display: none;
		overflow: hidden;
		width: 100%;
		max-width: none;
		height: 100%;
		border-radius: inherit;
		pointer-events: none;
	}

	.cat-button[data-alive] .cat {
		display: block;
	}

	.ink {
		color: currentColor;
		fill: currentColor;
		stroke: currentColor;
	}

	.ground {
		color: var(--cat);
		fill: var(--cat);
		stroke: var(--cat);
		transition:
			color 150ms ease-out,
			fill 150ms ease-out,
			stroke 150ms ease-out;
	}

	@media (hover: hover) and (pointer: fine) {
		.cat-button:not(:disabled):hover {
			--cat: var(--cat-bg-hover);
		}
	}

	@media (pointer: coarse) {
		.variant-compact {
			height: 44px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.cat-button {
			transition: none;
		}

		.cat-button:active:not(:disabled) {
			transform: none;
		}

		.ground {
			transition: none;
		}
	}
</style>
