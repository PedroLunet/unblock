<script lang="ts">
	import type {
		IssueRecord,
		ProjectBoard,
		ProjectFieldDefinition,
		ProjectItemRecord
	} from '#lib/github';
	import Icon from '#lib/ui/Icon.svelte';

	interface Props {
		board: ProjectBoard;
		items: ProjectItemRecord[];
		focusedIssueNumber?: number | null;
		onissueselect: (issueNumber: number) => void;
	}

	let { board, items, focusedIssueNumber = null, onissueselect }: Props = $props();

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

	const dateFormatter = new Intl.DateTimeFormat(undefined, {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	});

	const titleFallback: ProjectFieldDefinition = {
		id: '__title',
		name: 'Title',
		dataType: 'TITLE',
		options: [],
		iterations: []
	};

	let columns = $derived.by(() => {
		const definitions = board.fieldDefinitions;
		const visible = board.activeView.visibleFieldIds
			.map((id) => definitions.find((field) => field.id === id))
			.filter((field): field is ProjectFieldDefinition => field !== undefined);
		if (visible.length > 0) {
			const title =
				visible.find((field) => field.dataType === 'TITLE') ??
				definitions.find((field) => field.dataType === 'TITLE') ??
				titleFallback;
			return visible.includes(title) ? visible : [title, ...visible];
		}
		const fallback = [
			definitions.find((field) => field.dataType === 'TITLE') ?? titleFallback,
			definitions.find((field) => field.dataType === 'ASSIGNEES'),
			definitions.find((field) => field.dataType === 'LABELS'),
			definitions.find(
				(field) => field.dataType === 'SINGLE_SELECT' && field.name.toLowerCase() === 'status'
			)
		].filter((field): field is ProjectFieldDefinition => field !== undefined);
		return fallback.length > 0 ? fallback : [titleFallback];
	});

	function fieldWidth(field: ProjectFieldDefinition): number {
		if (field.dataType === 'TITLE') return 320;
		if (field.dataType === 'LABELS') return 170;
		if (field.dataType === 'TEXT') return 200;
		if (field.dataType === 'ASSIGNEES') return 140;
		if (field.dataType === 'DATE') return 130;
		return 140;
	}

	function issueFor(item: ProjectItemRecord): IssueRecord | null {
		return item.issue;
	}

	function openIssue(item: ProjectItemRecord): void {
		const issue = issueFor(item);
		if (issue) onissueselect(issue.number);
	}

	function handleKeydown(event: KeyboardEvent, item: ProjectItemRecord): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		openIssue(item);
	}

	function repoPath(issue: IssueRecord): string {
		const match = /github\.com\/([^/]+)\/([^/]+)\/issues\//.exec(issue.url);
		return match ? `${match[1]}/${match[2]}` : '—';
	}

	function formatDate(iso: string | null | undefined): string {
		if (!iso) return '—';
		const date = new Date(iso);
		return Number.isNaN(date.getTime()) ? iso : dateFormatter.format(date);
	}

	function displayDate(value: string | undefined): string {
		if (!value) return '—';
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? value : dateFormatter.format(date);
	}

	function hideBrokenAvatar(event: Event): void {
		const image = event.currentTarget as HTMLImageElement | null;
		if (image) image.hidden = true;
	}
</script>

{#if items.length === 0}
	<div class="table-empty">
		<Icon name="table" size={20} />
		<p>No items match this view.</p>
		<p class="table-empty-hint">This is exactly what GitHub’s filter returns for the view.</p>
	</div>
{:else}
	<div class="table-wrap">
		<table class="project-table">
			<colgroup>
				{#each columns as column (column.id)}
					<col style={`width: ${fieldWidth(column)}px`} />
				{/each}
			</colgroup>
			<thead>
				<tr>
					{#each columns as column (column.id)}
						<th scope="col">{column.name}</th>
					{/each}
				</tr>
			</thead>
			<tbody>
				{#each items as item (item.id)}
					{@const issue = issueFor(item)}
					{#if issue}
						<tr
							class="table-row"
							class:is-focused={focusedIssueNumber === issue.number}
							role="button"
							tabindex="0"
							data-issue-number={issue.number}
							aria-pressed={focusedIssueNumber === issue.number}
							aria-label={`#${issue.number} ${issue.title}`}
							onclick={() => openIssue(item)}
							onkeydown={(event) => handleKeydown(event, item)}
						>
							{#each columns as column (column.id)}
								<td>
									{#if column.dataType === 'TITLE'}
										<div class="title-cell">
											<span class="state-dot" data-state={issue.state} aria-hidden="true"></span>
											<span class="item-number">#{issue.number}</span>
											<span class="item-title">{issue.title}</span>
										</div>
									{:else if column.dataType === 'ASSIGNEES'}
										{#if issue.assignees.length === 0}
											<span class="cell-empty">—</span>
										{:else}
											<span class="people-cell">
												<span class="avatar-stack">
													{#each issue.assignees.slice(0, 3) as assignee (assignee.login)}
														<span class="mini-avatar" title={`@${assignee.login}`}>
															<span aria-hidden="true">
																{assignee.login.slice(0, 1).toUpperCase()}
															</span>
															{#if assignee.avatarUrl}
																<img
																	src={assignee.avatarUrl}
																	alt=""
																	loading="lazy"
																	referrerpolicy="no-referrer"
																	onerror={hideBrokenAvatar}
																/>
															{/if}
														</span>
													{/each}
												</span>
												{#if issue.assignees.length > 3}
													<span class="cell-more">+{issue.assignees.length - 3}</span>
												{/if}
											</span>
										{/if}
									{:else if column.dataType === 'LABELS'}
										{#if issue.labels.length === 0}
											<span class="cell-empty">—</span>
										{:else}
											<span class="labels-cell">
												{#each issue.labels.slice(0, 2) as label (label.name)}
													<span
														class="label-chip chip"
														style={`--label-color: #${/^[0-9a-f]{6}$/i.test(label.color) ? label.color : 'd4d4d4'}`}
														title={label.name}
													>
														<span class="label-dot" aria-hidden="true"></span>
														<span class="truncate">{label.name}</span>
													</span>
												{/each}
												{#if issue.labels.length > 2}
													<span class="cell-more">+{issue.labels.length - 2}</span>
												{/if}
											</span>
										{/if}
									{:else if column.dataType === 'MILESTONE'}
										<span class="cell-muted">{issue.milestone?.title ?? '—'}</span>
									{:else if column.dataType === 'LINKED_PULL_REQUESTS'}
										{#if issue.linkedPRs.length === 0}
											<span class="cell-empty">—</span>
										{:else}
											<span class="pr-cell">
												{#each issue.linkedPRs.slice(0, 2) as pr (pr.number)}
													<span class="mono">#{pr.number}</span>
												{/each}
												{#if issue.linkedPRs.length > 2}
													<span class="cell-more">+{issue.linkedPRs.length - 2}</span>
												{/if}
											</span>
										{/if}
									{:else if column.dataType === 'REPOSITORY'}
										<span class="cell-muted">{repoPath(issue)}</span>
									{:else if column.dataType === 'CLOSED'}
										<span class="cell-muted">{issue.state}</span>
									{:else if column.dataType === 'CREATED'}
										<span class="cell-muted">{formatDate(issue.createdAt)}</span>
									{:else if column.dataType === 'UPDATED'}
										<span class="cell-muted">{formatDate(issue.updatedAt)}</span>
									{:else}
										{@const value = item.displayValues[column.id]}
										{#if !value}
											<span class="cell-empty">—</span>
										{:else if value.kind === 'singleSelect'}
											<span class="option-chip chip">
												<span
													class="option-dot"
													style={`--dot: ${OPTION_COLOR[value.option?.color ?? 'GRAY'] ?? OPTION_COLOR.GRAY}`}
													aria-hidden="true"
												></span>
												<span class="truncate">{value.option?.name}</span>
											</span>
										{:else if value.kind === 'multiSelect'}
											<span class="option-list">
												{#each (value.options ?? []).slice(0, 2) as option (option.id)}
													<span class="option-chip chip">
														<span
															class="option-dot"
															style={`--dot: ${OPTION_COLOR[option.color] ?? OPTION_COLOR.GRAY}`}
															aria-hidden="true"
														></span>
														<span class="truncate">{option.name}</span>
													</span>
												{/each}
												{#if (value.options?.length ?? 0) > 2}
													<span class="cell-more">+{(value.options?.length ?? 0) - 2}</span>
												{/if}
											</span>
										{:else if value.kind === 'iteration'}
											<span class="cell-muted">{value.iteration?.title ?? '—'}</span>
										{:else if value.kind === 'date'}
											<span class="cell-muted">{displayDate(value.date)}</span>
										{:else if value.kind === 'number'}
											<span class="cell-muted">{value.number ?? '—'}</span>
										{:else}
											<span class="cell-text" title={value.text ?? ''}>{value.text ?? '—'}</span>
										{/if}
									{/if}
								</td>
							{/each}
						</tr>
					{/if}
				{/each}
			</tbody>
		</table>
	</div>
{/if}

<style>
	.table-wrap {
		min-height: 0;
		flex: 1;
		overflow: auto;
		background: transparent;
	}

	.project-table {
		width: max-content;
		min-width: 100%;
		border-collapse: separate;
		border-spacing: 0;
		table-layout: fixed;
		color: var(--color-ink);
		font-size: 12.5px;
	}

	.project-table thead th {
		position: sticky;
		top: 0;
		z-index: 1;
		box-sizing: border-box;
		padding: 9px 12px;
		border-bottom: 1px solid var(--color-line);
		background: color-mix(in oklab, var(--color-paper) 92%, transparent);
		-webkit-backdrop-filter: blur(8px);
		backdrop-filter: blur(8px);
		color: var(--color-quiet);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.06em;
		line-height: 1.3;
		text-align: left;
		text-transform: uppercase;
		white-space: nowrap;
	}

	.project-table tbody td {
		max-width: 0;
		padding: 8px 12px;
		border-bottom: 1px solid color-mix(in oklab, var(--color-line) 65%, transparent);
		overflow: hidden;
		vertical-align: middle;
		transition: background-color 110ms ease;
	}

	.table-row {
		cursor: pointer;
		outline: none;
	}

	.table-row:last-child td {
		border-bottom: 0;
	}

	.table-row:focus-visible td {
		background: color-mix(in oklab, var(--color-brand) 6%, transparent);
	}

	.table-row:active td {
		background: color-mix(in oklab, var(--color-chip) 82%, transparent);
	}

	@media (hover: hover) and (pointer: fine) {
		.table-row:hover td {
			background: color-mix(in oklab, var(--color-chip) 55%, transparent);
		}
	}

	@media (min-width: 768px) {
		.project-table thead th:first-child {
			position: sticky;
			left: 0;
			z-index: 2;
			background: color-mix(in oklab, var(--color-paper) 96%, var(--color-canvas));
		}

		.project-table tbody td:first-child {
			position: sticky;
			left: 0;
			z-index: 1;
			background: color-mix(in oklab, var(--color-paper) 64%, var(--color-canvas));
		}

		@media (hover: hover) and (pointer: fine) {
			.table-row:hover td:first-child {
				background: color-mix(in oklab, var(--color-chip) 55%, var(--color-paper));
			}
		}

		.table-row:focus-visible td:first-child {
			background: color-mix(in oklab, var(--color-brand) 6%, var(--color-paper));
		}

		.table-row:active td:first-child {
			background: color-mix(in oklab, var(--color-chip) 82%, var(--color-paper));
		}

		.table-row.is-focused td:first-child {
			background: color-mix(in oklab, var(--color-brand) 9%, var(--color-paper));
			box-shadow: inset 2px 0 0 var(--color-brand);
		}
	}

	.table-row.is-focused td {
		background: color-mix(in oklab, var(--color-brand) 8%, transparent);
	}

	.table-row.is-focused .item-title {
		font-weight: 600;
	}

	.title-cell {
		display: flex;
		align-items: center;
		gap: 7px;
		min-width: 0;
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
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}

	.item-title {
		min-width: 0;
		overflow: hidden;
		color: var(--color-ink);
		font-weight: 500;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.cell-empty {
		color: var(--color-warm);
	}

	.cell-muted {
		color: var(--color-muted);
	}

	.cell-more {
		flex: none;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 9px;
	}

	.cell-text {
		display: block;
		overflow: hidden;
		color: var(--color-muted);
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.people-cell,
	.labels-cell,
	.pr-cell,
	.option-list {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 4px;
		overflow: hidden;
	}

	.avatar-stack {
		display: flex;
		flex: none;
		align-items: center;
	}

	.mini-avatar {
		position: relative;
		display: grid;
		width: 20px;
		height: 20px;
		margin-left: -4px;
		place-items: center;
		overflow: hidden;
		border-radius: 50%;
		background: var(--color-warm);
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 8px;
		font-weight: 500;
		box-shadow: 0 0 0 1.5px var(--color-paper);
	}

	.mini-avatar:first-child {
		margin-left: 0;
	}

	.mini-avatar img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}

	.chip {
		display: inline-flex;
		min-width: 0;
		max-width: 150px;
		align-items: center;
		gap: 4px;
		height: 20px;
		padding: 0 6px;
		border: 1px solid var(--color-chip-line);
		border-radius: 5px;
		background: var(--color-chip);
		color: var(--color-muted);
		font-size: 10.5px;
		line-height: 1;
	}

	.label-dot {
		width: 5px;
		height: 5px;
		flex: none;
		border-radius: 999px;
		background: color-mix(in srgb, var(--label-color) 72%, var(--color-ink));
	}

	.option-dot {
		width: 6px;
		height: 6px;
		flex: none;
		border-radius: 999px;
		background: var(--dot);
	}

	.mono {
		color: var(--color-muted);
		font-family: var(--font-mono);
		font-size: 10px;
	}

	.table-empty {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 7px;
		padding: 20px;
		color: var(--color-quiet);
		text-align: center;
	}

	.table-empty p {
		margin: 0;
		font-size: 13px;
	}

	.table-empty-hint {
		color: var(--color-quiet);
		font-size: 11px;
	}

	@media (max-width: 767px), (max-height: 540px) {
		.project-table tbody td {
			padding: 10px 12px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.table-row td {
			transition: none;
		}
	}
</style>
