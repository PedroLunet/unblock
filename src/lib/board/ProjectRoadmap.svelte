<script lang="ts">
	import type { ProjectBoard, ProjectFieldDefinition, ProjectItemRecord } from '#lib/github';
	import { groupFieldForView } from '#lib/github';
	import { SvelteDate } from 'svelte/reactivity';
	import Icon from '#lib/ui/Icon.svelte';

	interface Props {
		board: ProjectBoard;
		items: ProjectItemRecord[];
		focusedIssueNumber?: number | null;
		onissueselect: (issueNumber: number) => void;
	}

	let { board, items, focusedIssueNumber = null, onissueselect }: Props = $props();

	const monthFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' });
	const dayFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

	let visibleFields = $derived(
		board.activeView.visibleFieldIds
			.map((id) => board.fieldDefinitions.find((field) => field.id === id))
			.filter((field): field is ProjectFieldDefinition => field !== undefined)
	);
	let dateField = $derived(
		visibleFields.find((field) => field.dataType === 'DATE') ??
			board.fieldDefinitions.find((field) => field.dataType === 'DATE') ??
			null
	);
	let iterationField = $derived(
		visibleFields.find((field) => field.dataType === 'ITERATION') ??
			board.fieldDefinitions.find((field) => field.dataType === 'ITERATION') ??
			null
	);
	let dateLabel = $derived(dateField?.name ?? iterationField?.name ?? 'issue creation date');
	let groupField = $derived(groupFieldForView(board.fields, board.activeView));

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

	function barColor(item: ProjectItemRecord): string {
		if (!groupField) return 'var(--color-brand)';
		const value = item.fields[groupField.id];
		return OPTION_COLOR[value?.optionColor ?? 'GRAY'] ?? OPTION_COLOR.GRAY;
	}

	function parse(iso: string | null | undefined): Date | null {
		if (!iso) return null;
		const date = new Date(iso);
		return Number.isNaN(date.getTime()) ? null : date;
	}

	function addDays(date: Date, days: number): Date {
		return new Date(date.getTime() + days * 86400000);
	}

	function rangeFor(item: ProjectItemRecord): { start: Date; end: Date } {
		const dateValue = dateField ? item.displayValues[dateField.id] : undefined;
		const date = dateValue?.kind === 'date' ? parse(dateValue.date) : null;
		const iterationValue = iterationField ? item.displayValues[iterationField.id] : undefined;
		const iteration = iterationValue?.kind === 'iteration' ? iterationValue.iteration : undefined;
		const fallback = parse(item.issue?.createdAt) ?? new Date();
		let start = iteration ? (parse(iteration.startDate) ?? fallback) : (date ?? fallback);
		let end = date ?? (iteration ? addDays(start, iteration.duration) : start);
		if (end.getTime() < start.getTime()) {
			const swapped = start;
			start = end;
			end = swapped;
		}
		return { start, end };
	}

	let ranges = $derived(items.map((item) => ({ item, ...rangeFor(item) })));

	let months = $derived.by(() => {
		if (ranges.length === 0) return [] as Date[];
		const start = Math.min(...ranges.map((entry) => entry.start.getTime()));
		const end = Math.max(...ranges.map((entry) => entry.end.getTime()));
		const first = new SvelteDate(start);
		const last = new SvelteDate(end);
		const cursor = new SvelteDate(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1));
		const finish = new SvelteDate(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), 1));
		const result: Date[] = [];
		while (cursor.getTime() <= finish.getTime() && result.length < 36) {
			result.push(new SvelteDate(cursor.getTime()));
			cursor.setUTCMonth(cursor.getUTCMonth() + 1);
		}
		return result;
	});

	function monthIndex(date: Date): number {
		const index = months.findIndex(
			(month) =>
				month.getUTCFullYear() === date.getUTCFullYear() &&
				month.getUTCMonth() === date.getUTCMonth()
		);
		return index === -1 ? 0 : index;
	}

	function barStyle(start: Date, end: Date): string {
		const startIndex = monthIndex(start);
		const endIndex = Math.max(startIndex, monthIndex(end));
		return `grid-column: ${startIndex + 1} / ${endIndex + 2};`;
	}

	function rangeLabel(start: Date, end: Date): string {
		const sameDay = start.toDateString() === end.toDateString();
		return sameDay
			? dayFormatter.format(start)
			: `${dayFormatter.format(start)} – ${dayFormatter.format(end)}`;
	}

	function openIssue(item: ProjectItemRecord): void {
		if (item.issue) onissueselect(item.issue.number);
	}

	function handleKeydown(event: KeyboardEvent, item: ProjectItemRecord): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		openIssue(item);
	}

	function hideBrokenAvatar(event: Event): void {
		const image = event.currentTarget as HTMLImageElement | null;
		if (image) image.hidden = true;
	}
</script>

{#if items.length === 0}
	<div class="roadmap-empty">
		<Icon name="roadmap" size={20} />
		<p>No items match this view.</p>
	</div>
{:else}
	<div class="roadmap-wrap">
		<div class="roadmap-caption">
			Timeline by <strong>{dateLabel}</strong>
		</div>
		<div class="roadmap-scroll">
			<div
				class="roadmap"
				style={`--months: ${months.length}; --roadmap-width: ${Math.max(months.length, 1) * 132}px;`}
			>
				<div class="roadmap-head">
					<div class="roadmap-label-head">Item</div>
					<div class="roadmap-months">
						{#each months as month (month.toISOString())}
							<span class="roadmap-month">{monthFormatter.format(month)}</span>
						{/each}
					</div>
				</div>

				{#each ranges as entry (entry.item.id)}
					{@const focused = entry.item.issue?.number === focusedIssueNumber}
					<div
						class="roadmap-row"
						class:is-focused={focused}
						role="button"
						tabindex="0"
						data-issue-number={entry.item.issue?.number}
						aria-pressed={focused}
						aria-label={entry.item.issue
							? `#${entry.item.issue.number} ${entry.item.issue.title}`
							: 'Project item'}
						onclick={() => openIssue(entry.item)}
						onkeydown={(event) => handleKeydown(event, entry.item)}
					>
						<span class="roadmap-item">
							<span
								class="state-dot"
								data-state={entry.item.issue?.state ?? 'open'}
								aria-hidden="true"
							></span>
							<span class="item-number">#{entry.item.issue?.number}</span>
							<span class="item-title">{entry.item.issue?.title}</span>
							<span class="item-range">{rangeLabel(entry.start, entry.end)}</span>
							{#if entry.item.issue?.assignees.length}
								<span class="mini-avatar" title={`@${entry.item.issue.assignees[0].login}`}>
									<span aria-hidden="true">
										{entry.item.issue.assignees[0].login.slice(0, 1).toUpperCase()}
									</span>
									{#if entry.item.issue.assignees[0].avatarUrl}
										<img
											src={entry.item.issue.assignees[0].avatarUrl}
											alt=""
											loading="lazy"
											referrerpolicy="no-referrer"
											onerror={hideBrokenAvatar}
										/>
									{/if}
								</span>
							{/if}
						</span>
						<span class="roadmap-track">
							{#each months as month (month.toISOString())}
								<span class="roadmap-cell" aria-hidden="true"></span>
							{/each}
							<span
								class="roadmap-bar"
								style={`${barStyle(entry.start, entry.end)} --bar-color: ${barColor(entry.item)}`}
							>
								<span class="roadmap-bar-fill"></span>
							</span>
						</span>
					</div>
				{/each}
			</div>
		</div>
	</div>
{/if}

<style>
	.roadmap-wrap {
		display: flex;
		min-height: 0;
		flex: 1;
		flex-direction: column;
		background: transparent;
	}

	.roadmap-caption {
		flex: none;
		padding: 8px 16px;
		border-bottom: 1px solid var(--color-line);
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		letter-spacing: 0.02em;
	}

	.roadmap-caption strong {
		color: var(--color-muted);
		font-weight: 500;
	}

	.roadmap-scroll {
		min-height: 0;
		flex: 1;
		overflow: auto;
	}

	.roadmap {
		min-width: calc(280px + var(--roadmap-width));
	}

	.roadmap-head,
	.roadmap-row {
		display: grid;
		grid-template-columns: 280px minmax(var(--roadmap-width), 1fr);
	}

	.roadmap-head {
		position: sticky;
		top: 0;
		z-index: 2;
		border-bottom: 1px solid var(--color-line);
		background: color-mix(in oklab, var(--color-paper) 92%, transparent);
		-webkit-backdrop-filter: blur(8px);
		backdrop-filter: blur(8px);
	}

	.roadmap-label-head {
		position: sticky;
		left: 0;
		z-index: 3;
		padding: 9px 16px;
		background: color-mix(in oklab, var(--color-paper) 96%, var(--color-canvas));
		color: var(--color-quiet);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}

	.roadmap-months {
		display: grid;
		grid-template-columns: repeat(var(--months), minmax(132px, 1fr));
	}

	.roadmap-month {
		padding: 9px 10px;
		border-left: 1px solid color-mix(in oklab, var(--color-line) 70%, transparent);
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		white-space: nowrap;
	}

	.roadmap-row {
		align-items: stretch;
		border-bottom: 1px solid color-mix(in oklab, var(--color-line) 65%, transparent);
		cursor: pointer;
		outline: none;
		transition: background-color 110ms ease;
	}

	.roadmap-row:last-child {
		border-bottom: 0;
	}

	.roadmap-row:focus-visible {
		background: color-mix(in oklab, var(--color-brand) 6%, transparent);
	}

	.roadmap-row:focus-visible .roadmap-item {
		background: color-mix(in oklab, var(--color-brand) 6%, var(--color-paper));
	}

	.roadmap-row:active {
		background: color-mix(in oklab, var(--color-chip) 82%, transparent);
	}

	.roadmap-row:active .roadmap-item {
		background: color-mix(in oklab, var(--color-chip) 82%, var(--color-paper));
	}

	@media (hover: hover) and (pointer: fine) {
		.roadmap-row:hover {
			background: color-mix(in oklab, var(--color-chip) 55%, transparent);
		}

		.roadmap-row:hover .roadmap-item {
			background: color-mix(in oklab, var(--color-chip) 55%, var(--color-paper));
		}

		.roadmap-row:hover .roadmap-bar-fill {
			background: color-mix(in oklab, var(--bar-color, var(--color-brand)) 70%, var(--color-paper));
			box-shadow: inset 0 0 0 1px
				color-mix(in oklab, var(--bar-color, var(--color-brand-deep)) 44%, transparent);
		}
	}

	.roadmap-row.is-focused {
		background: color-mix(in oklab, var(--color-brand) 7%, transparent);
	}

	.roadmap-row.is-focused .roadmap-item {
		background: color-mix(in oklab, var(--color-brand) 9%, var(--color-paper));
		box-shadow: inset 2px 0 0 var(--color-brand);
	}

	.roadmap-row.is-focused .item-title {
		font-weight: 600;
	}

	.roadmap-item {
		position: sticky;
		left: 0;
		z-index: 2;
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 6px;
		background: color-mix(in oklab, var(--color-paper) 64%, var(--color-canvas));
		padding: 10px 16px;
		overflow: hidden;
		transition: background-color 110ms ease;
	}

	.state-dot {
		width: 7px;
		height: 7px;
		flex: none;
		border-radius: 999px;
		background: var(--color-positive);
	}

	.state-dot[data-state='closed'] {
		background: var(--color-quiet);
	}

	.item-number {
		flex: none;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-variant-numeric: tabular-nums;
	}

	.item-title {
		min-width: 0;
		overflow: hidden;
		color: var(--color-ink);
		font-size: 12px;
		font-weight: 500;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.item-range {
		flex: none;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9px;
		white-space: nowrap;
	}

	.mini-avatar {
		position: relative;
		display: grid;
		width: 18px;
		height: 18px;
		flex: none;
		margin-left: auto;
		place-items: center;
		overflow: hidden;
		border-radius: 50%;
		background: var(--color-warm);
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 7px;
		font-weight: 500;
	}

	.mini-avatar img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.roadmap-track {
		position: relative;
		display: grid;
		grid-template-columns: repeat(var(--months), minmax(132px, 1fr));
		align-items: center;
	}

	.roadmap-cell {
		grid-row: 1;
		align-self: stretch;
		border-left: 1px solid color-mix(in oklab, var(--color-line) 55%, transparent);
	}

	.roadmap-bar {
		grid-row: 1;
		z-index: 1;
		height: 20px;
		align-self: center;
		padding: 2px;
	}

	.roadmap-bar-fill {
		display: block;
		width: 100%;
		height: 100%;
		border-radius: 5px;
		background: color-mix(in oklab, var(--bar-color, var(--color-brand)) 62%, var(--color-paper));
		box-shadow: inset 0 0 0 1px
			color-mix(in oklab, var(--bar-color, var(--color-brand-deep)) 32%, transparent);
		transition:
			background-color 140ms ease,
			box-shadow 140ms ease;
	}

	.roadmap-empty {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 8px;
		padding: 20px;
		color: var(--color-quiet);
		text-align: center;
	}

	.roadmap-empty p {
		margin: 0;
		font-size: 13px;
	}

	@media (max-width: 767px), (max-height: 540px) {
		.roadmap-caption {
			padding-inline: 12px;
		}

		.roadmap {
			min-width: calc(220px + var(--roadmap-width));
		}

		.roadmap-head,
		.roadmap-row {
			grid-template-columns: 220px minmax(var(--roadmap-width), 1fr);
		}

		.roadmap-item {
			padding-inline: 12px;
		}

		.item-range {
			display: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.roadmap-row,
		.roadmap-item,
		.roadmap-bar-fill {
			transition: none;
		}
	}
</style>
