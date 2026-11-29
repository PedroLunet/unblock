import type { FetchScope } from './types';

const STORAGE_KEY = 'unblock:recents:v1';
const MAX_ENTRIES = 6;
const SEGMENT = /^[A-Za-z0-9_.-]+$/;
const MAX_SEGMENT_LENGTH = 100;

export interface RecentRepo {
	owner: string;
	repo: string;
	/** Scope used the last time this repository's board was opened. */
	scope: FetchScope;
	/** Unix time in milliseconds. */
	openedAt: number;
}

function available(): boolean {
	try {
		return typeof localStorage !== 'undefined';
	} catch {
		return false;
	}
}

function repoKey(owner: string, repo: string): string {
	return `${owner}/${repo}`.toLowerCase();
}

function toRecent(value: unknown): RecentRepo | null {
	if (typeof value !== 'object' || value === null) return null;
	const { owner, repo, scope, openedAt } = value as Record<string, unknown>;
	if (
		typeof owner !== 'string' ||
		typeof repo !== 'string' ||
		typeof openedAt !== 'number' ||
		!Number.isFinite(openedAt) ||
		owner.length > MAX_SEGMENT_LENGTH ||
		repo.length > MAX_SEGMENT_LENGTH
	) {
		return null;
	}
	if (!SEGMENT.test(owner) || !SEGMENT.test(repo)) return null;
	if (scope !== 'all' && scope !== 'open') return null;
	return { owner, repo, scope, openedAt };
}

function readStored(): RecentRepo[] {
	if (!available()) return [];
	let raw: string | null;
	try {
		raw = localStorage.getItem(STORAGE_KEY);
	} catch {
		return [];
	}
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) throw new Error('Recent repositories were not a list');
		const seen: string[] = [];
		const items: RecentRepo[] = [];
		for (const value of parsed) {
			const entry = toRecent(value);
			if (!entry) continue;
			const key = repoKey(entry.owner, entry.repo);
			if (seen.includes(key)) continue;
			seen.push(key);
			items.push(entry);
		}
		return items.sort((a, b) => b.openedAt - a.openedAt).slice(0, MAX_ENTRIES);
	} catch {
		try {
			localStorage.removeItem(STORAGE_KEY);
		} catch {
			/* ignore */
		}
		return [];
	}
}

/**
 * Recently opened repositories, shared across the landing page and the board.
 * Storage is best-effort: private browsing or a full localStorage just means
 * the list is not persisted past this session.
 */
class RecentsStore {
	items = $state<RecentRepo[]>([]);
	#loaded = false;

	/** Read the stored list. Runs after mount, so it is safe during SSR. */
	hydrate(): void {
		this.#loaded = true;
		this.items = readStored();
	}

	/** Move a successfully loaded repository to the front of the list. */
	record(owner: string, repo: string, scope: FetchScope): void {
		if (!this.#loaded) this.hydrate();
		const key = repoKey(owner, repo);
		const next = [
			{ owner, repo, scope, openedAt: Date.now() },
			...this.items.filter((entry) => repoKey(entry.owner, entry.repo) !== key)
		].slice(0, MAX_ENTRIES);
		this.#commit(next);
	}

	clear(): void {
		this.#loaded = true;
		this.items = [];
		if (!available()) return;
		try {
			localStorage.removeItem(STORAGE_KEY);
		} catch {
			/* ignore */
		}
	}

	#commit(next: RecentRepo[]): void {
		this.#loaded = true;
		this.items = next;
		if (!available()) return;
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
		} catch {
			/* ignore */
		}
	}
}

export const recents = new RecentsStore();
