<script lang="ts">
	import { Issue } from 'loadsv';

	interface Props {
		title?: string;
		step?: string;
	}

	let { title = 'Loading…', step = '' }: Props = $props();
</script>

<div class="board-loading" role="status" aria-busy="true" aria-live="polite">
	<span class="board-loading-mark">
		<Issue size={20} color="var(--color-muted)" />
	</span>
	<div class="board-loading-copy">
		<p class="board-loading-title">{title}</p>
		{#if step}
			<p class="board-loading-step">{step}</p>
		{/if}
	</div>
</div>

<style>
	/* The same loading surface for the dependency canvas and the project
	   board: the workspace's canvas blurs behind a quiet centred message. */
	.board-loading {
		position: absolute;
		inset: 0;
		z-index: 20;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 14px;
		padding: 24px;
		background: color-mix(in oklab, var(--color-canvas) 78%, transparent);
		-webkit-backdrop-filter: blur(3px);
		backdrop-filter: blur(3px);
	}

	.board-loading-mark {
		display: grid;
		place-items: center;
		color: var(--color-muted);
	}

	.board-loading-copy {
		text-align: center;
	}

	.board-loading-title {
		margin: 0;
		color: var(--color-ink);
		font-size: 13px;
		font-weight: 600;
		line-height: 1.3;
	}

	.board-loading-step {
		max-width: 34ch;
		margin: 3px 0 0;
		color: var(--color-muted);
		font-size: 12px;
		line-height: 1.45;
	}
</style>
