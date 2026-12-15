import {
	accessTokenExpiring,
	hasUsableRefreshToken,
	readSession,
	refreshSession
} from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store' };

function failure(reason: 'signed-out' | 'reconnect'): Response {
	return Response.json({ ok: false, reason }, { status: 401, headers: NO_STORE });
}

/**
 * Rotate an expiring GitHub token. The browser serializes calls across tabs;
 * if another tab already refreshed the shared cookie, the token is no longer
 * near expiry and this is an idempotent no-op.
 */
export const POST: RequestHandler = async ({ request, url, cookies }) => {
	const origin = request.headers.get('origin');
	if (origin !== null && origin !== url.origin) {
		return new Response('Forbidden', { status: 403 });
	}

	const session = await readSession(cookies);
	if (!session) return failure('signed-out');

	const now = Date.now();
	if (!accessTokenExpiring(session, now)) {
		return Response.json({ ok: true }, { headers: NO_STORE });
	}
	if (!hasUsableRefreshToken(session, now)) return failure('reconnect');

	try {
		await refreshSession(cookies, session);
		return Response.json({ ok: true }, { headers: NO_STORE });
	} catch (error) {
		console.error('GitHub token refresh failed', error);
		// Keep the identity cookie so the UI can offer an explicit reconnect.
		return failure('reconnect');
	}
};
