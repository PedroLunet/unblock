import { idbClear, idbDelete, idbDeleteWhere, idbReadJson, idbWriteJson } from './idb-cache';
import { SNAPSHOT_VERSION } from './snapshot';
import type { RepoSnapshot } from './snapshot';
import type { AuthMode, RepoData } from './types';

const LEGACY_PAT_KEY = 'unblock:pat';
const CACHE_PREFIX = 'unblock:repo:v5';
const SNAPSHOT_PREFIX = 'unblock:snapshot:v2';
/**
 * Reuse a cached payload for page loads and scope switches within this window.
 * The manual Refresh action always bypasses it, and the rail shows the last
 * fetch time so a long window never hides staleness.
 */
const TTL_MS = 60 * 60 * 1000;

function available(): boolean {
	return typeof localStorage !== 'undefined';
}

/** Remove the PAT that older versions kept in localStorage. */
export function clearLegacyPat(): void {
	if (!available()) return;
	localStorage.removeItem(LEGACY_PAT_KEY);
}

/** --- raw repo data cache (1-hour TTL, bypassed by `refresh`) --- */

export function repoCacheKey(
	owner: string,
	repo: string,
	scope: string,
	auth: AuthMode,
	includeProjectIterations = false
): string {
	const key = `${owner.toLowerCase()}/${repo.toLowerCase()}|${scope}|${auth}`;
	// Iteration data only exists when the Projects scope was available, so the
	// two payloads must not share a cache entry.
	return includeProjectIterations ? `${key}|projects` : key;
}

/**
 * Large repository payloads live in IndexedDB, which has a much higher quota
 * than localStorage. A legacy localStorage entry is still honoured until it
 * expires or the next fetch replaces it.
 */
export async function readRepoCache(key: string): Promise<RepoData | null> {
	const storageKey = `${CACHE_PREFIX}:${key}`;
	if (available()) {
		const raw = localStorage.getItem(storageKey);
		if (raw) {
			try {
				const parsed = JSON.parse(raw) as { storedAt: number; data: RepoData };
				if (Date.now() - parsed.storedAt <= TTL_MS) {
					parsed.data.meta.fromCache = true;
					return parsed.data;
				}
			} catch {
				/* fall through to IndexedDB */
			}
			try {
				localStorage.removeItem(storageKey);
			} catch {
				/* ignore */
			}
		}
	}
	if (typeof indexedDB === 'undefined') return null;
	const entry = await idbReadJson<RepoData>(storageKey);
	if (!entry) return null;
	if (
		Date.now() - entry.storedAt > TTL_MS ||
		!entry.data?.meta ||
		!Array.isArray(entry.data.issues)
	) {
		void idbDelete(storageKey);
		return null;
	}
	entry.data.meta.fromCache = true;
	return entry.data;
}

/** Returns false only when both IndexedDB and the localStorage fallback fail. */
export async function writeRepoCache(key: string, data: RepoData): Promise<boolean> {
	const storageKey = `${CACHE_PREFIX}:${key}`;
	const storedAt = Date.now();
	if (available()) {
		try {
			// IndexedDB is authoritative once a write lands here.
			localStorage.removeItem(storageKey);
		} catch {
			/* ignore */
		}
	}
	if (typeof indexedDB !== 'undefined' && (await idbWriteJson(storageKey, data, storedAt))) {
		return true;
	}
	if (!available()) return false;
	try {
		localStorage.setItem(storageKey, JSON.stringify({ storedAt, data }));
		return true;
	} catch {
		try {
			localStorage.removeItem(storageKey);
		} catch {
			/* ignore */
		}
		return false;
	}
}

/** --- compact refresh snapshot (persistent, no bodies) --- */

export function readSnapshot(key: string): RepoSnapshot | null {
	if (!available()) return null;
	const storageKey = `${SNAPSHOT_PREFIX}:${key}`;
	const raw = localStorage.getItem(storageKey);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as RepoSnapshot;
		if (
			parsed.version !== SNAPSHOT_VERSION ||
			typeof parsed.fetchedAt !== 'string' ||
			(parsed.source !== 'rest' && parsed.source !== 'graphql') ||
			(parsed.scope !== 'open' && parsed.scope !== 'all') ||
			!Array.isArray(parsed.issues) ||
			!Array.isArray(parsed.edges) ||
			!Array.isArray(parsed.prs)
		) {
			localStorage.removeItem(storageKey);
			return null;
		}
		return parsed;
	} catch {
		localStorage.removeItem(storageKey);
		return null;
	}
}

/** Returns false when the payload is too large or storage is unavailable. */
export function writeSnapshot(key: string, snapshot: RepoSnapshot): boolean {
	if (!available()) return false;
	const storageKey = `${SNAPSHOT_PREFIX}:${key}`;
	try {
		localStorage.setItem(storageKey, JSON.stringify(snapshot));
		return true;
	} catch {
		try {
			// Leave no stale baseline behind: the next refresh will fall back to
			// the in-memory board data instead of diffing against older data.
			localStorage.removeItem(storageKey);
		} catch {
			/* ignore */
		}
		return false;
	}
}

/** Drop every cached repository and refresh snapshot (used on sign-out so private data isn't left behind). */
export async function clearRepoCache(): Promise<void> {
	const cleared = typeof indexedDB === 'undefined' ? Promise.resolve() : idbClear();
	if (available()) {
		const keys: string[] = [];
		for (let i = 0; i < localStorage.length; i++) {
			const key = localStorage.key(i);
			if (
				key &&
				(key.startsWith('unblock:repo:') ||
					key.startsWith('unblock:snapshot:') ||
					key.startsWith('unblock:project'))
			) {
				keys.push(key);
			}
		}
		for (const key of keys) localStorage.removeItem(key);
	}
	await cleared;
}

/**
 * After an edit, other scope variants of the same repo are stale. Drop them
 * (keeping the current key, which the caller just rewrote) so switching scope
 * refetches instead of showing pre-edit data.
 */
export async function clearOtherRepoEntries(
	owner: string,
	repo: string,
	auth: AuthMode,
	keepKey: string
): Promise<void> {
	const repoKey = `${owner.toLowerCase()}/${repo.toLowerCase()}|`;
	const keepCacheKey = `${CACHE_PREFIX}:${keepKey}`;
	const keepSnapshotKey = `${SNAPSHOT_PREFIX}:${keepKey}`;
	const clearedIdb =
		typeof indexedDB === 'undefined'
			? Promise.resolve()
			: idbDeleteWhere((key) => {
					if (!key.startsWith(`${CACHE_PREFIX}:${repoKey}`)) return false;
					const matchesAuth = key.endsWith(`|${auth}`) || key.includes(`|${auth}|`);
					if (!matchesAuth) return false;
					return key !== keepCacheKey;
				});
	if (available()) {
		const keys: string[] = [];
		for (let i = 0; i < localStorage.length; i++) {
			const key = localStorage.key(i);
			if (!key) continue;
			const isRepoEntry = key.startsWith(`${CACHE_PREFIX}:${repoKey}`);
			const isSnapshot = key.startsWith(`${SNAPSHOT_PREFIX}:${repoKey}`);
			if (!isRepoEntry && !isSnapshot) continue;
			const matchesAuth = key.endsWith(`|${auth}`) || key.includes(`|${auth}|`);
			if (!matchesAuth) continue;
			if (key === keepCacheKey || key === keepSnapshotKey) continue;
			keys.push(key);
		}
		for (const key of keys) localStorage.removeItem(key);
	}
	await clearedIdb;
}
