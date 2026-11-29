<script lang="ts">
	import { Issue } from 'loadsv';

	interface Props {
		open: boolean;
		title: string;
		description: string;
		/** Label of the destructive action. */
		confirmLabel: string;
		busyLabel?: string;
		busy?: boolean;
		error?: string | null;
		onconfirm: () => void;
		oncancel: () => void;
	}

	let {
		open,
		title,
		description,
		confirmLabel,
		busyLabel = 'Working…',
		busy = false,
		error = null,
		onconfirm,
		oncancel
	}: Props = $props();

	const uid = $props.id();

	let dialog = $state<HTMLDialogElement | null>(null);

	$effect(() => {
		const element = dialog;
		if (!element) return;
		if (open) {
			if (!element.open) element.showModal();
		} else if (element.open) {
			element.close();
		}
	});

	function attachBackdropDismiss(node: HTMLDialogElement): () => void {
		const handleClick = (event: MouseEvent): void => {
			if (busy) return;
			if (event.target === node) oncancel();
		};
		node.addEventListener('click', handleClick);
		return () => node.removeEventListener('click', handleClick);
	}

	function handleCancel(event: Event): void {
		event.preventDefault();
		if (!busy) oncancel();
	}

	function handleKeydown(event: KeyboardEvent): void {
		// The drawer below also listens on window: it closes on Escape and runs
		// its own focus trap on Tab. Keep both keys native to the modal so
		// dismissing it never closes the drawer and Tab cycles its buttons.
		if (event.key === 'Escape' || event.key === 'Tab') event.stopPropagation();
	}
</script>

<dialog
	bind:this={dialog}
	class="confirm-dialog"
	aria-labelledby={`${uid}-title`}
	aria-describedby={`${uid}-description`}
	onkeydown={handleKeydown}
	oncancel={handleCancel}
	{@attach attachBackdropDismiss}
>
	<div class="confirm-panel">
		<div class="confirm-copy">
			<h2 id={`${uid}-title`} class="confirm-title">{title}</h2>
			<p id={`${uid}-description`} class="confirm-description">{description}</p>
		</div>

		{#if error}
			<p class="confirm-error" role="alert">{error}</p>
		{/if}

		<div class="confirm-actions">
			<button type="button" class="confirm-cancel" disabled={busy} onclick={oncancel}>
				Cancel
			</button>
			<button
				type="button"
				class="confirm-submit"
				disabled={busy}
				aria-busy={busy}
				onclick={onconfirm}
			>
				{#if busy}<Issue size={12} />{/if}
				{busy ? busyLabel : confirmLabel}
			</button>
		</div>
	</div>
</dialog>

<style>
	.confirm-dialog {
		box-sizing: border-box;
		width: min(400px, calc(100vw - 32px));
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

	.confirm-dialog::backdrop {
		background: rgb(29 29 29 / 0.36);
	}

	.confirm-dialog[open] {
		animation: confirm-in 180ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	.confirm-dialog[open]::backdrop {
		animation: confirm-backdrop-in 180ms ease-out;
	}

	.confirm-panel {
		display: flex;
		flex-direction: column;
		gap: 16px;
		padding: 20px;
		border: 1px solid var(--color-warm);
		border-radius: 16px;
		background: var(--color-paper);
		box-shadow:
			0 28px 60px -30px rgb(16 16 16 / 0.4),
			0 12px 24px -18px rgb(16 16 16 / 0.16),
			inset 0 1px 0 rgb(255 255 255 / 0.65);
	}

	.confirm-copy {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}

	.confirm-title {
		margin: 0;
		color: var(--color-ink);
		font-size: 16px;
		font-weight: 600;
		letter-spacing: -0.02em;
		line-height: 1.3;
		text-wrap: pretty;
	}

	.confirm-description {
		margin: 0;
		color: var(--color-muted);
		font-size: 12.5px;
		line-height: 1.5;
		text-wrap: pretty;
	}

	.confirm-error {
		margin: 0;
		padding: 9px 11px;
		border: 1px solid color-mix(in oklab, var(--color-alert) 26%, var(--color-warm));
		border-radius: 9px;
		background: #fff2f1;
		color: #a9272a;
		font-size: 12px;
		line-height: 1.45;
	}

	.confirm-actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}

	.confirm-cancel,
	.confirm-submit {
		display: inline-flex;
		height: 36px;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 0 14px;
		border-radius: 8px;
		font-family: inherit;
		font-size: 12px;
		font-weight: 600;
		line-height: 1;
		cursor: pointer;
		touch-action: manipulation;
		transition:
			background-color 120ms ease-out,
			border-color 120ms ease-out,
			transform 100ms ease-out;
	}

	.confirm-cancel {
		border: 1px solid var(--color-warm);
		background: var(--color-paper);
		color: var(--color-ink);
	}

	.confirm-submit {
		border: 1px solid var(--color-alert-strong);
		background: var(--color-alert-strong);
		color: #fff;
	}

	.confirm-cancel:active,
	.confirm-submit:active {
		transform: scale(0.97);
	}

	.confirm-cancel:focus-visible {
		outline: 2px solid var(--color-brand-strong);
		outline-offset: 2px;
	}

	.confirm-submit:focus-visible {
		outline: 2px solid var(--color-alert-strong);
		outline-offset: 2px;
	}

	.confirm-cancel:disabled,
	.confirm-submit:disabled {
		cursor: default;
		opacity: 0.55;
	}

	.confirm-cancel:disabled:active,
	.confirm-submit:disabled:active {
		transform: none;
	}

	@media (hover: hover) and (pointer: fine) {
		.confirm-cancel:hover:not(:disabled) {
			background: var(--color-chip);
		}

		.confirm-submit:hover:not(:disabled) {
			border-color: color-mix(in oklab, var(--color-alert-strong) 84%, var(--color-ink));
			background: color-mix(in oklab, var(--color-alert-strong) 84%, var(--color-ink));
		}
	}

	@media (pointer: coarse) {
		.confirm-cancel,
		.confirm-submit {
			height: 44px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.confirm-dialog[open],
		.confirm-dialog[open]::backdrop {
			animation: none;
		}

		.confirm-cancel,
		.confirm-submit {
			transition: none;
		}

		.confirm-cancel:active,
		.confirm-submit:active {
			transform: none;
		}
	}

	@keyframes confirm-in {
		from {
			opacity: 0;
			transform: translateY(8px) scale(0.98);
		}
	}

	@keyframes confirm-backdrop-in {
		from {
			opacity: 0;
		}
	}
</style>
