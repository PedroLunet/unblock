<script lang="ts">
	import { parseMarkdown, type Inline } from './markdown.ts';

	interface Props {
		source: string;
		owner?: string;
		repo?: string;
	}

	let { source, owner, repo }: Props = $props();

	let blocks = $derived(parseMarkdown(source, owner && repo ? { owner, repo } : undefined));
</script>

{#snippet line(segments: Inline)}
	{#each segments as segment, index (index)}
		{#if segment.href}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external Markdown link -->
			<a href={segment.href} title={segment.title} target="_blank" rel="noreferrer noopener">
				{#if segment.code}
					<code>{segment.text}</code>
				{:else if segment.strong}
					<strong>{segment.text}</strong>
				{:else if segment.em}
					<em>{segment.text}</em>
				{:else if segment.del}
					<del>{segment.text}</del>
				{:else}
					{segment.text}
				{/if}
			</a>
		{:else if segment.code}
			<code>{segment.text}</code>
		{:else if segment.strong}
			<strong>{segment.text}</strong>
		{:else if segment.em}
			<em>{segment.text}</em>
		{:else if segment.del}
			<del>{segment.text}</del>
		{:else}
			{segment.text}
		{/if}
	{/each}
{/snippet}

<div class="md">
	{#each blocks as block, index (index)}
		{#if block.type === 'paragraph'}
			<p>{@render line(block.inline)}</p>
		{:else if block.type === 'heading'}
			<svelte:element this={block.level === 3 ? 'h3' : 'h4'}>
				{@render line(block.inline)}
			</svelte:element>
		{:else if block.type === 'code'}
			<pre><code>{block.text}</code></pre>
		{:else if block.type === 'quote'}
			<blockquote>{@render line(block.inline)}</blockquote>
		{:else if block.type === 'list'}
			<svelte:element this={block.ordered ? 'ol' : 'ul'}>
				{#each block.items as item, itemIndex (itemIndex)}
					<li class:task={item.task}>{@render line(item.inline)}</li>
				{/each}
			</svelte:element>
		{:else if block.type === 'hr'}
			<hr />
		{/if}
	{/each}
</div>

<style>
	.md {
		color: var(--color-muted);
		font-size: 13px;
		line-height: 1.65;
		overflow-wrap: anywhere;
	}

	.md > :first-child {
		margin-top: 0;
	}

	.md > :last-child {
		margin-bottom: 0;
	}

	.md p {
		margin: 0 0 10px;
		white-space: pre-line;
	}

	.md h3,
	.md h4 {
		margin: 18px 0 6px;
		color: var(--color-ink);
		font-size: 13.5px;
		font-weight: 600;
		letter-spacing: -0.01em;
		line-height: 1.35;
	}

	.md h4 {
		font-size: 13px;
	}

	.md ul,
	.md ol {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 0 0 10px;
		padding-left: 20px;
	}

	.md li {
		padding-left: 2px;
		white-space: pre-line;
	}

	.md li::marker {
		color: var(--color-quiet);
	}

	.md .task {
		list-style: none;
		margin-left: -18px;
		color: var(--color-muted);
	}

	.md blockquote {
		margin: 0 0 10px;
		padding: 4px 0 4px 12px;
		border-left: 2px solid var(--color-warm);
		color: var(--color-quiet);
		white-space: pre-line;
	}

	.md code {
		padding: 1px 4px;
		border: 1px solid var(--color-line);
		border-radius: 4px;
		background: var(--color-chip);
		color: var(--color-ink);
		font-family: var(--font-mono);
		font-size: 11px;
	}

	.md pre {
		margin: 0 0 10px;
		padding: 10px 12px;
		overflow-x: auto;
		border: 1px solid var(--color-line);
		border-radius: 8px;
		background: color-mix(in oklab, var(--color-canvas) 72%, var(--color-paper));
		overscroll-behavior-x: contain;
	}

	.md pre code {
		padding: 0;
		border: 0;
		background: transparent;
		color: var(--color-ink);
		font-size: 11.5px;
		line-height: 1.55;
		white-space: pre;
	}

	.md a {
		color: var(--color-brand-deep);
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, var(--color-brand) 28%, transparent);
		text-underline-offset: 2px;
	}

	.md a:hover {
		text-decoration-color: currentColor;
	}

	.md hr {
		margin: 16px 0;
		border: 0;
		border-top: 1px solid var(--color-line);
	}

	.md strong {
		color: var(--color-ink);
		font-weight: 600;
	}
</style>
