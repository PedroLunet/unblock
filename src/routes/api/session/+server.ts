import { authConfigured, publicUser, readSessionWithSharedToken } from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ cookies }) => {
	const session = await readSessionWithSharedToken(cookies);
	return Response.json(
		{
			configured: authConfigured(),
			user: session ? publicUser(session) : null
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
};
