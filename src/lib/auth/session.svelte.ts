import { refreshSessionToken } from '#lib/auth/refresh.ts';
import { recents } from '#lib/github/recents.svelte.ts';
import { clearRepoCache } from '#lib/github/storage.ts';

export interface SessionUser {
	login: string;
	name: string | null;
	avatarUrl: string;
	scopes: string[];
}

export interface SessionInfo {
	configured: boolean;
	user: SessionUser | null;
	/** The server says the expiring GitHub token is due for a refresh. */
	refreshDue?: boolean;
}

/** Retry a failed session check briefly before treating the app as offline. */
const LOAD_ATTEMPTS = 3;
const RETRY_DELAY_MS = 400;

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

class SessionStore {
	configured = $state(false);
	user = $state<SessionUser | null>(null);
	loading = $state(true);
	/** True when the last check failed; distinct from a successful "signed out" response. */
	error = $state(false);
	/**
	 * GitHub rejected this device's token. The account stays signed in so the
	 * UI can offer an explicit reconnect instead of dropping the session.
	 */
	reauthRequired = $state(false);
	#pending: Promise<SessionInfo> | null = null;

	/** Fetch the session once; later calls reuse the result (or a forced refresh). */
	ensure(force = false): Promise<SessionInfo> {
		if (force || this.#pending === null) this.#pending = this.#load();
		return this.#pending;
	}

	async #load(): Promise<SessionInfo> {
		this.loading = true;
		this.error = false;
		try {
			for (let attempt = 1; ; attempt++) {
				try {
					return await this.#fetchSession();
				} catch (error) {
					if (attempt >= LOAD_ATTEMPTS) throw error;
					await delay(RETRY_DELAY_MS * attempt);
				}
			}
		} catch {
			// A failed request is not a sign-out: keep the last known identity so
			// a blip cannot flip the whole UI to signed out.
			this.error = true;
			// Allow a later ensure() to retry after the failure.
			this.#pending = null;
			return { configured: this.configured, user: this.user };
		} finally {
			this.loading = false;
		}
	}

	async #fetchSession(): Promise<SessionInfo> {
		const response = await fetch('/api/session', {
			headers: { Accept: 'application/json' },
			credentials: 'same-origin'
		});
		if (!response.ok) throw new Error(`Session request failed (${response.status})`);
		const info = await response.json<SessionInfo>();
		this.configured = info.configured === true;
		this.user = info.user ?? null;
		if (info.refreshDue === true) {
			const refreshed = await refreshSessionToken();
			if (refreshed) this.reauthRequired = false;
		}
		return { configured: this.configured, user: this.user };
	}

	async refresh(): Promise<SessionInfo> {
		return this.ensure(true);
	}

	/** Keep the identity and flag that this device needs a fresh authorization. */
	async reauthNeeded(): Promise<SessionInfo> {
		this.reauthRequired = true;
		return this.refresh();
	}

	async signOut(): Promise<void> {
		try {
			await fetch('/auth/logout', {
				method: 'POST',
				credentials: 'same-origin',
				headers: { Accept: 'application/json' }
			});
		} finally {
			this.user = null;
			this.error = false;
			this.reauthRequired = false;
			clearRepoCache();
			recents.clear();
			this.#pending = Promise.resolve({ configured: this.configured, user: null });
		}
	}
}

export const session = new SessionStore();

/**
 * GitHub OAuth Apps grant write access through `public_repo` (public repos) or
 * `repo` (all repos the user can reach). Without either, the app is read-only.
 */
export function canWriteIssues(scopes: readonly string[]): boolean {
	return scopes.includes('repo') || scopes.includes('public_repo');
}

/** Projects v2 (and therefore iteration fields) need a project read scope. */
export function canReadProjects(scopes: readonly string[]): boolean {
	return scopes.includes('read:project') || scopes.includes('project');
}
