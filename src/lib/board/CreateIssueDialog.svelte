<script lang="ts">
	import { tick } from 'svelte';
	import type { IssueRecord } from '#lib/github';
	import { Issue } from 'loadsv';
	import Icon from '#lib/ui/Icon.svelte';

	interface Props {
		open: boolean;
		owner: string;
		repo: string;
		columnName: string;
		issues: IssueRecord[];
		canCreate: boolean;
		oncreate: (input: { title: string; body: string }) => Promise<void>;
		onadd: (issueNumber: number) => Promise<void>;
		onclose: () => void;
	}

	let { open, owner, repo, columnName, issues, canCreate, oncreate, onadd, onclose }: Props =
		$props();

	type Mode = 'new' | 'existing';

	const uid = $props.id();
	const MAX_RESULTS = 12;

	let dialog = $state<HTMLDialogElement | null>(null);
	let titleInput = $state<HTMLInputElement | null>(null);
	let mode = $state<Mode>('new');
	let title = $state('');
	let body = $state('');
	let query = $state('');
	let selectedNumber = $state<number | null>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);

	let canSubmitNew = $derived(canCreate && title.trim().length > 0 && !busy);
	let matches = $derived.by(() => {
		const term = query.trim().toLowerCase();
		const numeric = /^#?\d+$/.test(term) ? Number(term.replace(/^#/, '')) : null;
		const pool = issues.filter((issue) => {
			if (!term) return true;
			if (numeric !== null && issue.number === numeric) return true;
			return `#${issue.number}`.includes(term) || issue.title.toLowerCase().includes(term);
		});
		return pool.slice(0, MAX_RESULTS);
	});
	let selectedIssue = $derived(
		selectedNumber === null
			? null
			: (issues.find((issue) => issue.number === selectedNumber) ?? null)
	);

	$effect(() => {
		const element = dialog;
		if (!element) return;
		if (open) {
			if (!element.open) element.showModal();
		} else if (element.open) {
			element.close();
		}
	});

	$effect(() => {
		if (!open) return;
		const element = dialog;
		if (!element) return;
		void tick().then(() => {
			if (mode === 'new') titleInput?.focus({ preventScroll: true });
		});
	});

	$effect(() => {
		if (open) return;
		// Reset after the closing frame so content does not flash while the
		// native dialog animates out.
		title = '';
		body = '';
		query = '';
		selectedNumber = null;
		error = null;
		busy = false;
		mode = canCreate ? 'new' : 'existing';
	});

	function attachBackdropDismiss(node: HTMLDialogElement): () => void {
		const handleClick = (event: MouseEvent): void => {
			if (busy) return;
			if (event.target === node) onclose();
		};
		node.addEventListener('click', handleClick);
		return () => node.removeEventListener('click', handleClick);
	}

	function handleCancel(event: Event): void {
		event.preventDefault();
		if (!busy) onclose();
	}

	function handleKeydown(event: KeyboardEvent): void {
		// The drawer below listens on window; keep dialog keys native so Escape
		// and Tab never reach it while the dialog is open.
		if (event.key === 'Escape' || event.key === 'Tab') event.stopPropagation();
	}

	async function submitNew(): Promise<void> {
		if (!canSubmitNew) return;
		busy = true;
		error = null;
		try {
			await oncreate({ title: title.trim(), body });
			onclose();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Could not create the issue.';
		} finally {
			busy = false;
		}
	}

	async function submitExisting(): Promise<void> {
		if (selectedNumber === null || busy) return;
		busy = true;
		error = null;
		try {
			await onadd(selectedNumber);
			onclose();
		} catch (err) {
			error = err instanceof Error ? err.message : 'Could not add the issue to the board.';
		} finally {
			busy = false;
		}
	}

	function switchMode(next: Mode): void {
		if (busy) return;
		mode = next;
		error = null;
		void tick().then(() => {
			if (next === 'new') titleInput?.focus({ preventScroll: true });
		});
	}
</script>

<dialog
	bind:this={dialog}
	class="create-dialog"
	aria-labelledby={`${uid}-title`}
	onkeydown={handleKeydown}
	oncancel={handleCancel}
	{@attach attachBackdropDismiss}
>
	<div class="create-panel">
		<header class="create-head">
			<div>
				<h2 id={`${uid}-title`} class="create-title">
					{mode === 'new' ? 'New issue' : 'Add an existing issue'}
				</h2>
				<p class="create-subtitle">
					Adds to <span>{columnName}</span> on <span>{owner}/{repo}</span>.
				</p>
			</div>
			<button
				type="button"
				class="create-close"
				aria-label="Close"
				disabled={busy}
				onclick={onclose}
			>
				<Icon name="x" size={14} />
			</button>
		</header>

		<div class="create-tabs" role="tablist" aria-label="Issue source">
			<button
				type="button"
				role="tab"
				class="create-tab"
				aria-selected={mode === 'new'}
				disabled={!canCreate || busy}
				onclick={() => switchMode('new')}
			>
				Create new
			</button>
			<button
				type="button"
				role="tab"
				class="create-tab"
				aria-selected={mode === 'existing'}
				disabled={busy}
				onclick={() => switchMode('existing')}
			>
				Add existing
			</button>
		</div>

		{#if error}
			<p class="create-error" role="alert">{error}</p>
		{/if}

		{#if mode === 'new'}
			<form
				class="create-body"
				onsubmit={(event) => {
					event.preventDefault();
					void submitNew();
				}}
			>
				<label class="create-field">
					<span class="create-label">Title</span>
					<input
						bind:this={titleInput}
						class="create-input"
						type="text"
						maxlength="256"
						placeholder="What needs to be done?"
						bind:value={title}
						disabled={busy}
						required
					/>
				</label>
				<label class="create-field">
					<span class="create-label">
						Description <span class="create-optional">optional</span>
					</span>
					<textarea
						class="create-textarea"
						rows="6"
						placeholder="Add context, acceptance criteria, links…"
						bind:value={body}
						disabled={busy}></textarea>
				</label>
				<p class="create-note">
					Markdown is supported. The issue is created on GitHub immediately.
				</p>
				<div class="create-actions">
					<button type="button" class="create-cancel" disabled={busy} onclick={onclose}>
						Cancel
					</button>
					<button type="submit" class="create-submit" disabled={!canSubmitNew} aria-busy={busy}>
						{#if busy}<Issue size={12} />{/if}
						{busy ? 'Creating…' : 'Create issue'}
					</button>
				</div>
			</form>
		{:else}
			<div class="create-body">
				<label class="create-field">
					<span class="create-label">Find an issue</span>
					<input
						class="create-input"
						type="search"
						placeholder="Search by number or title…"
						autocomplete="off"
						spellcheck="false"
						bind:value={query}
						disabled={busy}
					/>
				</label>
				<ul class="issue-choices" aria-label="Issues in this repository">
					{#each matches as issue (issue.number)}
						{@const selected = selectedNumber === issue.number}
						<li>
							<button
								type="button"
								class="issue-choice"
								aria-pressed={selected}
								disabled={busy}
								onclick={() => (selectedNumber = issue.number)}
							>
								<span class="issue-number">#{issue.number}</span>
								<span class="issue-title">{issue.title}</span>
								{#if issue.state === 'closed'}
									<span class="issue-state">closed</span>
								{/if}
							</button>
						</li>
					{:else}
						<li class="issue-empty">
							{issues.length === 0
								? 'No issues are loaded for this repository.'
								: `No issues match “${query.trim()}”.`}
						</li>
					{/each}
				</ul>
				<p class="create-note">
					The issue is linked to this project and moved to {columnName}.
				</p>
				<div class="create-actions">
					<button type="button" class="create-cancel" disabled={busy} onclick={onclose}>
						Cancel
					</button>
					<button
						type="button"
						class="create-submit"
						disabled={selectedIssue === null || busy}
						aria-busy={busy}
						onclick={() => void submitExisting()}
					>
						{#if busy}<Issue size={12} />{/if}
						{busy ? 'Adding…' : selectedNumber === null ? 'Add issue' : `Add #${selectedNumber}`}
					</button>
				</div>
			</div>
		{/if}
	</div>
</dialog>

<style>
	.create-dialog {
		box-sizing: border-box;
		width: min(520px, calc(100vw - 32px));
		max-width: none;
		max-height: calc(100dvh - 32px);
		margin: auto;
		padding: 0;
		overflow: visible;
		border: 0;
		background: transparent;
		color: var(--color-ink);
		outline: none;
	}

	.create-dialog::backdrop {
		background: rgb(29 29 29 / 0.36);
	}

	.create-panel {
		display: flex;
		max-height: calc(100dvh - 32px);
		flex-direction: column;
		gap: 12px;
		padding: 18px;
		overflow-y: auto;
		border: 1px solid var(--color-warm);
		border-radius: 16px;
		background: var(--color-paper);
		box-shadow:
			0 24px 64px -32px rgb(16 16 16 / 0.45),
			0 1px 2px rgb(16 16 16 / 0.05);
	}

	.create-head {
		display: flex;
		align-items: flex-start;
		gap: 12px;
	}

	.create-title {
		margin: 0;
		color: var(--color-ink);
		font-size: 16px;
		font-weight: 600;
		letter-spacing: -0.015em;
		line-height: 1.3;
	}

	.create-subtitle {
		margin: 3px 0 0;
		color: var(--color-quiet);
		font-size: 11.5px;
		line-height: 1.45;
	}

	.create-subtitle span {
		color: var(--color-muted);
		font-weight: 500;
	}

	.create-close {
		display: grid;
		width: 30px;
		height: 30px;
		flex: none;
		margin: -4px -4px 0 auto;
		place-items: center;
		border: 0;
		border-radius: 7px;
		background: transparent;
		color: var(--color-quiet);
		cursor: pointer;
	}

	.create-close:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.create-tabs {
		display: flex;
		gap: 4px;
		padding: 3px;
		border-radius: 8px;
		background: var(--color-chip);
	}

	.create-tab {
		flex: 1;
		height: 30px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		color: var(--color-muted);
		font-family: inherit;
		font-size: 12px;
		font-weight: 500;
		cursor: pointer;
	}

	.create-tab[aria-selected='true'] {
		background: var(--color-paper);
		color: var(--color-ink);
		box-shadow: 0 1px 2px rgb(16 16 16 / 0.06);
	}

	.create-tab:disabled {
		cursor: default;
		opacity: 0.5;
	}

	.create-tab:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.create-body {
		display: flex;
		flex-direction: column;
		gap: 12px;
	}

	.create-field {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}

	.create-label {
		color: var(--color-quiet);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}

	.create-optional {
		color: var(--color-quiet);
		font-weight: 400;
		letter-spacing: 0;
		text-transform: none;
	}

	.create-input,
	.create-textarea {
		box-sizing: border-box;
		width: 100%;
		border: 1px solid var(--color-warm);
		border-radius: 8px;
		background: var(--color-paper);
		color: var(--color-ink);
		font-family: inherit;
		font-size: 13px;
		line-height: 1.5;
	}

	.create-input {
		height: 38px;
		padding: 0 10px;
	}

	.create-textarea {
		min-height: 120px;
		padding: 9px 10px;
		resize: vertical;
	}

	.create-input:focus,
	.create-textarea:focus {
		outline: 2px solid color-mix(in oklab, var(--color-brand) 30%, transparent);
		outline-offset: 0;
	}

	.create-input::placeholder,
	.create-textarea::placeholder {
		color: var(--color-quiet);
	}

	.create-error {
		margin: 0;
		padding: 8px 10px;
		border: 1px solid color-mix(in oklab, var(--color-alert) 26%, var(--color-warm));
		border-radius: 8px;
		background: #fff2f1;
		color: #a9272a;
		font-size: 11.5px;
		line-height: 1.45;
	}

	.create-note {
		margin: 0;
		color: var(--color-quiet);
		font-size: 10.5px;
		line-height: 1.5;
	}

	.create-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		padding-top: 2px;
	}

	.create-cancel,
	.create-submit {
		display: inline-flex;
		height: 36px;
		align-items: center;
		justify-content: center;
		gap: 5px;
		padding: 0 14px;
		border-radius: 8px;
		font-family: inherit;
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
	}

	.create-cancel {
		border: 1px solid var(--color-warm);
		background: var(--color-paper);
		color: var(--color-muted);
	}

	.create-submit {
		border: 1px solid var(--color-brand-strong);
		background: var(--color-brand-strong);
		color: var(--color-paper);
	}

	.create-cancel:disabled,
	.create-submit:disabled {
		cursor: default;
		opacity: 0.55;
	}

	.create-cancel:focus-visible,
	.create-submit:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.issue-choices {
		display: flex;
		flex-direction: column;
		gap: 1px;
		max-height: 240px;
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
		border: 1px solid var(--color-line);
		border-radius: 8px;
	}

	.issue-choice {
		display: flex;
		width: 100%;
		align-items: baseline;
		gap: 8px;
		padding: 8px 10px;
		border: 0;
		border-bottom: 1px solid color-mix(in oklab, var(--color-line) 65%, transparent);
		background: transparent;
		color: var(--color-muted);
		font-family: inherit;
		font-size: 12.5px;
		text-align: left;
		cursor: pointer;
	}

	.issue-choice[aria-pressed='true'] {
		background: color-mix(in oklab, var(--color-brand) 9%, transparent);
		color: var(--color-brand-deep);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-brand) 22%, transparent);
	}

	.issue-choice:last-child {
		border-bottom: 0;
	}

	.issue-choice:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.issue-number {
		flex: none;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}

	.issue-title {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.issue-state {
		flex: none;
		margin-left: auto;
		color: var(--color-quiet);
		font-family: var(--font-mono);
		font-size: 8.5px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}

	.issue-empty {
		padding: 14px 10px;
		color: var(--color-quiet);
		font-size: 12px;
	}

	@media (hover: hover) and (pointer: fine) {
		.create-close:hover {
			background: var(--color-chip);
			color: var(--color-ink);
		}

		.issue-choice:hover:not([aria-pressed='true']) {
			background: var(--color-chip);
		}

		.create-cancel:hover:not(:disabled) {
			background: var(--color-chip);
		}

		.create-submit:hover:not(:disabled) {
			background: var(--color-brand-deep);
		}
	}

	@media (pointer: coarse) {
		.create-input {
			height: 44px;
			font-size: 16px;
		}

		.create-textarea {
			font-size: 16px;
		}

		.create-cancel,
		.create-submit,
		.create-tab,
		.issue-choice {
			min-height: 44px;
		}

		.create-close {
			width: 44px;
			height: 44px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.create-close,
		.issue-choice,
		.create-cancel,
		.create-submit {
			transition: none;
		}
	}
</style>
