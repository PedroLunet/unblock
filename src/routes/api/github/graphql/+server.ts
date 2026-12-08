import {
	clearSession,
	publicUser,
	readSessionWithSharedToken,
	readSharedGitHubToken,
	writeSession
} from '#lib/server/auth.ts';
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
	const session = await readSessionWithSharedToken(cookies);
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
		if (upstream.status === 401) {
			// KV is eventually consistent: this request may have used a token
			// that a sign-in on another device just replaced. Re-read the shared
			// copy and retry once before signing this device out.
			const shared = await readSharedGitHubToken(session.login);
			if (shared && shared.token !== session.token) {
				upstream = await postToGitHub(shared.token, body);
				if (upstream.status !== 401) {
					await writeSession(
						cookies,
						{ ...publicUser(session), scopes: shared.scopes },
						shared.token
					);
				}
			}
		}
	} catch {
		return Response.json(
			{ error: 'Could not reach GitHub' },
			{ status: 502, headers: { 'cache-control': 'no-store' } }
		);
	}

	// Only a 401 from GitHub itself invalidates the stored token. Anything else
	// (rate limits, proxy failures, network errors) keeps the session intact.
	if (upstream.status === 401) {
		clearSession(cookies);
		return Response.json(
			{
				error: 'GitHub revoked this authorization',
				reason: 'revoked'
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
