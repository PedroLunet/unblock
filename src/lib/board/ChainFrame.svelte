<script lang="ts">
	import type { NodeProps } from '@xyflow/svelte';
	import { FRAME_HEADER_HEIGHT } from './frame-metrics';
	import type { FrameNode } from './graph';

	let { data }: NodeProps<FrameNode> = $props();
</script>

<div class="chain-frame h-full w-full overflow-hidden rounded-2xl border">
	<div class="chain-head" style={`height: ${FRAME_HEADER_HEIGHT}px`}>
		<span class="chain-dot" aria-hidden="true"></span>
		<span class="chain-label">{data.label}</span>
	</div>
</div>

<style>
	.chain-frame {
		border-color: color-mix(in oklab, var(--color-warm) 88%, white);
		background: color-mix(in oklab, var(--color-paper) 42%, transparent);
	}

	.chain-head {
		display: flex;
		align-items: center;
		gap: 8px;
		padding-inline: 14px;
	}

	.chain-dot {
		width: 6px;
		height: 6px;
		border-radius: 2px;
		background: var(--color-brand);
	}

	.chain-label {
		overflow: hidden;
		color: var(--color-quiet);
		font-family: var(--font-sans);
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.01em;
		line-height: 1;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
