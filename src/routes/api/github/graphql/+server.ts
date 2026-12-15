import { accessTokenExpiring, readSession, sessionNeedsRefresh } from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

const GITHUB_GRAPHQL = 'https://api.github.com/graphql';

function postToGitHub(token: string, body: string): Promise<Response> {
	return fetch(GITHUB_GRAPHQL, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
			'User-Agent': 'unblock'
		},
		body
	});
}

/**
 * Same-origin GraphQL proxy: the GitHub token stays in the encrypted session
 * cookie and is never exposed to browser JavaScript.
 */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const session = await readSession(cookies);
	if (!session) {
		return Response.json(
			{ error: 'Not signed in' },
			{ status: 401, headers: { 'cache-control': 'no-store' } }
		);
	}

	const contentType = request.headers.get('content-type') ?? '';
	if (!contentType.includes('application/json')) {
		return new Response('Expected application/json', { status: 415 });
	}

	const body = await request.text();
	let upstream: Response;
	try {
		upstream = await postToGitHub(session.token, body);
	} catch {
		return Response.json(
			{ error: 'Could not reach GitHub' },
			{ status: 502, headers: { 'cache-control': 'no-store' } }
		);
	}

	// Only a 401 from GitHub itself invalidates this device's token. Anything
	// else (rate limits, proxy failures, network errors) leaves it usable.
	if (upstream.status === 401) {
		// Do not delete the session cookie here: this response may belong to a
		// request that started before a fresh sign-in in another tab. If the
		// token simply expired and a refresh token is stored, the client
		// refreshes the cookie once and retries before showing an error. The UI
		// keeps the account and asks for an explicit reauthorization otherwise.
		const now = Date.now();
		return Response.json(
			{
				error: 'GitHub rejected this device’s authorization',
				reason: accessTokenExpiring(session, now) ? 'expired' : 'revoked',
				refreshable: sessionNeedsRefresh(session, now)
			},
			{ status: 401, headers: { 'cache-control': 'no-store' } }
		);
	}

	const text = await upstream.text();
	return new Response(text, {
		status: upstream.status,
		headers: {
			'content-type': 'application/json',
			'cache-control': 'no-store'
		}
	});
};
