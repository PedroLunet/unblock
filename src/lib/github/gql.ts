import { resolve } from '$app/paths';
import { GithubError } from './errors';

const GITHUB_GRAPHQL_PROXY = resolve('/api/github/graphql');

interface GqlErrorLike {
	message: string;
}

interface GqlResponse<T> {
	data?: T | null;
	errors?: GqlErrorLike[];
}

// GitHub's GraphQL backend intermittently fails valid queries with an internal
// error that carries a request ID meant for GitHub support. It usually succeeds
// on a second attempt, so reads and idempotent mutations get one quiet retry.
const INTERNAL_ERROR = /Something went wrong while executing your query/i;
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 300;

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function gqlOnce<T>(query: string, variables: Record<string, unknown>): Promise<T> {
	let res: Response;
	try {
		res = await fetch(GITHUB_GRAPHQL_PROXY, {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ query, variables })
		});
	} catch (err) {
		throw new GithubError('network', `Could not reach GitHub: ${(err as Error).message}`);
	}
	if (res.status === 401) {
		throw new GithubError(
			'auth',
			'Your GitHub session has expired. Sign in again to continue.',
			401
		);
	}
	if (res.status === 403 || res.status === 429) {
		throw new GithubError(
			'rate-limit',
			'GitHub GraphQL rate limit exceeded. Try again later.',
			403
		);
	}
	if (!res.ok) {
		if (res.status >= 500) {
			throw new GithubError(
				'unavailable',
				'GitHub is having trouble right now. Try again in a moment.',
				res.status
			);
		}
		throw new GithubError(
			'unknown',
			`GitHub GraphQL error ${res.status} ${res.statusText}`,
			res.status
		);
	}
	const json: GqlResponse<T> = await res.json();
	if (json.errors?.length) {
		const message = json.errors[0].message;
		if (INTERNAL_ERROR.test(message)) {
			// Keep the request ID in the console; it means nothing to someone
			// trying to edit or move an issue.
			console.warn(`GitHub GraphQL internal error: ${message}`);
			throw new GithubError(
				'unavailable',
				'GitHub could not complete that request. This is usually temporary, so try again.',
				502
			);
		}
		const sentence = message.endsWith('.') ? message : `${message}.`;
		const permissionHint = /not accessible|permission|scope|forbidden|insufficient/i.test(message)
			? ' Your GitHub sign-in may be missing the required access for this action.'
			: '';
		throw new GithubError('unknown', `GitHub: ${sentence}${permissionHint}`);
	}
	if (json.data === undefined || json.data === null) {
		throw new GithubError('unknown', 'GitHub GraphQL returned no data.');
	}
	return json.data;
}

/** POST a GraphQL operation through the token-holding server proxy. */
export async function gql<T>(
	query: string,
	variables: Record<string, unknown>,
	options: { retry?: boolean } = {}
): Promise<T> {
	const maxAttempts = options.retry === false ? 1 : MAX_ATTEMPTS;
	for (let attempt = 1; ; attempt++) {
		try {
			return await gqlOnce<T>(query, variables);
		} catch (err) {
			const transient = err instanceof GithubError && err.kind === 'unavailable';
			if (!transient || attempt >= maxAttempts) throw err;
			await delay(RETRY_DELAY_MS);
		}
	}
}
