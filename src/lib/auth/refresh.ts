const REFRESH_ATTEMPTS = 2;
const RETRY_DELAY_MS = 300;

let pending: Promise<boolean> | null = null;

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestRefresh(): Promise<boolean> {
	for (let attempt = 1; attempt <= REFRESH_ATTEMPTS; attempt++) {
		try {
			const response = await fetch('/auth/refresh', {
				method: 'POST',
				credentials: 'same-origin',
				headers: { Accept: 'application/json' }
			});
			if (response.ok) return true;
			// A 401 means the refresh token itself is gone or revoked; retrying
			// will not help until the user signs in again.
			if (response.status === 401 || response.status === 403) return false;
		} catch {
			// Network failure: fall through to one short retry.
		}
		if (attempt < REFRESH_ATTEMPTS) await delay(RETRY_DELAY_MS);
	}
	return false;
}

async function withRefreshLock(task: () => Promise<boolean>): Promise<boolean> {
	const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
	if (!locks) return task();
	return locks.request('unblock-session-refresh', task);
}

/**
 * Refresh the expiring GitHub access token once. Concurrent callers in this
 * tab share one request, and the Web Lock serializes tabs so only one rotates
 * the refresh token at a time (GitHub invalidates the old pair on rotation).
 */
export function refreshSessionToken(): Promise<boolean> {
	if (pending === null) {
		pending = withRefreshLock(requestRefresh).finally(() => {
			pending = null;
		});
	}
	return pending;
}
