<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { GithubError } from '#lib/github';
	import type {
		ProjectField,
		ProjectItemContext,
		ProjectOptionColor,
		ProjectSummary
	} from '#lib/github';
	import { session } from '#lib/auth/session.svelte.ts';
	import { Issue } from 'loadsv';
	import Icon from '#lib/ui/Icon.svelte';

	interface Props {
		project: ProjectItemContext | null;
		projects: ProjectSummary[];
		loading: boolean;
		error: string | null;
		canManage: boolean;
		authNext: string;
		onfieldchange: (fieldId: string, optionId: string | null) => Promise<void>;
		onprojectchange: (projectId: string | null) => Promise<void>;
		onretry?: () => void;
	}

	let {
		project,
		projects,
		loading,
		error,
		canManage,
		authNext,
		onfieldchange,
		onprojectchange,
		onretry
	}: Props = $props();

	type MenuState = { kind: 'project' } | { kind: 'field'; field: ProjectField };

	const COLOR_DOT: Record<ProjectOptionColor, string> = {
		GRAY: '#8b949e',
		BLUE: '#6172ff',
		GREEN: '#078657',
		YELLOW: '#c69009',
		ORANGE: '#c2410c',
		RED: '#d92d30',
		PINK: '#d64b8a',
		PURPLE: '#8250df'
	};

	let menu = $state<MenuState | null>(null);
	let menuEl = $state<HTMLElement | null>(null);
	let menuTrigger: HTMLElement | null = null;
	let menuStyle = $state('');
	let menuAbove = $state(false);
	let closing = $state(false);
	let menuOpen = false;
	let closeTimer: ReturnType<typeof setTimeout> | null = null;

	let savingField = $state<string | null>(null);
	let savingProject = $state(false);
	let actionError = $state<string | null>(null);

	let busy = $derived(savingProject || savingField !== null);
	let menuTitle = $derived(menu?.kind === 'project' ? 'Project' : menu ? menu.field.name : '');

	function messageFor(err: unknown, fallback: string): string {
		return err instanceof GithubError ? err.message : fallback;
	}

	function selectedValue(field: ProjectField) {
		return project?.values[field.id] ?? null;
	}

	function dotColor(color: ProjectOptionColor | undefined): string {
		return COLOR_DOT[color ?? 'GRAY'] ?? COLOR_DOT.GRAY;
	}

	function emptyLabel(field: ProjectField): string {
		return `No ${field.name.toLowerCase()}`;
	}

	function sameMenu(a: MenuState, b: MenuState): boolean {
		if (a.kind !== b.kind) return false;
		if (a.kind === 'field' && b.kind === 'field') return a.field.id === b.field.id;
		return true;
	}

	function placeMenu(): void {
		const trigger = menuTrigger;
		const el = menuEl;
		if (!trigger || !el || !menuOpen) return;
		const pad = 12;
		const gap = 6;
		const rect = trigger.getBoundingClientRect();
		const viewport = window.visualViewport;
		const viewWidth = viewport?.width ?? window.innerWidth;
		const viewHeight = viewport?.height ?? window.innerHeight;
		const maxHeight = Math.max(140, Math.min(380, viewHeight - pad * 2));
		let widthStyle = '';
		if (menu?.kind === 'field') {
			const maxWidth = Math.max(180, viewWidth - pad * 2);
			const targetWidth = Math.min(maxWidth, Math.max(200, Math.round(rect.width)));
			widthStyle = `width:${targetWidth}px;`;
			el.style.width = `${targetWidth}px`;
		} else {
			el.style.removeProperty('width');
		}
		el.style.maxHeight = `${maxHeight}px`;
		const width = el.offsetWidth;
		const height = el.offsetHeight;
		const rawLeft = rect.left + (menu?.kind === 'project' ? 5 : 0);
		const left = Math.min(Math.max(pad, rawLeft), Math.max(pad, viewWidth - width - pad));
		const spaceBelow = viewHeight - rect.bottom - gap - pad;
		const spaceAbove = rect.top - gap - pad;
		const above = spaceBelow < height && spaceAbove > spaceBelow;
		const top = above
			? Math.max(pad, rect.top - gap - height)
			: Math.min(rect.bottom + gap, Math.max(pad, viewHeight - pad - height));
		menuAbove = above;
		menuStyle = `${widthStyle}max-height:${maxHeight}px;left:${Math.round(left)}px;top:${Math.round(
			top
		)}px;--menu-origin-x:${left < rawLeft - 0.5 ? 'right' : 'left'};`;
	}

	function prefersReducedMotion(): boolean {
		return (
			typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	}

	function cancelClose(): void {
		if (closeTimer !== null) {
			clearTimeout(closeTimer);
			closeTimer = null;
		}
		closing = false;
	}

	async function openMenu(next: MenuState, trigger: HTMLElement): Promise<void> {
		if (!canManage || busy) return;
		if (closing) {
			cancelClose();
			if (menu && sameMenu(menu, next)) {
				const selected = menuEl?.querySelector<HTMLButtonElement>('.menu-option.is-selected');
				selected?.focus({ preventScroll: true });
				return;
			}
		}
		actionError = null;
		if (menu && sameMenu(menu, next)) {
			closeMenu(true);
			return;
		}
		menuTrigger = trigger;
		menu = next;
		await tick();
		const el = menuEl;
		if (!el || !menu) return;
		closing = false;
		if (!menuOpen) {
			try {
				el.showPopover();
			} catch {
				return;
			}
			menuOpen = true;
		}
		placeMenu();
		const focusTarget =
			el.querySelector<HTMLButtonElement>('.menu-option.is-selected') ??
			el.querySelector<HTMLButtonElement>('.menu-option');
		if (focusTarget) {
			focusTarget.focus({ preventScroll: true });
			focusTarget.scrollIntoView({ block: 'nearest' });
		} else {
			el.focus({ preventScroll: true });
		}
	}

	function closeMenu(restoreFocus = false): void {
		const trigger = menuTrigger;
		const el = menuEl;
		if (!el || !menuOpen) {
			menu = null;
			menuTrigger = null;
			closing = false;
			return;
		}
		if (closing) return;
		const finish = () => {
			if (closeTimer !== null) {
				clearTimeout(closeTimer);
				closeTimer = null;
			}
			try {
				el.hidePopover();
			} catch {
				// The element may already be gone.
			}
			menuOpen = false;
			closing = false;
			menu = null;
			menuTrigger = null;
		};
		if (prefersReducedMotion()) {
			finish();
			if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
			return;
		}
		closing = true;
		closeTimer = setTimeout(finish, 110);
		if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
	}

	function handleTriggerKeydown(event: KeyboardEvent, next: MenuState, trigger: HTMLElement): void {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		if (!menu || closing) void openMenu(next, trigger);
	}

	function closeMenuImmediately(): void {
		if (closeTimer !== null) {
			clearTimeout(closeTimer);
			closeTimer = null;
		}
		if (menuEl && menuOpen) {
			try {
				menuEl.hidePopover();
			} catch {
				// The element is already leaving the document.
			}
		}
		menuOpen = false;
		closing = false;
		menu = null;
		menuTrigger = null;
	}

	function handleMenuKeydown(event: KeyboardEvent): void {
		if (!menu) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closeMenu(true);
			return;
		}
		if (
			event.key !== 'ArrowDown' &&
			event.key !== 'ArrowUp' &&
			event.key !== 'Home' &&
			event.key !== 'End'
		) {
			return;
		}
		const options = Array.from(
			menuEl?.querySelectorAll<HTMLButtonElement>('.menu-option:not(:disabled)') ?? []
		);
		if (options.length === 0) return;
		event.preventDefault();
		const current = options.indexOf(document.activeElement as HTMLButtonElement);
		let index: number;
		if (event.key === 'Home') index = 0;
		else if (event.key === 'End') index = options.length - 1;
		else if (event.key === 'ArrowDown') index = current < 0 ? 0 : (current + 1) % options.length;
		else index = current < 0 ? options.length - 1 : (current - 1 + options.length) % options.length;
		options[index]?.focus({ preventScroll: true });
	}

	async function chooseField(field: ProjectField, optionId: string | null): Promise<void> {
		if (!canManage || savingField !== null) return;
		const current = selectedValue(field);
		if ((current?.optionId ?? null) === optionId) {
			closeMenu(true);
			return;
		}
		closeMenu(true);
		savingField = field.id;
		actionError = null;
		try {
			await onfieldchange(field.id, optionId);
		} catch (err) {
			actionError = messageFor(err, `Could not update ${field.name} on GitHub.`);
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
		} finally {
			savingField = null;
		}
	}

	async function chooseProject(projectId: string | null): Promise<void> {
		if (!canManage || savingProject) return;
		if (projectId === (project?.projectId ?? null)) {
			closeMenu(true);
			return;
		}
		closeMenu(true);
		savingProject = true;
		actionError = null;
		try {
			await onprojectchange(projectId);
		} catch (err) {
			actionError = messageFor(
				err,
				projectId
					? 'Could not change the project.'
					: 'Could not remove this issue from the project.'
			);
			if (err instanceof GithubError && err.kind === 'auth') void session.refresh();
		} finally {
			savingProject = false;
		}
	}

	$effect(() => {
		if (!menu) return;
		const onPointer = (event: PointerEvent) => {
			if (!(event.target instanceof Node)) return;
			if (menuEl?.contains(event.target)) return;
			if (event.target instanceof Element && event.target.closest('[data-project-menu-trigger]'))
				return;
			closeMenu();
		};
		const onReflow = () => {
			if (menu) placeMenu();
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && menu) {
				event.preventDefault();
				event.stopPropagation();
				closeMenu(true);
			}
		};
		window.addEventListener('pointerdown', onPointer, true);
		window.addEventListener('scroll', onReflow, true);
		window.addEventListener('resize', onReflow);
		window.addEventListener('keydown', onKey, true);
		return () => {
			window.removeEventListener('pointerdown', onPointer, true);
			window.removeEventListener('scroll', onReflow, true);
			window.removeEventListener('resize', onReflow);
			window.removeEventListener('keydown', onKey, true);
		};
	});

	onDestroy(() => {
		closeMenuImmediately();
	});
</script>

<div class="project-fields">
	{#if loading && !project}
		<p class="project-loading" role="status">
			<Issue size={12} color="var(--color-brand-strong)" />
			Loading project…
		</p>
	{:else if error && !project}
		<div class="project-alert" role="alert">
			<Icon name="alert" size={13} />
			<span>{error}</span>
			{#if onretry}
				<button type="button" class="project-retry" onclick={onretry}>Try again</button>
			{/if}
		</div>
	{:else}
		{#if actionError || error}
			<p class="project-alert" role="alert">
				<Icon name="alert" size={13} />
				<span>{actionError ?? error}</span>
			</p>
		{/if}

		<div class="project-head">
			{#if canManage}
				<button
					type="button"
					class="project-trigger"
					class:is-open={menu?.kind === 'project' && !closing}
					class:is-saving={savingProject}
					data-project-menu-trigger
					aria-haspopup="menu"
					aria-expanded={menu?.kind === 'project' && !closing}
					aria-label={project
						? `Project: ${project.projectTitle}. Change project`
						: 'Assign this issue to a project'}
					aria-busy={savingProject}
					aria-disabled={busy}
					disabled={!savingProject && projects.length === 0 && !project}
					onclick={(event) => void openMenu({ kind: 'project' }, event.currentTarget)}
					onkeydown={(event) =>
						handleTriggerKeydown(event, { kind: 'project' }, event.currentTarget)}
				>
					<span class="project-mark" class:is-empty={!project} aria-hidden="true">
						<Icon name="board" size={13} />
					</span>
					<span class="project-name" class:is-empty={!project}>
						{project?.projectTitle ?? 'No project'}
					</span>
					{#if savingProject}
						<span class="field-saving" aria-label="Saving">
							<Issue size={11} color="var(--color-brand-strong)" />
						</span>
					{:else if projects.length > 0 || project}
						<span class="field-chevron" aria-hidden="true">
							<Icon name="chevron-right" size={14} />
						</span>
					{/if}
				</button>
			{:else}
				<span class="project-static">
					<span class="project-mark" class:is-empty={!project} aria-hidden="true">
						<Icon name="board" size={13} />
					</span>
					<span class="project-name is-static" class:is-empty={!project}>
						{project?.projectTitle ?? 'No project'}
					</span>
				</span>
			{/if}
			{#if project}
				<a
					class="project-open"
					href={project.projectUrl}
					target="_blank"
					rel="external noreferrer"
					title={`Open ${project.projectTitle} on GitHub`}
					aria-label={`Open ${project.projectTitle} on GitHub`}
				>
					<Icon name="external" size={12} />
				</a>
			{/if}
		</div>

		{#if (project?.fields.length ?? 0) > 0}
			<dl class="field-list">
				{#each project?.fields ?? [] as field (field.id)}
					{@const value = selectedValue(field)}
					{@const saving = savingField === field.id}
					<div class="field-row">
						<dt class="field-label" title={field.name}>{field.name}</dt>
						<dd class="field-value">
							{#if canManage}
								<button
									type="button"
									class="field-trigger"
									class:is-open={menu?.kind === 'field' && menu.field.id === field.id && !closing}
									class:is-saving={saving}
									data-project-menu-trigger
									aria-haspopup="menu"
									aria-expanded={menu?.kind === 'field' && menu.field.id === field.id && !closing}
									aria-label={`${field.name}: ${value?.optionName ?? emptyLabel(field)}. Change ${field.name}`}
									aria-busy={saving}
									aria-disabled={busy}
									disabled={savingProject || (savingField !== null && savingField !== field.id)}
									onclick={(event) => void openMenu({ kind: 'field', field }, event.currentTarget)}
									onkeydown={(event) =>
										handleTriggerKeydown(event, { kind: 'field', field }, event.currentTarget)}
								>
									<span
										class="field-dot"
										class:is-empty={!value}
										style={`--dot: ${dotColor(value?.optionColor)}`}
										aria-hidden="true"
									></span>
									<span class="field-text" class:is-empty={!value}>
										{value?.optionName ?? emptyLabel(field)}
									</span>
									{#if saving}
										<span class="field-saving" aria-label="Saving">
											<Issue size={11} color="var(--color-brand-strong)" />
										</span>
									{:else}
										<span class="field-chevron" aria-hidden="true">
											<Icon name="chevron-right" size={12} />
										</span>
									{/if}
								</button>
							{:else}
								<span class="field-static">
									<span
										class="field-dot"
										class:is-empty={!value}
										style={`--dot: ${dotColor(value?.optionColor)}`}
										aria-hidden="true"
									></span>
									<span class="field-text" class:is-empty={!value}>
										{value?.optionName ?? emptyLabel(field)}
									</span>
								</span>
							{/if}
						</dd>
					</div>
				{/each}
			</dl>
		{/if}

		{#if project && project.fields.length === 0}
			<p class="project-hint">This project has no single-select fields to edit.</p>
		{:else if !project && projects.length === 0}
			<p class="project-hint">No projects linked to this repository.</p>
		{/if}

		{#if !canManage}
			<div class="project-note">
				<span>
					{project
						? 'Read-only access. Enable project editing to change fields.'
						: 'Assigning an issue to a project needs write access.'}
				</span>
				{#if session.user}
					<form method="GET" action={resolve('/auth/github/start')} class="project-form">
						<input type="hidden" name="next" value={authNext} />
						<input type="hidden" name="project-write" value="1" />
						<button type="submit" class="project-access">Enable project editing</button>
					</form>
				{:else}
					<span>Sign in to edit project fields.</span>
				{/if}
			</div>
		{/if}
	{/if}
</div>

{#if menu}
	<div
		bind:this={menuEl}
		class={['menu', { 'is-above': menuAbove, 'is-closing': closing }]}
		popover="manual"
		role="menu"
		aria-label={menuTitle}
		tabindex="-1"
		style={menuStyle}
		onkeydown={handleMenuKeydown}
	>
		{#if menu.kind === 'project'}
			<div class="menu-list">
				{#each projects as option (option.id)}
					{@const selected = project?.projectId === option.id}
					<button
						type="button"
						class="menu-option"
						class:is-selected={selected}
						role="menuitemradio"
						aria-checked={selected}
						onclick={() => void chooseProject(option.id)}
					>
						<span class="option-label">
							{option.title}
							{#if option.closed}<span class="option-tag">Closed</span>{/if}
						</span>
						{#if selected}
							<span class="option-check" aria-hidden="true">
								<Icon name="check" size={13} />
							</span>
						{/if}
					</button>
				{:else}
					<p class="menu-empty">No projects linked to this repository.</p>
				{/each}
				{#if project}
					<div class="menu-divider" role="separator"></div>
					<button
						type="button"
						class="menu-option is-muted"
						role="menuitem"
						onclick={() => void chooseProject(null)}
					>
						<span class="option-label">No project</span>
					</button>
				{/if}
			</div>
		{:else}
			{@const field = menu.field}
			{@const current = selectedValue(field)}
			<div class="menu-list">
				<button
					type="button"
					class="menu-option"
					class:is-selected={!current}
					role="menuitemradio"
					aria-checked={!current}
					onclick={() => void chooseField(field, null)}
				>
					<span class="menu-dot is-empty" aria-hidden="true"></span>
					<span class="option-label">{emptyLabel(field)}</span>
					{#if !current}
						<span class="option-check" aria-hidden="true">
							<Icon name="check" size={13} />
						</span>
					{/if}
				</button>
				{#each field.options as option (option.id)}
					{@const selected = current?.optionId === option.id}
					<button
						type="button"
						class="menu-option"
						class:is-selected={selected}
						role="menuitemradio"
						aria-checked={selected}
						onclick={() => void chooseField(field, option.id)}
					>
						<span class="menu-dot" style={`--dot: ${dotColor(option.color)}`} aria-hidden="true"
						></span>
						<span class="option-label">{option.name}</span>
						{#if selected}
							<span class="option-check" aria-hidden="true">
								<Icon name="check" size={13} />
							</span>
						{/if}
					</button>
				{/each}
			</div>
		{/if}
	</div>
{/if}

<style>
	.project-fields {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.project-loading {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		margin: 0;
		color: var(--color-quiet);
		font-size: 11.5px;
		line-height: 1.4;
	}

	.project-alert {
		display: flex;
		align-items: flex-start;
		gap: 7px;
		margin: 0;
		padding: 8px 10px;
		border: 1px solid color-mix(in oklab, var(--color-alert) 26%, var(--color-warm));
		border-radius: 9px;
		background: #fff2f1;
		color: #a9272a;
		font-size: 11.5px;
		line-height: 1.45;
	}

	.project-alert :global(svg) {
		flex: none;
		margin-top: 1px;
	}

	.project-alert span {
		min-width: 0;
		flex: 1;
	}

	.project-retry {
		flex: none;
		padding: 0;
		border: 0;
		background: transparent;
		color: #a9272a;
		font-family: inherit;
		font-size: 11.5px;
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.field-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
		margin: 2px 0 0;
	}

	.field-row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 36px;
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
		gap: 2px;
		margin: 0;
	}

	.field-trigger {
		display: flex;
		width: 100%;
		min-width: 0;
		flex: 1;
		height: 32px;
		align-items: center;
		gap: 7px;
		padding: 0 7px 0 9px;
		border: 1px solid var(--color-line);
		border-radius: 8px;
		background: var(--color-paper);
		color: var(--color-ink);
		font-family: inherit;
		font-size: 12px;
		text-align: left;
		cursor: pointer;
		transition:
			border-color 140ms ease,
			background-color 140ms ease,
			box-shadow 140ms ease,
			transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.field-trigger:disabled,
	.field-trigger.is-saving {
		cursor: default;
	}

	.field-trigger.is-open {
		border-color: color-mix(in oklab, var(--color-brand) 42%, var(--color-warm));
		box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-brand) 9%, transparent);
	}

	.field-trigger:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.field-static {
		display: flex;
		min-width: 0;
		flex: 1;
		align-items: center;
		gap: 7px;
		padding-left: 2px;
		font-size: 12px;
	}

	.field-dot,
	.menu-dot {
		width: 7px;
		height: 7px;
		flex: none;
		border-radius: 999px;
		background: var(--dot);
	}

	.field-dot.is-empty,
	.menu-dot.is-empty {
		background: transparent;
		box-shadow: inset 0 0 0 1.5px var(--color-warm);
	}

	.field-text,
	.option-label {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.field-text.is-empty {
		color: var(--color-quiet);
	}

	.field-chevron {
		display: inline-flex;
		flex: none;
		color: var(--color-quiet);
		transform: rotate(90deg);
		transition:
			transform 160ms cubic-bezier(0.23, 1, 0.32, 1),
			color 140ms ease;
	}

	.field-trigger.is-open .field-chevron,
	.project-trigger.is-open .field-chevron {
		transform: rotate(-90deg);
		color: var(--color-brand-deep);
	}

	.project-trigger.is-open .project-mark {
		color: var(--color-brand-deep);
	}

	.project-head {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 4px;
		min-height: 24px;
		margin-top: -2px;
	}

	.project-trigger {
		display: inline-flex;
		min-width: 0;
		max-width: 100%;
		align-items: center;
		gap: 5px;
		margin-left: -5px;
		padding: 2px 6px 2px 5px;
		border: 0;
		border-radius: 7px;
		background: transparent;
		color: var(--color-ink);
		font-family: inherit;
		font-size: 15px;
		font-weight: 600;
		letter-spacing: -0.015em;
		line-height: 1.35;
		text-align: left;
		cursor: pointer;
		transition:
			background-color 140ms ease,
			color 140ms ease,
			transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.project-trigger.is-open {
		background: color-mix(in oklab, var(--color-brand) 8%, var(--color-chip));
		color: var(--color-brand-deep);
	}

	.project-static {
		display: inline-flex;
		min-width: 0;
		align-items: center;
		gap: 5px;
	}

	.project-mark {
		display: inline-flex;
		flex: none;
		margin-left: -1px;
		color: var(--color-brand-strong);
		transition: color 140ms ease;
	}

	.project-mark.is-empty {
		color: var(--color-quiet);
	}

	.project-trigger:disabled,
	.project-trigger.is-saving {
		cursor: default;
	}

	.project-trigger:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.project-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		transition: color 140ms ease;
	}

	.project-name.is-empty {
		color: var(--color-quiet);
		font-weight: 500;
	}

	.project-name.is-static {
		display: block;
	}

	.project-open {
		display: grid;
		width: 24px;
		height: 24px;
		flex: none;
		place-items: center;
		margin-left: auto;
		margin-right: -7px;
		border-radius: 6px;
		color: var(--color-quiet);
		text-decoration: none;
		transition:
			background-color 140ms ease,
			color 140ms ease,
			transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.project-open:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 1px;
	}

	.field-saving {
		display: inline-flex;
		flex: none;
	}

	.project-hint {
		margin: 0;
		color: var(--color-quiet);
		font-size: 11px;
		line-height: 1.45;
	}

	.project-note {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 3px 5px;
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

	.project-access:focus-visible,
	.project-retry:focus-visible {
		border-radius: 3px;
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	/* Top-layer menu: positioned from the trigger and never clipped by the drawer. */
	.menu {
		--menu-shift: -4px;
		position: fixed;
		inset: auto;
		z-index: 100;
		box-sizing: border-box;
		width: min(248px, calc(100vw - 24px));
		max-height: min(380px, calc(100dvh - 24px));
		margin: 0;
		padding: 4px;
		overflow-y: auto;
		overscroll-behavior: contain;
		border: 1px solid color-mix(in oklab, var(--color-warm) 82%, #b7aea4);
		border-radius: 12px;
		background: var(--color-paper);
		box-shadow:
			0 20px 44px -28px rgb(16 16 16 / 0.5),
			0 8px 18px -14px rgb(16 16 16 / 0.22),
			inset 0 1px 0 rgb(255 255 255 / 0.7);
		color: var(--color-ink);
		outline: none;
		transform-origin: var(--menu-origin-x, left) top;
		opacity: 1;
		transform: translateY(0) scale(1);
		transition:
			opacity 150ms cubic-bezier(0.23, 1, 0.32, 1),
			transform 150ms cubic-bezier(0.23, 1, 0.32, 1);
		@starting-style {
			opacity: 0;
			transform: translateY(var(--menu-shift)) scale(0.97);
		}
	}

	.menu.is-above {
		--menu-shift: 4px;
		transform-origin: var(--menu-origin-x, left) bottom;
	}

	.menu.is-closing {
		opacity: 0;
		transform: translateY(var(--menu-shift)) scale(0.97);
		pointer-events: none;
		transition-duration: 110ms;
	}

	.menu::backdrop {
		background: transparent;
	}

	.menu-list {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.menu-option {
		display: flex;
		align-items: center;
		gap: 7px;
		box-sizing: border-box;
		width: 100%;
		min-height: 34px;
		padding: 6px 3px 6px 5px;
		border: 0;
		border-radius: 7px;
		background: transparent;
		color: var(--color-ink);
		font-family: inherit;
		font-size: 12.5px;
		line-height: 1.25;
		text-align: left;
		cursor: pointer;
		touch-action: manipulation;
		user-select: none;
		transition:
			background-color 120ms ease,
			color 120ms ease;
	}

	.menu-option:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: -2px;
	}

	.menu-option:active {
		background: color-mix(in oklab, var(--color-brand) 14%, transparent);
	}

	.menu-option.is-selected {
		background: color-mix(in oklab, var(--color-brand) 9%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--color-brand) 22%, transparent);
		color: var(--color-brand-deep);
	}

	.menu-option.is-muted {
		color: var(--color-muted);
	}

	.option-label {
		display: block;
	}

	.option-tag {
		margin-left: 6px;
		color: var(--color-quiet);
		font-size: 10px;
	}

	.option-check {
		display: inline-flex;
		flex: none;
		color: var(--color-brand-strong);
	}

	.menu-divider {
		height: 1px;
		margin: 4px 3px;
		background: color-mix(in oklab, var(--color-warm) 55%, transparent);
	}

	.menu-empty {
		margin: 0;
		padding: 10px 7px;
		color: var(--color-quiet);
		font-size: 11.5px;
		line-height: 1.45;
	}

	@media (hover: hover) and (pointer: fine) {
		.project-trigger:hover:not(:disabled):not(.is-open):not(.is-saving) {
			background: color-mix(in oklab, var(--color-chip) 62%, transparent);
		}

		.project-open:hover {
			background: color-mix(in oklab, var(--color-chip) 62%, transparent);
			color: var(--color-brand-deep);
		}

		.field-trigger:hover:not(:disabled):not(.is-open):not(.is-saving) {
			border-color: var(--color-warm);
			background: color-mix(in oklab, var(--color-paper) 70%, var(--color-chip));
		}

		.menu-option:hover:not(.is-selected) {
			background: color-mix(in oklab, var(--color-chip) 68%, transparent);
		}
	}

	.field-trigger:active:not(:disabled):not(.is-saving),
	.project-trigger:active:not(:disabled):not(.is-saving),
	.project-open:active {
		transform: scale(0.97);
	}

	@media (pointer: coarse) {
		.field-row {
			min-height: 44px;
		}

		.field-trigger {
			height: 40px;
			font-size: 16px;
		}

		.project-open {
			width: 40px;
			height: 40px;
			margin-right: -15px;
		}

		.menu-option {
			min-height: 44px;
		}

		.menu {
			width: min(300px, calc(100vw - 24px));
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.field-trigger,
		.project-trigger,
		.project-name,
		.field-chevron,
		.project-open,
		.project-mark,
		.menu,
		.menu-option {
			transition: none;
		}

		.field-trigger:active,
		.project-trigger:active,
		.project-open:active {
			transform: none;
		}

		.menu {
			@starting-style {
				opacity: 1;
				transform: none;
			}
		}
	}
</style>
