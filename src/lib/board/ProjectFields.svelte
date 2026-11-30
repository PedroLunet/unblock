<script lang="ts">
	import { resolve } from '$app/paths';
	import { GithubError } from '#lib/github';
	import type { ProjectField, ProjectFieldValue } from '#lib/github';
	import { session } from '#lib/auth/session.svelte.ts';
	import { Issue } from 'loadsv';
	import ConfirmDialog from '#lib/ui/ConfirmDialog.svelte';
	import Icon from '#lib/ui/Icon.svelte';

	interface Props {
		projectTitle: string;
		projectUrl: string;
		fields: ProjectField[];
		values: Record<string, ProjectFieldValue>;
		canManage: boolean;
		authNext: string;
		onfieldchange: (fieldId: string, optionId: string | null) => Promise<void>;
		onremove: () => Promise<void>;
	}

	let {
		projectTitle,
		projectUrl,
		fields,
		values,
		canManage,
		authNext,
		onfieldchange,
		onremove
	}: Props = $props();

	let savingField = $state<string | null>(null);
	let fieldError = $state<string | null>(null);
	let removing = $state(false);
	let removeError = $state<string | null>(null);
	let confirmRemove = $state(false);

	const COLOR_DOT: Record<string, string> = {
		GRAY: '#8b949e',
		BLUE: '#6172ff',
		GREEN: '#078657',
		YELLOW: '#c69009',
		ORANGE: '#c2410c',
		RED: '#d92d30',
		PINK: '#d64b8a',
		PURPLE: '#8250df'
	};

	function messageFor(err: unknown, fallback: string): string {
		return err instanceof GithubError ? err.message : fallback;
	}

	function selectedValue(field: ProjectField): string {
		return values[field.id]?.optionId ?? '';
	}

	function selectedColor(field: ProjectField): string {
		const value = values[field.id];
		return value ? (COLOR_DOT[value.optionColor] ?? COLOR_DOT.GRAY) : COLOR_DOT.GRAY;
	}

	async function choose(field: ProjectField, raw: string): Promise<void> {
		if (!canManage || savingField !== null) return;
		const optionId = raw === '' ? null : raw;
		if ((values[field.id]?.optionId ?? null) === optionId) return;
		savingField = field.id;
		fieldError = null;
		try {
			await onfieldchange(field.id, optionId);
		} catch (err) {
			fieldError = messageFor(err, `Could not update ${field.name} on GitHub.`);
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
		} finally {
			savingField = null;
		}
	}

	async function confirmRemoveItem(): Promise<void> {
		if (removing) return;
		removing = true;
		removeError = null;
		try {
			await onremove();
			confirmRemove = false;
		} catch (err) {
			removeError = messageFor(err, 'Could not remove this issue from the project.');
		} finally {
			removing = false;
		}
	}
</script>

<div class="project-fields">
	<div class="project-head">
		<span class="project-name">{projectTitle}</span>
		<a
			class="project-link"
			href={projectUrl}
			target="_blank"
			rel="external noreferrer"
			title={`Open ${projectTitle} on GitHub`}
		>
			<Icon name="external" size={12} />
		</a>
	</div>

	{#if fieldError}
		<p class="project-error" role="alert">{fieldError}</p>
	{/if}

	<dl class="field-list">
		{#each fields as field (field.id)}
			<div class="field-row">
				<dt class="field-label" title={field.name}>{field.name}</dt>
				<dd class="field-value">
					<span class="field-dot" style={`--dot: ${selectedColor(field)}`} aria-hidden="true"
					></span>
					<select
						class="field-select"
						aria-label={`${field.name} on the project board`}
						value={selectedValue(field)}
						disabled={!canManage || savingField !== null}
						onchange={(event) => void choose(field, event.currentTarget.value)}
					>
						<option value="">No {field.name.toLowerCase()}</option>
						{#each field.options as option (option.id)}
							<option value={option.id}>{option.name}</option>
						{/each}
					</select>
					{#if savingField === field.id}
						<span class="field-saving" aria-label="Saving">
							<Issue size={11} color="var(--color-brand-strong)" />
						</span>
					{/if}
				</dd>
			</div>
		{/each}
	</dl>

	{#if !canManage}
		<div class="project-note">
			Your GitHub sign-in can read this project but not change it.
			{#if session.user}
				<form method="GET" action={resolve('/auth/github/start')} class="project-form">
					<input type="hidden" name="next" value={authNext} />
					<input type="hidden" name="project-write" value="1" />
					<button type="submit" class="project-access">Enable board editing</button>
				</form>
			{:else}
				Sign in to move cards and set fields.
			{/if}
		</div>
	{/if}

	<div class="project-foot">
		<button
			type="button"
			class="project-remove"
			disabled={!canManage}
			onclick={() => {
				removeError = null;
				confirmRemove = true;
			}}
		>
			<Icon name="trash" size={12} />
			Remove from project
		</button>
	</div>
</div>

<ConfirmDialog
	open={confirmRemove}
	title="Remove from project?"
	description={`This removes the issue from ${projectTitle}; the issue itself stays on GitHub.`}
	confirmLabel="Remove from project"
	busyLabel="Removing…"
	busy={removing}
	error={removeError}
	onconfirm={() => void confirmRemoveItem()}
	oncancel={() => (confirmRemove = false)}
/>

<style>
	.project-fields {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.project-head {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.project-name {
		overflow: hidden;
		color: var(--color-muted);
		font-size: 12px;
		font-weight: 600;
		line-height: 1.4;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.project-link {
		display: inline-flex;
		color: var(--color-quiet);
		text-decoration: none;
	}

	.project-link:focus-visible {
		border-radius: 4px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.project-error {
		margin: 0;
		padding: 8px 10px;
		border: 1px solid color-mix(in oklab, var(--color-alert) 26%, var(--color-warm));
		border-radius: 8px;
		background: #fff2f1;
		color: #a9272a;
		font-size: 11.5px;
		line-height: 1.45;
	}

	.field-list {
		display: flex;
		flex-direction: column;
		margin: 0;
	}

	.field-row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 34px;
		padding-block: 3px;
		border-bottom: 1px solid color-mix(in oklab, var(--color-line) 65%, transparent);
	}

	.field-row:last-child {
		border-bottom: 0;
	}

	.field-label {
		width: 72px;
		flex: none;
		overflow: hidden;
		color: var(--color-quiet);
		font-size: 10px;
		font-weight: 600;
		letter-spacing: 0.06em;
		line-height: 1.4;
		text-overflow: ellipsis;
		text-transform: uppercase;
		white-space: nowrap;
	}

	.field-value {
		display: flex;
		min-width: 0;
		flex: 1;
		align-items: center;
		gap: 7px;
		margin: 0;
	}

	.field-dot {
		width: 7px;
		height: 7px;
		flex: none;
		border-radius: 999px;
		background: var(--dot);
	}

	.field-select {
		min-width: 0;
		flex: 1;
		height: 28px;
		padding: 0 24px 0 7px;
		border: 1px solid var(--color-warm);
		border-radius: 6px;
		background-color: var(--color-paper);
		color: var(--color-ink);
		font-family: inherit;
		font-size: 12px;
		line-height: 1;
		cursor: pointer;
	}

	.field-select:disabled {
		cursor: default;
		opacity: 0.65;
	}

	.field-select:focus-visible {
		outline: 2px solid color-mix(in oklab, var(--color-brand) 45%, transparent);
		outline-offset: 1px;
	}

	.field-saving {
		display: inline-flex;
		flex: none;
	}

	.project-note {
		margin: 0;
		color: var(--color-quiet);
		font-size: 10.5px;
		line-height: 1.5;
	}

	.project-form {
		display: inline;
	}

	.project-access {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-brand-deep);
		font-family: inherit;
		font-size: 10.5px;
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.project-access:focus-visible {
		border-radius: 3px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.project-foot {
		display: flex;
		justify-content: flex-start;
	}

	.project-remove {
		display: inline-flex;
		height: 30px;
		align-items: center;
		gap: 5px;
		padding: 0 8px;
		border: 1px solid transparent;
		border-radius: 6px;
		background: transparent;
		color: var(--color-quiet);
		font-family: inherit;
		font-size: 11px;
		font-weight: 500;
		cursor: pointer;
		transition:
			background-color 120ms ease,
			border-color 120ms ease,
			color 120ms ease;
	}

	.project-remove:disabled {
		cursor: default;
		opacity: 0.45;
	}

	.project-remove:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	@media (hover: hover) and (pointer: fine) {
		.project-link:hover {
			color: var(--color-ink);
		}

		.project-remove:hover:not(:disabled) {
			border-color: color-mix(in oklab, var(--color-alert) 26%, var(--color-warm));
			background: color-mix(in oklab, var(--color-alert) 6%, var(--color-paper));
			color: var(--color-alert-strong);
		}
	}

	@media (pointer: coarse) {
		.field-row {
			min-height: 44px;
		}

		.field-select {
			height: 40px;
			font-size: 16px;
		}

		.project-remove {
			height: 44px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.project-remove {
			transition: none;
		}
	}
</style>
