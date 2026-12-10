<script lang="ts">
	import type { IssueRecord, IterationInfo, LinkedPR } from '#lib/github';
	import {
		assignmentAgeLabel,
		assignmentAgeTitle,
		iterationRangeLabel,
		iterationStatus,
		iterationStatusLabel
	} from '#lib/github';
	import {
		CARD_BORDER,
		CARD_GAP,
		CARD_HEIGHT,
		CARD_PAD,
		FOOTER_HEIGHT,
		HEADER_HEIGHT,
		LABELS_HEIGHT,
		MILESTONE_HEIGHT,
		TITLE_LINE_HEIGHT
	} from './card-metrics';

	interface Props {
		issue: IssueRecord;
		/** Open blockers, regardless of the current view filters. */
		openBlockers?: number;
		/** Closed blockers that are not visible on the canvas (open-only mode). */
		resolvedBlockers?: number;
		/** Primary project iteration shown when the board is not filtered by one. */
		iteration?: IterationInfo | null;
		iterationCount?: number;
		showIteration?: boolean;
		selected?: boolean;
	}

	let {
		issue,
		openBlockers = 0,
		resolvedBlockers = 0,
		iteration = null,
		iterationCount = 0,
		showIteration = true,
		selected = false
	}: Props = $props();

	let labels = $derived(issue.labels.slice(0, 2));
	let extraLabels = $derived(issue.labels.length - labels.length);
	let linkedPRs = $derived(issue.linkedPRs.slice(0, 2));
	let extraPRs = $derived(issue.linkedPRs.length - linkedPRs.length);
	let visibleAssignees = $derived(issue.assignees.slice(0, 2));
	let extraAssignees = $derived(issue.assignees.length - visibleAssignees.length);
	let assigneeNames = $derived(issue.assignees.map((assignee) => '@' + assignee.login).join(', '));
	let assignmentLabel = $derived(issue.assignedAt ? assignmentAgeLabel(issue.assignedAt) : '');
	let assignmentTitle = $derived(issue.assignedAt ? assignmentAgeTitle(issue.assignedAt) : '');

	let iterationRange = $derived(iteration ? iterationRangeLabel(iteration) : '');
	let iterationTooltip = $derived(
		iteration
			? `Iteration: ${iteration.title}${iterationRange ? ` · ${iterationRange}` : ''} · ${iterationStatusLabel(iteration)}` +
					`${iteration.projectTitle ? ` · ${iteration.projectTitle}` : ''}` +
					`${iterationCount > 1 ? ` · ${iterationCount} iterations` : ''}`
			: ''
	);
	let iterationState = $derived(iteration ? iterationStatus(iteration) : 'past');
	let iterationIconClass = $derived(
		iterationState === 'active'
			? 'text-positive'
			: iterationState === 'upcoming'
				? 'text-brand'
				: 'text-quiet'
	);
	let daysAgo = $derived(
		Math.max(0, Math.floor((Date.now() - new Date(issue.updatedAt).getTime()) / 86400000))
	);
	let updatedLabel = $derived(daysAgo === 0 ? 'today' : `${daysAgo}d ago`);

	let mergedByPR = $derived(issue.linkedPRs.some((pr) => pr.state === 'merged'));
	let mergeUnknown = $derived(issue.linkedPRs.some((pr) => pr.mergeStateUnknown));
	// A full scan that found no merged PR means the issue was closed as not
	// planned; an incomplete (or ambiguous) scan cannot tell, so it keeps the
	// neutral gray.
	let closedTone = $derived(
		mergedByPR ? 'merged' : issue.prScan === 'full' && !mergeUnknown ? 'dropped' : 'closed'
	);
	let tone = $derived(
		openBlockers > 0
			? 'blocked'
			: issue.state === 'closed'
				? closedTone
				: issue.assignees.length > 0
					? 'assigned'
					: 'unassigned'
	);
	let blockerTotal = $derived(openBlockers + resolvedBlockers);
	let blockerCount = $derived(
		openBlockers === blockerTotal ? `${openBlockers}` : `${openBlockers}/${blockerTotal}`
	);

	function labelStyle(color: string): string {
		const safe = /^[0-9a-f]{6}$/i.test(color) ? color : 'd4d4d4';
		return `--label-color: #${safe}`;
	}

	function prStatus(pr: LinkedPR): string {
		if (pr.draft === true) return 'draft';
		if (pr.state === 'open') return 'open';
		if (pr.state === 'merged') return 'merged';
		return 'closed';
	}

	function prDotClass(pr: LinkedPR): string {
		if (pr.draft === true) return 'bg-launch';
		if (pr.state === 'open') return 'bg-positive';
		if (pr.state === 'merged') return 'bg-brand-strong';
		return 'bg-quiet';
	}

	function reviewCue(pr: LinkedPR): string | null {
		if (pr.state !== 'open') return null;
		if (pr.changesRequested === true) return 'changes requested';
		if (pr.reviewRequested === true) return 'review requested';
		return null;
	}

	function prTitle(pr: LinkedPR): string {
		const cue = reviewCue(pr);
		return `${prStatus(pr).toUpperCase()} PR #${pr.number}${pr.author ? ` by @${pr.author}` : ''} — ${pr.title}${cue ? ` — ${cue}` : ''}`;
	}

	function hideBrokenAvatar(event: Event): void {
		const image = event.currentTarget as HTMLImageElement | null;
		if (image) image.hidden = true;
	}
</script>

<div
	class={[
		'issue-card relative flex w-full flex-col rounded-2xl border bg-paper text-ink',
		{ 'issue-card-selected': selected }
	]}
	data-tone={tone}
	style={`height: ${CARD_HEIGHT}px; gap: ${CARD_GAP}px; padding: ${CARD_PAD}px; border-width: ${CARD_BORDER}px; --card-border-width: ${CARD_BORDER}px;`}
>
	<header class="flex shrink-0 items-center gap-2" style={`height: ${HEADER_HEIGHT}px`}>
		<span class="font-mono text-[11px] leading-none text-quiet tabular-nums">
			#{issue.number}
		</span>
		{#if issue.state === 'closed'}
			<span
				class="font-mono text-[10px] leading-none font-medium tracking-[0.08em] text-muted uppercase"
			>
				closed
			</span>
		{/if}

		<div class="ml-auto flex min-w-0 items-center gap-2">
			{#if issue.assignees.length === 0}
				<span class="shrink-0 text-[10.5px] leading-none font-medium text-quiet"> Unassigned </span>
			{:else}
				<span class="flex min-w-0 items-center gap-1.5" title={assigneeNames}>
					<span class="flex shrink-0 -space-x-1">
						{#each visibleAssignees as assignee (assignee.login)}
							<span
								class="relative h-[18px] w-[18px] shrink-0 overflow-hidden rounded-full bg-warm ring-2 ring-paper"
							>
								<span
									class="absolute inset-0 flex items-center justify-center font-mono text-[8px] font-medium text-muted"
									aria-hidden="true"
								>
									{assignee.login.slice(0, 1).toUpperCase()}
								</span>
								<img
									src={assignee.avatarUrl}
									alt=""
									loading="lazy"
									class="relative h-full w-full object-cover"
									onerror={hideBrokenAvatar}
								/>
							</span>
						{/each}
					</span>
					{#if issue.assignees.length === 1}
						<span class="truncate text-[10.5px] leading-none font-medium text-muted">
							@{issue.assignees[0].login}
						</span>
					{:else if extraAssignees > 0}
						<span class="shrink-0 font-mono text-[9px] leading-none text-quiet">
							+{extraAssignees}
						</span>
					{/if}
					{#if assignmentLabel}
						<span class="assignment-age shrink-0" title={assignmentTitle}>
							<svg
								width="10"
								height="10"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<circle cx="9" cy="8" r="3.2" />
								<path d="M3.5 20a5.5 5.5 0 0 1 9.2-4.1" />
								<circle cx="17.5" cy="17.5" r="4.5" />
								<path d="M17.5 15v2.5l1.7 1" />
							</svg>
							<span aria-hidden="true">{assignmentLabel}</span>
							<span class="sr-only">{assignmentTitle}</span>
						</span>
					{/if}
				</span>
			{/if}

			{#if openBlockers > 0}
				<span
					class="blocked-badge shrink-0"
					title={`${openBlockers} of ${blockerTotal} blockers open`}
				>
					<span class="sr-only">
						{openBlockers} of {blockerTotal}
						{blockerTotal === 1 ? 'blocker' : 'blockers'} open
					</span>
					<svg class="blocked-icon" width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">
						<circle cx="12" cy="12" r="9" fill="currentColor" />
						<line
							x1="6.2"
							y1="17.8"
							x2="17.8"
							y2="6.2"
							stroke="#fffdfa"
							stroke-width="2.2"
							stroke-linecap="round"
						/>
					</svg>
					<span class="blocked-label" aria-hidden="true">blocked</span>
					<span class="blocked-count" aria-hidden="true">{blockerCount}</span>
				</span>
			{/if}
		</div>
	</header>

	<p
		class="card-title line-clamp-3 overflow-hidden text-[15px] font-semibold tracking-[-0.014em] text-ink"
		style={`line-height: ${TITLE_LINE_HEIGHT}px`}
		title={issue.title}
	>
		{issue.title}
	</p>

	{#if labels.length > 0 || issue.milestone || (showIteration && iteration)}
		<div class="flex shrink-0 flex-col" style="gap: 6px">
			{#if labels.length > 0}
				<div
					class="flex shrink-0 items-center gap-1.5 overflow-hidden"
					style={`height: ${LABELS_HEIGHT}px`}
				>
					{#each labels as label (label.name)}
						<span
							class="inline-flex h-5 max-w-[112px] shrink-0 items-center gap-1 rounded-[5px] border border-chip-line bg-chip px-1.5 text-[10.5px] leading-none font-medium text-muted"
							style={labelStyle(label.color)}
							title={label.name}
						>
							<span class="label-dot h-[5px] w-[5px] shrink-0 rounded-full" aria-hidden="true"
							></span>
							<span class="min-w-0 truncate">{label.name}</span>
						</span>
					{/each}
					{#if extraLabels > 0}
						<span class="shrink-0 font-mono text-[9px] leading-none text-quiet">
							+{extraLabels}
						</span>
					{/if}
				</div>
			{/if}

			{#if issue.milestone || (showIteration && iteration)}
				<div
					class="flex shrink-0 items-center justify-between gap-2 overflow-hidden"
					style={`height: ${MILESTONE_HEIGHT}px`}
				>
					{#if issue.milestone}
						<div
							class="flex min-w-0 flex-1 items-center gap-1.5"
							title={`Milestone: ${issue.milestone.title}`}
						>
							<svg
								class="shrink-0 text-brand"
								width="11"
								height="11"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
								<line x1="4" x2="4" y1="22" y2="15" />
							</svg>
							<span class="truncate text-[10.5px] leading-none font-medium text-muted">
								{issue.milestone.title}
							</span>
						</div>
					{/if}

					{#if showIteration && iteration}
						<div
							class="flex min-w-0 shrink-0 items-center gap-1.5"
							style={issue.milestone ? 'max-width: 52%' : ''}
							title={iterationTooltip}
						>
							{#if issue.milestone}
								<span class="h-2.5 w-px shrink-0 bg-line" aria-hidden="true"></span>
							{/if}
							<svg
								class="shrink-0 {iterationIconClass}"
								width="11"
								height="11"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2.2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<path d="m17 2 4 4-4 4" />
								<path d="M3 11v-1a4 4 0 0 1 4-4h14" />
								<path d="m7 22-4-4 4-4" />
								<path d="M21 13v1a4 4 0 0 1-4 4H3" />
							</svg>
							<span class="truncate text-[10.5px] leading-none font-medium text-muted">
								<span class="sr-only">Iteration: </span>
								{iteration.title}
							</span>
							<span class="sr-only">{iterationStatusLabel(iteration)}</span>
							{#if iterationCount > 1}
								<span class="shrink-0 font-mono text-[9px] leading-none text-quiet">
									+{iterationCount - 1}
								</span>
							{/if}
						</div>
					{/if}
				</div>
			{/if}
		</div>
	{/if}

	<footer
		class="mt-auto flex shrink-0 items-center justify-between gap-2"
		style={`height: ${FOOTER_HEIGHT}px`}
	>
		<div class="flex min-w-0 items-center gap-1.5 overflow-hidden">
			{#each linkedPRs as pr (pr.number)}
				{@const cue = reviewCue(pr)}
				<span class="pr-chip" class:pr-chip-review={cue !== null} title={prTitle(pr)}>
					<span class="h-1.5 w-1.5 shrink-0 rounded-full {prDotClass(pr)}" aria-hidden="true"
					></span>
					<span class="sr-only">{prStatus(pr)} PR</span>
					{#if cue}
						<span class="sr-only">{cue}</span>
					{/if}
					<span class="font-mono text-[9.5px] font-medium text-muted tabular-nums">
						#{pr.number}
					</span>
				</span>
			{/each}
			{#if extraPRs > 0}
				<span class="shrink-0 font-mono text-[9px] leading-none text-quiet">+{extraPRs}</span>
			{/if}
			{#if resolvedBlockers > 0}
				{#if linkedPRs.length > 0}
					<span class="mx-0.5 h-2.5 w-px shrink-0 bg-line" aria-hidden="true"></span>
				{/if}
				<span
					class="inline-flex shrink-0 items-center gap-1"
					title={`${resolvedBlockers} resolved ${resolvedBlockers === 1 ? 'blocker' : 'blockers'}`}
				>
					<svg
						class="shrink-0 text-quiet"
						width="10"
						height="10"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.4"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
						<polyline points="22 4 12 14.01 9 11.01" />
					</svg>
					<span class="font-mono text-[9.5px] font-medium text-muted tabular-nums">
						{resolvedBlockers}
					</span>
					<span class="sr-only">
						resolved {resolvedBlockers === 1 ? 'blocker' : 'blockers'}
					</span>
				</span>
			{/if}
		</div>

		<div class="flex shrink-0 items-center gap-2 text-[10.5px] leading-none text-quiet">
			<span
				class="inline-flex shrink-0 items-center gap-1"
				title={issue.reactions ? `${issue.reactions.total} reactions` : 'Reactions unknown'}
			>
				<svg
					width="11"
					height="11"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<path
						d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"
					/>
				</svg>
				<span class="sr-only">reactions</span>
				<span class="font-medium text-muted tabular-nums">
					{issue.reactions ? issue.reactions.total : '?'}
				</span>
			</span>

			<span class="h-2.5 w-px shrink-0 bg-line" aria-hidden="true"></span>

			<span
				class="inline-flex min-w-0 items-center gap-1"
				title={`Updated ${daysAgo === 0 ? 'today' : `${daysAgo} days ago`}`}
			>
				<svg
					class="shrink-0"
					width="11"
					height="11"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
					aria-hidden="true"
				>
					<circle cx="12" cy="12" r="10" />
					<polyline points="12 6 12 12 16 14" />
				</svg>
				<span class="sr-only">updated</span>
				<span class="truncate font-medium text-muted">{updatedLabel}</span>
			</span>
		</div>
	</footer>
</div>

<style>
	.issue-card {
		--card-border: var(--color-warm);
		--card-ease: cubic-bezier(0.23, 1, 0.32, 1);
		--hover-ring: color-mix(in srgb, var(--card-border) 36%, transparent);
		border-color: var(--card-border);
		box-shadow:
			0 1px 2px rgb(16 16 16 / 0.04),
			0 1px 0 rgb(255 255 255 / 0.65) inset;
		cursor: pointer;
		/* Press feedback only: hover is an opacity-only ring below. */
		transition: transform 160ms var(--card-ease);
	}

	/*
	 * Hover is a separate painted layer whose opacity animates. It keeps the
	 * state border colour stable and avoids repainting the card's shadow on
	 * every pointer move. Exits are faster than entries.
	 */
	.issue-card::before {
		content: '';
		position: absolute;
		inset: calc(-1 * var(--card-border-width));
		border-radius: 1rem;
		box-shadow: 0 0 0 5px var(--hover-ring);
		opacity: 0;
		pointer-events: none;
		transition: opacity 120ms var(--card-ease);
	}

	.issue-card[data-tone='assigned'] {
		--card-border: var(--color-brand);
	}

	.issue-card[data-tone='blocked'] {
		--card-border: #e5484d;
	}

	.issue-card[data-tone='closed'] {
		--card-border: var(--color-warm);
	}

	.issue-card[data-tone='merged'] {
		--card-border: var(--color-positive);
	}

	/* Closed without a merged PR: a muted red that stays quieter than blocked. */
	.issue-card[data-tone='dropped'] {
		--card-border: color-mix(in oklab, var(--color-alert-strong) 42%, var(--color-warm));
	}

	.issue-card[data-tone='closed'] .card-title,
	.issue-card[data-tone='dropped'] .card-title,
	.issue-card[data-tone='merged'] .card-title {
		color: var(--color-muted);
	}

	@media (prefers-contrast: more) {
		.issue-card[data-tone='unassigned'],
		.issue-card[data-tone='closed'] {
			--card-border: var(--color-muted);
		}

		.issue-card[data-tone='merged'] {
			--card-border: color-mix(in oklab, var(--color-positive) 80%, var(--color-ink));
		}

		.issue-card[data-tone='dropped'] {
			--card-border: color-mix(in oklab, var(--color-alert-strong) 68%, var(--color-warm));
		}

		.issue-card[data-tone='assigned'] {
			--card-border: var(--color-brand-deep);
		}

		.issue-card[data-tone='blocked'] {
			--card-border: var(--color-alert-strong);
		}

		.issue-card {
			--hover-ring: color-mix(in srgb, var(--card-border) 50%, transparent);
		}

		.issue-card footer::before {
			background: var(--color-muted);
		}
	}

	/* A hairline anchors the pinned footer without adding a layout row. */
	.issue-card footer {
		position: relative;
	}

	.issue-card footer::before {
		content: '';
		position: absolute;
		top: -8px;
		right: 0;
		left: 0;
		height: 1px;
		background: var(--color-line);
	}

	/*
	 * Chromium can square off the corners of an outline on a card inside the
	 * flow's transformed viewport. A border on a pseudo-element is painted as
	 * part of the card's own rounded box, so the ring always follows the radius.
	 */
	.issue-card-selected {
		outline: none;
	}

	.issue-card-selected::after {
		content: '';
		position: absolute;
		/* Ring stroke sits 2px outside the border box, offset from the padding box. */
		inset: calc(-1 * (var(--card-border-width) + 3.5px));
		border: 2px solid color-mix(in srgb, var(--card-border) 80%, var(--color-ink));
		border-radius: calc(1rem + 3.5px);
		pointer-events: none;
	}

	@media (hover: hover) and (pointer: fine) {
		.issue-card:hover::before {
			opacity: 1;
			transition-duration: 160ms;
		}

		/* Selection already has the strongest outline; don't stack a second ring. */
		.issue-card.issue-card-selected:hover::before {
			opacity: 0;
		}
	}

	.issue-card:active {
		transform: translateY(0) scale(0.98);
		transition-duration: 100ms;
	}

	.label-dot {
		background: color-mix(in srgb, var(--label-color) 72%, var(--color-ink));
		box-shadow: 0 0 0 1px rgb(16 16 16 / 0.06);
	}

	.assignment-age {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		line-height: 1;
		white-space: nowrap;
	}

	.pr-chip {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 4px;
		height: 18px;
		padding: 0 5px;
		border: 1px solid var(--color-chip-line);
		border-radius: 5px;
		background: var(--color-chip);
		white-space: nowrap;
	}

	/* Review attention (pending request or changes requested): a warm ring
	   inside the chip's own box. The tooltip and screen-reader text repeat
	   the cue, so colour is not the only signal. An inset ring is used
	   because the footer row clips anything painted outside the chip. */
	.pr-chip-review {
		border-color: color-mix(in oklab, var(--color-industrial) 50%, var(--color-chip-line));
		background: color-mix(in oklab, var(--color-industrial) 7%, var(--color-chip));
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-industrial) 55%, transparent);
	}

	@media (prefers-contrast: more) {
		.pr-chip-review {
			border-color: var(--color-launch);
			box-shadow: inset 0 0 0 1px var(--color-launch);
		}
	}

	.blocked-badge {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		height: 20px;
		padding: 0 3px 0 5px;
		border: 1px solid #f5c7c5;
		border-radius: 6px;
		background: #fff2f1;
		white-space: nowrap;
	}

	.blocked-icon {
		flex: none;
		color: var(--color-alert-strong);
	}

	.blocked-label {
		color: #aa292c;
		font-family: var(--font-mono);
		font-size: 9.5px;
		font-weight: 500;
		letter-spacing: 0.07em;
		line-height: 1;
		text-transform: uppercase;
	}

	.blocked-count {
		display: inline-flex;
		align-items: center;
		height: 12px;
		padding: 0 4px;
		border-radius: 4px;
		background: var(--color-alert-strong);
		color: #fffdfa;
		font-family: var(--font-mono);
		font-size: 9px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		letter-spacing: 0;
		line-height: 1;
	}

	@media (prefers-reduced-motion: reduce) {
		.issue-card,
		.issue-card::before {
			transition: none;
		}

		.issue-card:hover,
		.issue-card:active {
			transform: none;
		}
	}
</style>
