/**
 * A deliberately small GitHub-flavoured Markdown parser for issue bodies.
 *
 * It returns a plain data structure that Svelte renders as elements, so no
 * raw HTML ever reaches the DOM. It covers what issue descriptions use in
 * practice: headings, paragraphs, lists, task lists, quotes, fenced and inline
 * code, emphasis, links, and images as links. Unknown syntax stays text.
 */

export interface RepoRef {
	owner: string;
	repo: string;
}

export interface InlineSegment {
	text: string;
	code?: boolean;
	strong?: boolean;
	em?: boolean;
	del?: boolean;
	href?: string;
	title?: string;
}

export type Inline = InlineSegment[];

export interface ListItem {
	inline: Inline;
	task: boolean;
}

export type Block =
	| { type: 'paragraph'; inline: Inline }
	| { type: 'heading'; level: 3 | 4; inline: Inline }
	| { type: 'code'; text: string }
	| { type: 'quote'; inline: Inline }
	| { type: 'list'; ordered: boolean; items: ListItem[] }
	| { type: 'hr' };

interface LinkToken {
	href: string;
	title?: string;
	label: string;
}

const CODE_OPEN = '\uE000C';
const LINK_OPEN = '\uE000L';
const TOKEN_CLOSE = '\uE001';

function safeUrl(url: string, repo?: RepoRef): string | null {
	const trimmed = url.trim();
	if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
	if (!repo || trimmed.startsWith('#')) return null;
	if (trimmed.startsWith('/')) return `https://github.com/${repo.owner}/${repo.repo}${trimmed}`;
	return `https://github.com/${repo.owner}/${repo.repo}/blob/HEAD/${trimmed.replace(/^\.\//, '')}`;
}

/** Trim sentence punctuation but keep it as visible text. */
function trimUrl(match: string): { url: string; tail: string } {
	const url = match.replace(/[.,;:!?]+$/, '');
	return { url, tail: match.slice(url.length) };
}

function merge(segments: InlineSegment[]): Inline {
	const merged: InlineSegment[] = [];
	for (const segment of segments) {
		const last = merged[merged.length - 1];
		if (
			last &&
			!last.href &&
			!last.code &&
			!last.strong &&
			!last.em &&
			!last.del &&
			!segment.href &&
			!segment.code &&
			!segment.strong &&
			!segment.em &&
			!segment.del
		) {
			last.text += segment.text;
			continue;
		}
		merged.push({ ...segment });
	}
	return merged;
}

export function parseInline(source: string, repo?: RepoRef): Inline {
	const code: string[] = [];
	const links: LinkToken[] = [];
	let text = source;

	// Code spans are extracted first so emphasis and links inside them stay literal.
	text = text.replace(/`([^`\n]+)`/g, (_match, value: string) => {
		const token = `${CODE_OPEN}${code.length}${TOKEN_CLOSE}`;
		code.push(value);
		return token;
	});

	// Images become links: the drawer never loads third-party images.
	text = text.replace(
		/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
		(_match, alt: string, url: string) => {
			const href = safeUrl(url, repo);
			if (!href) return alt || 'Image';
			const token = `${LINK_OPEN}${links.length}${TOKEN_CLOSE}`;
			links.push({ href, label: alt.trim() ? `Image: ${alt.trim()}` : 'Image' });
			return token;
		}
	);

	text = text.replace(
		/\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
		(_match, label: string, url: string, title?: string) => {
			const href = safeUrl(url, repo);
			if (!href) return label;
			const token = `${LINK_OPEN}${links.length}${TOKEN_CLOSE}`;
			links.push({ href, label, title });
			return token;
		}
	);

	const tokenPattern = new RegExp(
		`${CODE_OPEN}(\\d+)${TOKEN_CLOSE}|${LINK_OPEN}(\\d+)${TOKEN_CLOSE}`,
		'g'
	);
	const linkLabel = (label: string): string =>
		label.replace(new RegExp(`${CODE_OPEN}(\\d+)${TOKEN_CLOSE}`, 'g'), (_match, index: string) => {
			return code[Number(index)] ?? '';
		});

	/** Resolve code/link tokens inside an emphasis span so they keep their meaning. */
	function styled(raw: string, flags: Omit<InlineSegment, 'text'>): InlineSegment[] {
		const out: InlineSegment[] = [];
		let lastIndex = 0;
		for (const match of raw.matchAll(tokenPattern)) {
			const index = match.index ?? 0;
			if (index > lastIndex) out.push({ text: raw.slice(lastIndex, index), ...flags });
			if (match[1] !== undefined) {
				out.push({ text: code[Number(match[1])] ?? '', code: true });
			} else if (match[2] !== undefined) {
				const link = links[Number(match[2])];
				if (link) {
					out.push({
						text: linkLabel(link.label),
						href: link.href,
						title: link.title,
						...flags
					});
				}
			}
			lastIndex = index + match[0].length;
		}
		if (lastIndex < raw.length) out.push({ text: raw.slice(lastIndex), ...flags });
		return out;
	}

	const segments: InlineSegment[] = [];
	const pattern =
		/(\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|(?<!\w)\*[^*\n]+\*(?!\w)|(?<!\w)_[^_\n]+_(?!\w)|https?:\/\/[^\s<]+|\uE000[CL]\d+\uE001)/g;
	let last = 0;
	for (const match of text.matchAll(pattern)) {
		const index = match.index ?? 0;
		if (index > last) segments.push({ text: text.slice(last, index) });
		const value = match[0];
		last = index + value.length;

		if (value.startsWith(CODE_OPEN)) {
			const n = Number(value.slice(CODE_OPEN.length, -TOKEN_CLOSE.length));
			segments.push({ text: code[n] ?? '', code: true });
			continue;
		}

		if (value.startsWith(LINK_OPEN)) {
			const n = Number(value.slice(LINK_OPEN.length, -TOKEN_CLOSE.length));
			const link = links[n];
			if (!link) continue;
			segments.push({ text: linkLabel(link.label), href: link.href, title: link.title });
			continue;
		}

		if (value.startsWith('**') || value.startsWith('__')) {
			segments.push(...styled(value.slice(2, -2), { strong: true }));
			continue;
		}

		if (value.startsWith('~~')) {
			segments.push(...styled(value.slice(2, -2), { del: true }));
			continue;
		}

		if (value.startsWith('*') || value.startsWith('_')) {
			segments.push(...styled(value.slice(1, -1), { em: true }));
			continue;
		}

		if (/^https?:\/\//i.test(value)) {
			const { url, tail } = trimUrl(value);
			if (url) segments.push({ text: url, href: url });
			if (tail) segments.push({ text: tail });
			continue;
		}

		segments.push({ text: value });
	}
	if (last < text.length) segments.push({ text: text.slice(last) });

	return merge(segments);
}

function isBlockStart(line: string): boolean {
	return (
		/^\s*```/.test(line) ||
		/^\s*~~~/.test(line) ||
		/^#{1,6}\s/.test(line) ||
		/^\s*>\s?/.test(line) ||
		/^\s*([-*+]|\d+\.)\s+/.test(line) ||
		/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)
	);
}

export function parseMarkdown(source: string, repo?: RepoRef): Block[] {
	const lines = source.replace(/\r\n?/g, '\n').split('\n');
	const blocks: Block[] = [];
	let index = 0;

	while (index < lines.length) {
		const line = lines[index];

		if (line.trim() === '') {
			index += 1;
			continue;
		}

		const fence = /^\s*(```+|~~~+)\s*[\w-]*\s*$/.exec(line);
		if (fence) {
			const marker = fence[1][0];
			const code: string[] = [];
			index += 1;
			while (index < lines.length && !lines[index].trimStart().startsWith(marker.repeat(3))) {
				code.push(lines[index]);
				index += 1;
			}
			index += 1;
			blocks.push({ type: 'code', text: code.join('\n') });
			continue;
		}

		const heading = /^(#{1,6})\s+(.*)$/.exec(line);
		if (heading) {
			blocks.push({
				type: 'heading',
				level: heading[1].length <= 3 ? 3 : 4,
				inline: parseInline(heading[2], repo)
			});
			index += 1;
			continue;
		}

		if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
			blocks.push({ type: 'hr' });
			index += 1;
			continue;
		}

		if (/^\s*>\s?/.test(line)) {
			const quote: string[] = [];
			while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
				quote.push(lines[index].replace(/^\s*>\s?/, ''));
				index += 1;
			}
			blocks.push({ type: 'quote', inline: parseInline(quote.join('\n'), repo) });
			continue;
		}

		if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
			const ordered = /^\s*\d+\.\s+/.test(line);
			const items: ListItem[] = [];
			while (index < lines.length) {
				const item = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/.exec(lines[index]);
				if (!item) break;
				let body = item[1];
				let task = false;
				const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(body);
				if (taskMatch) {
					task = true;
					body = `${taskMatch[1].toLowerCase() === 'x' ? '☑' : '☐'} ${taskMatch[2]}`;
				}
				// An indented continuation belongs to the item above; issue bodies
				// mostly use this for wrapped prose, not nested structure.
				while (
					index + 1 < lines.length &&
					lines[index + 1].trim() !== '' &&
					!isBlockStart(lines[index + 1]) &&
					/^\s{2,}\S/.test(lines[index + 1])
				) {
					index += 1;
					body += ` ${lines[index].trim()}`;
				}
				items.push({ inline: parseInline(body, repo), task });
				index += 1;
			}
			blocks.push({ type: 'list', ordered, items });
			continue;
		}

		const paragraph: string[] = [];
		while (index < lines.length && lines[index].trim() !== '' && !isBlockStart(lines[index])) {
			paragraph.push(lines[index]);
			index += 1;
		}
		if (paragraph.length === 0) {
			index += 1;
			continue;
		}
		blocks.push({ type: 'paragraph', inline: parseInline(paragraph.join('\n'), repo) });
	}

	return blocks;
}
