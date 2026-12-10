<script lang="ts">
	import type { GitHubUser, IssueRecord, LabelInfo } from '#lib/github';
	import mark from '#lib/assets/unblock-mark.svg';
	import IssueCard from './IssueCard.svelte';

	const day = 86_400_000;
	const ago = (days: number): string => new Date(Date.now() - days * day).toISOString();

	const user = (login: string): GitHubUser => ({
		id: '',
		login,
		url: `https://github.com/${login}`,
		avatarUrl: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"
	});

	const label = (name: string, color: string): LabelInfo => ({ id: '', name, color });

	function makeIssue(number: number, title: string, extra: Partial<IssueRecord> = {}): IssueRecord {
		return {
			id: '',
			number,
			title,
			state: 'open',
			url: `https://github.com/demo/board/issues/${number}`,
			body: '',
			author: null,
			createdAt: ago(24),
			updatedAt: ago(2),
			closedAt: null,
			assignedAt: null,
			assignees: [],
			labels: [],
			milestone: null,
			iterations: [],
			comments: 0,
			reactions: { total: 0, counts: {} },
			blockedBy: [],
			blocks: [],
			linkedPRs: [],
			inScope: true,
			prScan: 'full',
			...extra
		};
	}

	const chainTop = makeIssue(1284, 'Auth callback drops the session on redirect', {
		author: 'gwen',
		labels: [label('auth', '6172ff'), label('bug', 'ff3d40')],
		comments: 4,
		reactions: { total: 12, counts: {} },
		blocks: [{ number: 961, source: 'native' }],
		linkedPRs: [
			{
				number: 1286,
				title: 'fix: preserve the session through the OAuth redirect',
				url: 'https://github.com/demo/board/pull/1286',
				state: 'open',
				draft: false,
				reviewRequested: true,
				changesRequested: false,
				author: 'gwen',
				mergedAt: null,
				mergeStateUnknown: false,
				crossRepository: false
			}
		],
		updatedAt: ago(2)
	});

	const chainBottom = makeIssue(961, 'Session store races on concurrent writes', {
		author: 'gwen',
		labels: [label('runtime', '0891b2'), label('bug', 'ff3d40')],
		blockedBy: [{ number: 1284, source: 'native' }],
		comments: 2,
		reactions: { total: 3, counts: {} },
		updatedAt: ago(1)
	});

	const loose = makeIssue(412, 'Keyboard navigation for the dependency canvas', {
		assignees: [user('maya')],
		assignedAt: ago(9),
		labels: [label('enhancement', '2563eb'), label('a11y', '0f766e')],
		comments: 6,
		reactions: { total: 8, counts: {} },
		linkedPRs: [
			{
				number: 413,
				title: 'feat: arrow-key traversal across chain cards',
				url: 'https://github.com/demo/board/pull/413',
				state: 'open',
				draft: true,
				reviewRequested: false,
				changesRequested: false,
				author: 'maya',
				mergedAt: null,
				mergeStateUnknown: false,
				crossRepository: false
			}
		],
		updatedAt: ago(0)
	});

	const looseSecond = makeIssue(83, 'Document the native Relationships data', {
		labels: [label('docs', '0f766e')],
		comments: 2,
		reactions: { total: 5, counts: {} },
		updatedAt: ago(4)
	});
</script>

<div class="preview" aria-hidden="true">
	<div class="preview-chrome">
		<span class="preview-brand">
			<img src={mark} alt="" width="16" height="16" />
			unblock
		</span>
		<span class="preview-repo">demo/board</span>
		<span class="preview-legend"><span class="preview-rule"></span> blocks</span>
		<span class="preview-example">example board</span>
	</div>
	<div class="preview-canvas">
		<div class="preview-frame">
			<div class="preview-frame-head">
				<span class="preview-node" aria-hidden="true"></span>
				Chain · 2 issues
			</div>
			<div class="preview-card-slot">
				<div class="preview-card"><IssueCard issue={chainTop} /></div>
			</div>
			<svg class="preview-edge" viewBox="0 0 20 28" aria-hidden="true">
				<path d="M10 0 V22" />
				<path d="M5 17 L10 23 L15 17" />
			</svg>
			<div class="preview-card-slot">
				<div class="preview-card"><IssueCard issue={chainBottom} openBlockers={1} /></div>
			</div>
		</div>
		<div class="preview-frame">
			<div class="preview-frame-head">
				<span class="preview-node is-soft" aria-hidden="true"></span>
				Independent
			</div>
			<div class="preview-card-slot">
				<div class="preview-card"><IssueCard issue={loose} /></div>
			</div>
			<div class="preview-independent-gap"></div>
			<div class="preview-card-slot">
				<div class="preview-card"><IssueCard issue={looseSecond} /></div>
			</div>
		</div>
	</div>
</div>

<style>
	.preview {
		width: 560px;
		max-width: 100%;
		overflow: hidden;
		border: 1px solid rgb(255 253 250 / 0.12);
		border-radius: 16px;
		background: #0c0c0c;
		box-shadow:
			0 44px 90px -50px rgb(0 0 0 / 0.85),
			0 12px 28px -24px rgb(0 0 0 / 0.65);
		color: var(--color-paper);
	}

	.preview-chrome {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 40px;
		padding: 0 14px;
		border-bottom: 1px solid rgb(255 253 250 / 0.1);
		background: #111;
		font-size: 10.5px;
		line-height: 1;
	}

	.preview-brand {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: var(--color-paper);
		font-size: 11px;
		font-weight: 600;
		letter-spacing: -0.01em;
	}

	.preview-brand img {
		display: block;
		width: 16px;
		height: 16px;
		filter: brightness(0) invert(1);
	}

	.preview-repo {
		color: #8c8c8c;
		font-family: var(--font-mono);
		font-size: 9.5px;
	}

	.preview-legend {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin-left: auto;
		color: #7c7c7c;
		font-size: 9.5px;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}

	.preview-rule {
		width: 16px;
		height: 1px;
		background: #5a5a5a;
	}

	.preview-example {
		padding: 4px 6px;
		border: 1px solid rgb(255 253 250 / 0.14);
		border-radius: 4px;
		color: #8c8c8c;
		font-size: 8.5px;
		letter-spacing: 0.02em;
	}

	.preview-canvas {
		display: grid;
		grid-template-columns: 1fr 1fr;
		align-items: start;
		gap: 16px;
		padding: 16px;
		background: #f5f2ee;
		pointer-events: none;
		user-select: none;
	}

	.preview-frame {
		min-width: 0;
		padding: 9px;
		border: 1px solid color-mix(in oklab, var(--color-warm) 88%, white);
		border-radius: 12px;
		background: color-mix(in oklab, var(--color-paper) 42%, transparent);
	}

	.preview-frame-head {
		display: flex;
		align-items: center;
		gap: 7px;
		height: 20px;
		padding-inline: 3px;
		color: var(--color-quiet);
		font-size: 9.5px;
		font-weight: 600;
		letter-spacing: 0.01em;
		line-height: 1;
	}

	.preview-node {
		width: 5px;
		height: 5px;
		border-radius: 1px;
		background: var(--color-brand);
	}

	.preview-node.is-soft {
		background: var(--color-warm);
	}

	.preview-card-slot {
		position: relative;
		width: 100%;
		height: 166px;
		overflow: hidden;
		border-radius: 13px;
	}

	.preview-card {
		position: absolute;
		top: 0;
		left: 0;
		width: 284px;
		height: 208px;
		transform: scale(0.8);
		transform-origin: top left;
	}

	.preview-card :global(.issue-card) {
		cursor: default;
	}

	.preview-independent-gap {
		height: 12px;
	}

	.preview-edge {
		display: block;
		width: 18px;
		height: 25px;
		margin: 2px auto;
		stroke: #b7aea4;
		stroke-width: 1.2;
		fill: none;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
</style>
