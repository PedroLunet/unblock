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

export interface SessionFailure {
	message: string;
	/** The proxy says this token expired and a stored refresh token can renew it. */
	refreshable: boolean;
}

/**
 * Read the copy for a 401 from the GraphQL proxy. GitHub returns 401 when
 * this device's token expired or was revoked; the session on other devices is
 * independent.
 */
export async function readSessionFailure(response: Response): Promise<SessionFailure> {
	let body: { reason?: unknown; refreshable?: unknown } | null = null;
	try {
		body = await response.json<{ reason?: unknown; refreshable?: unknown } | null>();
	} catch {
		// An empty or non-JSON body still means the session was rejected.
	}
	return {
		message:
			body?.reason === 'revoked'
				? "GitHub revoked this device's authorization. Sign in again to continue."
				: 'Your GitHub session has expired. Sign in again to continue.',
		refreshable: body?.refreshable === true
	};
}

export async function sessionFailureMessage(response: Response): Promise<string> {
	return (await readSessionFailure(response)).message;
}
