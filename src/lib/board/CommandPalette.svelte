<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import Icon from '#lib/ui/Icon.svelte';

	interface PaletteIssue {
		number: number;
		title: string;
		state: 'open' | 'closed';
	}

	interface PaletteOrigin {
		x: number;
		y: number;
		width: number;
		height: number;
	}

	interface Props {
		open: boolean;
		issues: PaletteIssue[];
		origin?: PaletteOrigin | null;
		onclose: () => void;
		onselect: (issueNumber: number) => void;
	}

	let { open, issues, origin = null, onclose, onselect }: Props = $props();

	const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
	const ENTER_MS = 260;
	const ENTER_QUICK_MS = 160;
	const EXIT_MS = 130;
	const EXIT_BACKDROP_MS = 110;
	const REDUCED_MS = 90;
	const MAX_RESULTS = 8;
	const SUGGESTION_COUNT = 7;
	const FOCUSABLE =
		'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

	const motion = new MediaQuery('(prefers-reduced-motion: reduce)', false);
	const uid = $props.id();
	const listId = `${uid}-list`;

	let mounted = $state(false);
	let query = $state('');
	let active = $state(0);
	let panelEl = $state<HTMLDivElement | null>(null);
	let backdropEl = $state<HTMLButtonElement | null>(null);
	let inputEl = $state<HTMLInputElement | null>(null);
	let headEl = $state<HTMLDivElement | null>(null);
	let listEl = $state<HTMLElement | null>(null);

	let wasOpen = false;
	let run = 0;
	let panelAnimation: Animation | null = null;
	let backdropAnimation: Animation | null = null;
	let restoreFocus: HTMLElement | null = null;
	let restoreOnClose = true;

	let trimmed = $derived(query.trim());
	let matches = $derived.by(() => {
		if (!trimmed) {
			return [...issues].sort((a, b) => b.number - a.number).slice(0, SUGGESTION_COUNT);
		}

		const numeric = /^#?\d+$/.test(trimmed) ? Number(trimmed.replace(/^#/, '')) : null;
		const needle = trimmed.toLowerCase();

		return issues
			.map((issue) => {
				const title = issue.title.toLowerCase();
				let score = 99;
				if (numeric !== null && issue.number === numeric) score = 0;
				else if (numeric !== null && String(issue.number).startsWith(String(numeric))) score = 1;
				else if (title.startsWith(needle)) score = 2;
				else if (title.includes(needle)) score = 3;
				else if (numeric !== null && String(issue.number).includes(String(numeric))) score = 4;
				return { issue, score };
			})
			.filter((entry) => entry.score < 99)
			.sort((a, b) => a.score - b.score || b.issue.number - a.issue.number)
			.slice(0, MAX_RESULTS)
			.map((entry) => entry.issue);
	});
	let activeIndex = $derived(matches.length === 0 ? 0 : Math.min(active, matches.length - 1));
	let activeIssue = $derived(matches[activeIndex] ?? null);
	let heading = $derived(trimmed ? 'Results' : 'Issues in this view');
	let countLabel = $derived.by(() => {
		if (trimmed) {
			if (matches.length === 0) return 'No results';
			return `${matches.length} ${matches.length === 1 ? 'result' : 'results'}`;
		}
		if (issues.length === 0) return 'No issues';
		return `${matches.length} of ${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}`;
	});

	$effect(() => {
		if (open) {
			if (wasOpen) return;
			wasOpen = true;
			const token = ++run;
			restoreOnClose = true;
			// Reopening mid-exit keeps the focus target captured by the first
			// open: the input still holds focus and is about to be replaced.
			if (!untrack(() => mounted)) {
				const focused = document.activeElement;
				restoreFocus = focused instanceof HTMLElement ? focused : null;
			}
			query = '';
			active = 0;
			mounted = true;
			void tick().then(() => {
				if (token !== run || !open) return;
				inputEl?.focus({ preventScroll: true });
				playEntry(token);
			});
			return;
		}

		if (!wasOpen) return;
		wasOpen = false;
		playExit(++run);
	});

	$effect(() => {
		const index = activeIndex;
		const results = matches;
		if (!mounted || results.length === 0) return;
		const option = listEl?.querySelector<HTMLElement>(`[data-index="${index}"]`);
		option?.scrollIntoView({ block: 'nearest' });
	});

	$effect(() => {
		return () => {
			// Invalidate any pending exit completion so it cannot touch focus
			// after the board has navigated away.
			run += 1;
			stopAnimations();
		};
	});

	function optionId(issue: PaletteIssue): string {
		return `${uid}-option-${issue.number}`;
	}

	function playEntry(token: number): void {
		if (token !== run) return;
		const panel = panelEl;
		const backdrop = backdropEl;
		if (!panel || !backdrop) return;

		stopAnimations();
		// Reopening during the exit reuses this DOM, so restore the surface.
		panel.style.pointerEvents = '';
		backdrop.style.pointerEvents = '';

		if (motion.current) {
			panelAnimation = panel.animate([{ opacity: 0 }, { opacity: 1 }], {
				duration: REDUCED_MS,
				easing: 'ease-out',
				fill: 'both'
			});
			backdropAnimation = backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
				duration: REDUCED_MS,
				easing: 'ease-out',
				fill: 'both'
			});
			return;
		}

		const rect = panel.getBoundingClientRect();
		const headRect = headEl?.getBoundingClientRect();
		const anchor = origin;

		if (anchor) {
			// Match the rail field with the palette's own input row, not the
			// panel's center: scale around the head, then shift the head onto
			// the field so the search bar is what travels into the viewport.
			const headX = headRect ? headRect.left + headRect.width / 2 : rect.left + rect.width / 2;
			const headY = headRect ? headRect.top + headRect.height / 2 : rect.top + 32;
			const scale = Math.min(0.9, Math.max(0.34, anchor.width / rect.width));
			const dx = anchor.x - headX;
			const dy = anchor.y - headY;
			panel.style.transformOrigin = `${headX - rect.left}px ${headY - rect.top}px`;
			panelAnimation = panel.animate(
				[
					{ opacity: 0, transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
					{ opacity: 1, offset: 0.25 },
					{ opacity: 1, transform: 'translate(0, 0) scale(1)' }
				],
				{ duration: ENTER_MS, easing: EASE_OUT, fill: 'both' }
			);
			backdropAnimation = backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
				duration: 200,
				easing: 'ease-out',
				fill: 'both'
			});
			return;
		}

		panel.style.transformOrigin = 'center';
		panelAnimation = panel.animate(
			[
				{ opacity: 0, transform: 'scale(0.96)' },
				{ opacity: 1, transform: 'scale(1)' }
			],
			{ duration: ENTER_QUICK_MS, easing: EASE_OUT, fill: 'both' }
		);
		backdropAnimation = backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
			duration: 140,
			easing: 'ease-out',
			fill: 'both'
		});
	}

	function playExit(token: number): void {
		const panel = panelEl;
		const backdrop = backdropEl;

		if (!panel || !backdrop) {
			stopAnimations();
			finishClose(token);
			return;
		}

		// Read the live values before cancelling a possibly in-flight entry so a
		// quick toggle fades from where the panel actually is instead of
		// snapping to full opacity first.
		const panelStyle = getComputedStyle(panel);
		const backdropStyle = getComputedStyle(backdrop);
		const panelOpacity = Number.parseFloat(panelStyle.opacity);
		const backdropOpacity = Number.parseFloat(backdropStyle.opacity);
		const panelTransform = panelStyle.transform;
		const startOpacity = Number.isFinite(panelOpacity) ? panelOpacity : 1;
		const startBackdropOpacity = Number.isFinite(backdropOpacity) ? backdropOpacity : 1;
		const startTransform =
			panelTransform && panelTransform !== 'none' ? panelTransform : 'scale(1)';

		stopAnimations();
		// Let the surface the palette revealed (the issue drawer, usually)
		// take input immediately instead of waiting for the fade to unmount.
		panel.style.pointerEvents = 'none';
		backdrop.style.pointerEvents = 'none';

		const reduced = motion.current;
		panelAnimation = panel.animate(
			reduced
				? [{ opacity: startOpacity }, { opacity: 0 }]
				: [
						{ opacity: startOpacity, transform: startTransform },
						{ opacity: 0, transform: 'scale(0.985)' }
					],
			{
				duration: reduced ? REDUCED_MS : EXIT_MS,
				easing: reduced ? 'ease-out' : EASE_OUT,
				fill: 'both'
			}
		);
		backdropAnimation = backdrop.animate([{ opacity: startBackdropOpacity }, { opacity: 0 }], {
			duration: reduced ? REDUCED_MS : EXIT_BACKDROP_MS,
			easing: 'ease-out',
			fill: 'both'
		});

		const currentPanel = panelAnimation;
		const currentBackdrop = backdropAnimation;
		void Promise.allSettled([currentPanel.finished, currentBackdrop.finished]).then(() => {
			finishClose(token);
		});
	}

	function finishClose(token: number): void {
		if (token !== run) return;
		panelAnimation = null;
		backdropAnimation = null;
		if (panelEl) panelEl.style.transformOrigin = '';
		mounted = false;

		const target = restoreFocus;
		restoreFocus = null;
		if (restoreOnClose && target?.isConnected) target.focus({ preventScroll: true });
		restoreOnClose = true;
	}

	function stopAnimations(): void {
		panelAnimation?.cancel();
		backdropAnimation?.cancel();
		panelAnimation = null;
		backdropAnimation = null;
	}

	function requestClose(): void {
		if (!open) return;
		onclose();
	}

	function choose(issue: PaletteIssue): void {
		if (!open) return;
		restoreOnClose = false;
		onselect(issue.number);
	}

	function handleInput(event: Event): void {
		const target = event.currentTarget as HTMLInputElement;
		query = target.value;
		active = 0;
	}

	function trapFocus(event: KeyboardEvent): void {
		if (!panelEl) return;

		const focusables = Array.from(panelEl.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
			(element) => element.tabIndex >= 0 && element.getClientRects().length > 0
		);

		if (focusables.length === 0) {
			event.preventDefault();
			inputEl?.focus({ preventScroll: true });
			return;
		}

		if (focusables.length === 1) {
			event.preventDefault();
			focusables[0].focus({ preventScroll: true });
			return;
		}

		const first = focusables[0];
		const last = focusables[focusables.length - 1];
		const current = document.activeElement;

		if (event.shiftKey) {
			if (current === first || current === panelEl || !panelEl.contains(current)) {
				event.preventDefault();
				last.focus({ preventScroll: true });
			}
			return;
		}

		if (current === last || current === panelEl || !panelEl.contains(current)) {
			event.preventDefault();
			first.focus({ preventScroll: true });
		}
	}

	function handleKeydown(event: KeyboardEvent): void {
		if (!open) return;

		switch (event.key) {
			case 'Escape':
				event.preventDefault();
				event.stopPropagation();
				requestClose();
				return;
			case 'ArrowDown':
				event.preventDefault();
				if (matches.length > 0) active = (activeIndex + 1) % matches.length;
				return;
			case 'ArrowUp':
				event.preventDefault();
				if (matches.length > 0) {
					active = (activeIndex - 1 + matches.length) % matches.length;
				}
				return;
			case 'Home':
				event.preventDefault();
				if (matches.length > 0) active = 0;
				return;
			case 'End':
				event.preventDefault();
				if (matches.length > 0) active = matches.length - 1;
				return;
			case 'Enter': {
				// The coarse-pointer close button keeps its native Enter behaviour.
				if (event.target instanceof HTMLElement && event.target.closest('[data-palette-close]'))
					return;
				const issue = matches[activeIndex];
				if (!issue) return;
				event.preventDefault();
				choose(issue);
				return;
			}
			case 'Tab':
				trapFocus(event);
				return;
		}
	}
</script>

{#if mounted}
	<button
		bind:this={backdropEl}
		type="button"
		class="palette-backdrop"
		tabindex="-1"
		aria-label="Close search"
		onclick={requestClose}
	></button>

	<div class="palette-layer">
		<div
			bind:this={panelEl}
			class="palette-panel"
			role="dialog"
			aria-modal="true"
			aria-label="Search issues"
			tabindex="-1"
			onkeydown={handleKeydown}
		>
			<div bind:this={headEl} class="palette-head">
				<span class="palette-search-icon" aria-hidden="true">
					<Icon name="search" size={16} />
				</span>
				<input
					bind:this={inputEl}
					type="search"
					class="palette-input"
					value={query}
					placeholder="Search issues by title or #number…"
					role="combobox"
					aria-autocomplete="list"
					aria-expanded={open}
					aria-controls={listId}
					aria-activedescendant={activeIssue ? optionId(activeIssue) : undefined}
					aria-label="Search issues"
					autocomplete="off"
					autocapitalize="none"
					autocorrect="off"
					spellcheck="false"
					oninput={handleInput}
				/>
				<kbd class="palette-esc" aria-hidden="true">esc</kbd>
				<button
					type="button"
					class="palette-close"
					data-palette-close
					aria-label="Close search"
					onclick={requestClose}
				>
					<Icon name="x" size={16} />
				</button>
			</div>

			<div class="palette-scroll">
				{#if matches.length > 0}
					<p class="palette-heading" aria-hidden="true">{heading}</p>
				{/if}

				<div bind:this={listEl} id={listId} class="palette-list" role="listbox" aria-label="Issues">
					{#each matches as issue, index (issue.number)}
						<button
							type="button"
							id={optionId(issue)}
							class="palette-option"
							class:is-active={index === activeIndex}
							role="option"
							aria-selected={index === activeIndex}
							tabindex="-1"
							data-index={index}
							onpointerenter={() => (active = index)}
							onpointerdown={(event) => event.preventDefault()}
							onclick={() => choose(issue)}
						>
							<span class="palette-number">#{issue.number}</span>
							<span class="palette-title">{issue.title}</span>
							{#if issue.state === 'closed'}
								<span class="palette-state">Closed</span>
							{/if}
						</button>
					{/each}
				</div>

				{#if matches.length === 0}
					<div class="palette-empty" role="status">
						{#if trimmed}
							<p class="palette-empty-title">No issues match “{trimmed}”.</p>
							<p class="palette-empty-hint">
								Only issues on the current board are searchable. Clear filters or switch the scope
								to all issues to widen the search.
							</p>
						{:else}
							<p class="palette-empty-title">No issues in this view.</p>
							<p class="palette-empty-hint">
								Only issues on the current board are searchable. Clear filters or switch the scope
								to all issues to widen the search.
							</p>
						{/if}
					</div>
				{/if}
			</div>

			<div class="palette-foot">
				<span class="palette-count" aria-live="polite">{countLabel}</span>
				<span class="palette-hints">
					<span class="palette-hint">
						<kbd aria-hidden="true">↑</kbd><kbd aria-hidden="true">↓</kbd>Navigate
					</span>
					<span class="palette-hint"><kbd aria-hidden="true">↵</kbd>Open</span>
					<span class="palette-hint"><kbd aria-hidden="true">esc</kbd>Close</span>
				</span>
			</div>
		</div>
	</div>
{/if}

<style>
	.palette-backdrop {
		box-sizing: border-box;
		position: fixed;
		inset: 0;
		z-index: 70;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 0;
		background: rgb(16 16 16 / 0.32);
		-webkit-backdrop-filter: blur(3px);
		backdrop-filter: blur(3px);
		cursor: default;
		opacity: 0;
		touch-action: none;
	}

	.palette-layer {
		position: fixed;
		inset: 0;
		z-index: 70;
		display: flex;
		align-items: flex-start;
		justify-content: center;
		box-sizing: border-box;
		padding-top: clamp(72px, 17vh, 180px);
		pointer-events: none;
	}

	.palette-panel {
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		width: min(620px, calc(100vw - 24px));
		max-height: min(64dvh, 520px);
		overflow: hidden;
		border: 1px solid var(--color-warm);
		border-radius: 16px;
		background: var(--color-paper);
		box-shadow:
			0 32px 72px -32px rgb(16 16 16 / 0.45),
			0 16px 32px -20px rgb(16 16 16 / 0.2),
			0 2px 6px -2px rgb(16 16 16 / 0.08),
			inset 0 1px 0 rgb(255 255 255 / 0.75);
		color: var(--color-ink);
		opacity: 0;
		pointer-events: auto;
		outline: none;
	}

	.palette-head {
		display: flex;
		flex: none;
		align-items: center;
		gap: 10px;
		min-height: 64px;
		padding: 0 14px 0 18px;
	}

	.palette-search-icon {
		display: grid;
		flex: none;
		place-items: center;
		color: var(--color-quiet);
	}

	.palette-input {
		flex: 1;
		min-width: 0;
		height: 62px;
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-ink);
		caret-color: var(--color-brand-strong);
		font-family: var(--font-sans);
		font-size: 16px;
		line-height: 1.4;
		outline: none;
	}

	.palette-input::placeholder {
		color: var(--color-quiet);
	}

	.palette-input::-webkit-search-cancel-button,
	.palette-input::-webkit-search-decoration {
		display: none;
		-webkit-appearance: none;
		appearance: none;
	}

	.palette-esc {
		flex: none;
		padding: 3px 6px;
		border: 1px solid var(--color-chip-line);
		border-radius: 5px;
		background: var(--color-chip);
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		line-height: 1;
		letter-spacing: 0.02em;
	}

	.palette-close {
		display: none;
		flex: none;
		place-items: center;
		width: 32px;
		height: 32px;
		margin: 0;
		padding: 0;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--color-quiet);
		cursor: pointer;
		touch-action: manipulation;
	}

	.palette-close:active {
		transform: scale(0.96);
	}

	.palette-close:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.palette-scroll {
		flex: 1 1 auto;
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 0 8px 8px;
		scrollbar-width: thin;
		scrollbar-color: var(--color-warm) transparent;
	}

	.palette-heading {
		margin: 0;
		padding: 12px 10px 6px;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 500;
		line-height: 1.2;
		letter-spacing: 0.12em;
		text-transform: uppercase;
	}

	.palette-list {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.palette-option {
		display: flex;
		align-items: center;
		gap: 10px;
		box-sizing: border-box;
		width: 100%;
		min-height: 44px;
		margin: 0;
		padding: 0 10px;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--color-ink);
		font-family: inherit;
		font-size: 13.5px;
		text-align: left;
		cursor: pointer;
		touch-action: manipulation;
	}

	.palette-option.is-active {
		background: color-mix(in oklab, var(--color-brand) 8%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-brand) 32%, transparent);
	}

	.palette-number {
		flex: none;
		width: 48px;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 10px;
		font-variant-numeric: tabular-nums;
		line-height: 1.3;
		text-align: right;
	}

	.palette-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		line-height: 1.35;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.palette-state {
		flex: none;
		padding: 2px 5px;
		border: 1px solid var(--color-chip-line);
		border-radius: 4px;
		background: var(--color-chip);
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 8.5px;
		line-height: 1.2;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.palette-empty {
		padding: 22px 12px 26px;
	}

	.palette-empty-title {
		margin: 0;
		color: var(--color-ink);
		font-size: 13px;
		font-weight: 500;
		line-height: 1.4;
	}

	.palette-empty-hint {
		max-width: 42ch;
		margin: 5px 0 0;
		color: var(--color-quiet);
		font-size: 11.5px;
		line-height: 1.5;
	}

	.palette-foot {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		height: 40px;
		padding: 0 16px;
		border-top: 1px solid color-mix(in oklab, var(--color-line) 80%, transparent);
		background: color-mix(in oklab, var(--color-canvas) 55%, var(--color-paper));
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		letter-spacing: 0.01em;
	}

	.palette-count {
		overflow: hidden;
		font-variant-numeric: tabular-nums;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.palette-hints {
		display: flex;
		flex: none;
		align-items: center;
		gap: 12px;
	}

	.palette-hint {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		white-space: nowrap;
	}

	.palette-hint kbd {
		padding: 2px 4px;
		border: 1px solid var(--color-chip-line);
		border-radius: 3px;
		background: var(--color-paper);
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 8.5px;
		line-height: 1;
	}

	@media (pointer: coarse) {
		.palette-esc {
			display: none;
		}

		.palette-close {
			display: grid;
			width: 44px;
			height: 44px;
			margin-right: -8px;
		}

		.palette-hints {
			display: none;
		}
	}

	@media (max-width: 767px), (max-height: 540px) {
		.palette-layer {
			padding-top: max(10px, env(safe-area-inset-top, 0px));
		}

		.palette-panel {
			max-height: min(68dvh, 480px);
		}
	}

	@media (prefers-reduced-transparency: reduce) {
		.palette-backdrop {
			-webkit-backdrop-filter: none;
			backdrop-filter: none;
		}
	}

	@media (prefers-contrast: more) {
		.palette-panel {
			border-color: var(--color-muted);
		}

		.palette-option.is-active {
			background: color-mix(in oklab, var(--color-brand) 14%, transparent);
			box-shadow: inset 0 0 0 1.5px var(--color-brand-strong);
		}
	}
</style>
