const STORAGE_KEY = 'unblock:assignee-recents:v1';
const MAX_REPOS = 12;
const MAX_PER_REPO = 12;
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const REPO_KEY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface RecentAssignee {
	login: string;
	/** Unix time in milliseconds. */
	assignedAt: number;
}

type StoredRepos = Record<string, RecentAssignee[]>;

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

function toEntry(value: unknown): RecentAssignee | null {
	if (typeof value !== 'object' || value === null) return null;
	const { login, assignedAt } = value as Record<string, unknown>;
	if (typeof login !== 'string' || !LOGIN.test(login)) return null;
	if (typeof assignedAt !== 'number' || !Number.isFinite(assignedAt)) return null;
	return { login, assignedAt };
}

function normalize(value: unknown): RecentAssignee[] {
	if (!Array.isArray(value)) return [];
	const seen: string[] = [];
	const entries: RecentAssignee[] = [];
	for (const item of value) {
		const entry = toEntry(item);
		if (!entry) continue;
		const key = entry.login.toLowerCase();
		if (seen.includes(key)) continue;
		seen.push(key);
		entries.push(entry);
	}
	return entries.sort((a, b) => b.assignedAt - a.assignedAt).slice(0, MAX_PER_REPO);
}

function latest(entries: RecentAssignee[] | undefined): number {
	return entries?.[0]?.assignedAt ?? 0;
}

function readStored(): StoredRepos {
	if (!available()) return {};
	let raw: string | null;
	try {
		raw = localStorage.getItem(STORAGE_KEY);
	} catch {
		return {};
	}
	if (!raw) return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
			throw new Error('Assignee recents were not an object');
		}
		const repos: StoredRepos = {};
		for (const [key, value] of Object.entries(parsed)) {
			if (!REPO_KEY.test(key)) continue;
			const entries = normalize(value);
			if (entries.length > 0) repos[key] = entries;
		}
		const keys = Object.keys(repos).sort((a, b) => latest(repos[b]) - latest(repos[a]));
		const kept: StoredRepos = {};
		for (const key of keys.slice(0, MAX_REPOS)) kept[key] = repos[key];
		return kept;
	} catch {
		try {
			localStorage.removeItem(STORAGE_KEY);
		} catch {
			/* ignore */
		}
		return {};
	}
}

/**
 * People assigned from a repository's picker, most recent first. This is a
 * local ordering hint only: GitHub remains the source of truth for access and
 * assignments. Storage is best-effort, like the recent-repositories list.
 */
class AssigneeRecentsStore {
	#repos = $state<StoredRepos>({});
	#loaded = false;

	/** Read the stored history. Runs after mount, so it is safe during SSR. */
	hydrate(): void {
		this.#loaded = true;
		this.#repos = readStored();
	}

	/** Most recently assigned people in this repository, newest first. */
	forRepo(owner: string, repo: string): RecentAssignee[] {
		return this.#repos[repoKey(owner, repo)] ?? [];
	}

	/** Remember people from a successful assignment write. */
	record(owner: string, repo: string, logins: readonly string[]): void {
		if (!this.#loaded) this.hydrate();
		const fresh: RecentAssignee[] = [];
		const seen: string[] = [];
		const now = Date.now();
		for (const login of logins) {
			const clean = login.trim();
			const key = clean.toLowerCase();
			if (!LOGIN.test(clean) || seen.includes(key)) continue;
			seen.push(key);
			fresh.push({ login: clean, assignedAt: now });
		}
		if (fresh.length === 0) return;
		const key = repoKey(owner, repo);
		const merged = [
			...fresh,
			...(this.#repos[key] ?? []).filter((entry) => !seen.includes(entry.login.toLowerCase()))
		].slice(0, MAX_PER_REPO);
		const next: StoredRepos = { ...this.#repos, [key]: merged };
		const keys = Object.keys(next);
		if (keys.length > MAX_REPOS) {
			keys.sort((a, b) => latest(next[b]) - latest(next[a]));
			for (const stale of keys.slice(MAX_REPOS)) delete next[stale];
		}
		this.#commit(next);
	}

	#commit(next: StoredRepos): void {
		this.#loaded = true;
		this.#repos = next;
		if (!available()) return;
		try {
			localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
		} catch {
			/* ignore */
		}
	}
}

export const assigneeRecents = new AssigneeRecentsStore();
