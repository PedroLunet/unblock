export type GithubErrorKind =
	'not-found' | 'auth' | 'rate-limit' | 'network' | 'unavailable' | 'unknown';

export class GithubError extends Error {
	readonly kind: GithubErrorKind;
	readonly status: number | null;

	constructor(kind: GithubErrorKind, message: string, status: number | null = null) {
		super(message);
		this.name = 'GithubError';
		this.kind = kind;
		this.status = status;
	}
}

/**
 * Build the copy for a 401 from the GraphQL proxy. A revoked token is not the
 * same as an expired session: GitHub can invalidate this device's token when
 * the app is authorized elsewhere, and the old "expired" wording hid that.
 */
export async function sessionFailureMessage(response: Response): Promise<string> {
	let reason: unknown;
	try {
		reason = ((await response.json()) as { reason?: unknown } | null)?.reason;
	} catch {
		// An empty or non-JSON body still means the session was rejected.
	}
	return reason === 'revoked'
		? "GitHub revoked this device's authorization. Sign in again to continue."
		: 'Your GitHub session has expired. Sign in again to continue.';
}
