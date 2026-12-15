import { GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, SESSION_SECRET } from '$app/env/private';
import type { Cookies } from '@sveltejs/kit';

export const SESSION_COOKIE = 'unblock_session';
export const OAUTH_STATE_COOKIE = 'unblock_oauth';
/**
 * Browsers cap persistent cookies at 400 days, so this is as long as a
 * "stay signed in" promise can realistically last. The cookie is written on
 * sign-in and when an expiring GitHub token is refreshed, always preserving
 * the original issuedAt so the 400-day cap is absolute.
 */
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 400;
/**
 * Refresh a little before GitHub's eight-hour access-token expiry so a request
 * already in flight does not race the expiry boundary.
 */
const ACCESS_TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;
/**
 * Bumped when the cookie lifetime changes. Older cookies are reissued once
 * so existing sessions pick up the longer expiry without a new sign-in.
 */
const SESSION_VERSION = 2;
const OAUTH_STATE_MAX_AGE_SECONDS = 60 * 10;
/**
 * Keep a few pending authorization attempts so signing in from a second tab
 * does not invalidate the first tab's callback.
 */
const MAX_PENDING_OAUTH_STATES = 5;
const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_API_USER_URL = 'https://api.github.com/user';
const GITHUB_API_VERSION = '2022-11-28';

export interface SessionUser {
	login: string;
	name: string | null;
	avatarUrl: string;
	scopes: string[];
}

export interface Session extends SessionUser {
	token: string;
	issuedAt: number;
	version?: number;
	/** Present when the OAuth App issues expiring user access tokens. */
	refreshToken?: string;
	/** Epoch ms when `token` expires; absent for non-expiring tokens. */
	tokenExpiresAt?: number;
	/** Epoch ms when `refreshToken` expires; absent when GitHub did not say. */
	refreshTokenExpiresAt?: number;
}

export interface OAuthState {
	state: string;
	next: string;
	privateRepos: boolean;
	/** Ask for `public_repo`/`repo` so the app can edit issues. */
	write: boolean;
	/** Ask for `read:project` so iteration fields can be read. */
	projects: boolean;
}

interface PendingOAuthState extends OAuthState {
	createdAt: number;
}

export interface OAuthToken {
	token: string;
	scopes: string[];
	refreshToken?: string;
	tokenExpiresAt?: number;
	refreshTokenExpiresAt?: number;
}

interface AuthConfig {
	clientId: string;
	clientSecret: string;
	sessionSecret: string;
}

function authConfig(): AuthConfig | null {
	if (!GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET || !SESSION_SECRET) return null;
	return {
		clientId: GITHUB_CLIENT_ID,
		clientSecret: GITHUB_CLIENT_SECRET,
		sessionSecret: SESSION_SECRET
	};
}

export function authConfigured(): boolean {
	return authConfig() !== null;
}

/** Only allow same-origin, absolute paths as post-auth destinations. */
export function safeNext(value: string | null | undefined): string {
	if (!value) return '/';
	const next = value.trim();
	if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
	if (next.length > 512) return '/';
	for (const char of next) {
		const code = char.charCodeAt(0);
		if (code < 0x20 || code === 0x7f) return '/';
	}
	return next;
}

/** Add a sign-in result to a destination without losing its query or hash. */
export function authErrorLocation(next: string, reason: string): string {
	const url = new URL(safeNext(next), 'https://unblock.invalid');
	url.searchParams.set('auth', 'error');
	url.searchParams.set('reason', reason);
	return url.pathname + url.search + url.hash;
}

/** A plain 302 avoids any ambiguity between internal and external redirects. */
export function redirectResponse(location: string, status = 302): Response {
	return new Response(null, {
		status,
		headers: { location, 'cache-control': 'no-store' }
	});
}

/** --- session cookie (encrypted so the token is not readable by the browser) --- */

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
	const padded = value.replace(/-/g, '+').replace(/_/g, '/');
	const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

async function encryptionKey(secret: string): Promise<CryptoKey> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
	return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function sealSession(session: Session, secret: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const key = await encryptionKey(secret);
	const encrypted = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		key,
		new TextEncoder().encode(JSON.stringify(session))
	);
	return `v1.${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(encrypted))}`;
}

function isSession(value: unknown): value is Session {
	if (typeof value !== 'object' || value === null) return false;
	const session = value as Partial<Session>;
	return (
		typeof session.token === 'string' &&
		session.token.length > 0 &&
		typeof session.login === 'string' &&
		session.login.length > 0 &&
		typeof session.avatarUrl === 'string' &&
		typeof session.issuedAt === 'number' &&
		(session.version === undefined || typeof session.version === 'number') &&
		(session.refreshToken === undefined || typeof session.refreshToken === 'string') &&
		(session.tokenExpiresAt === undefined || typeof session.tokenExpiresAt === 'number') &&
		(session.refreshTokenExpiresAt === undefined ||
			typeof session.refreshTokenExpiresAt === 'number') &&
		Array.isArray(session.scopes) &&
		session.scopes.every((scope) => typeof scope === 'string')
	);
}

async function openSession(value: string, secret: string): Promise<Session | null> {
	try {
		const [version, iv, encrypted] = value.split('.');
		if (version !== 'v1' || !iv || !encrypted) return null;
		const key = await encryptionKey(secret);
		const decrypted = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: base64UrlDecode(iv) },
			key,
			base64UrlDecode(encrypted)
		);
		const parsed: unknown = JSON.parse(new TextDecoder().decode(decrypted));
		if (!isSession(parsed)) return null;
		return parsed;
	} catch {
		return null;
	}
}

async function setSessionCookie(cookies: Cookies, session: Session, secret: string): Promise<void> {
	const value = await sealSession(session, secret);
	const remainingMs = session.issuedAt + SESSION_MAX_AGE_SECONDS * 1000 - Date.now();
	const maxAge = Math.max(1, Math.min(SESSION_MAX_AGE_SECONDS, Math.ceil(remainingMs / 1000)));
	cookies.set(SESSION_COOKIE, value, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		maxAge
	});
}

export async function readSession(cookies: Cookies): Promise<Session | null> {
	const config = authConfig();
	if (!config) return null;
	const raw = cookies.get(SESSION_COOKIE);
	if (!raw) return null;
	const session = await openSession(raw, config.sessionSecret);
	if (!session) return null;
	const age = Date.now() - session.issuedAt;
	if (age > SESSION_MAX_AGE_SECONDS * 1000) return null;
	if (session.version !== SESSION_VERSION) {
		// One-time upgrade of a session created before the lifetime changed.
		// Keeping issuedAt means the age check still uses the original sign-in.
		const upgraded: Session = { ...session, version: SESSION_VERSION };
		await setSessionCookie(cookies, upgraded, config.sessionSecret);
		return upgraded;
	}
	// Other than that migration, reading never rewrites the cookie: a response
	// that started before a sign-in must not overwrite the fresh session
	// cookie of another tab.
	return session;
}

export function hasUsableRefreshToken(session: Session, now = Date.now()): boolean {
	if (!session.refreshToken) return false;
	return session.refreshTokenExpiresAt === undefined || session.refreshTokenExpiresAt > now;
}

/** True when the access token is expired or close enough to refresh first. */
export function accessTokenExpiring(session: Session, now = Date.now()): boolean {
	return (
		session.tokenExpiresAt !== undefined &&
		session.tokenExpiresAt - now <= ACCESS_TOKEN_REFRESH_SKEW_MS
	);
}

export function sessionNeedsRefresh(session: Session, now = Date.now()): boolean {
	return accessTokenExpiring(session, now) && hasUsableRefreshToken(session, now);
}

export async function writeSession(
	cookies: Cookies,
	user: SessionUser,
	token: OAuthToken
): Promise<void> {
	const config = authConfig();
	if (!config) throw new Error('GitHub sign-in is not configured');
	const session: Session = {
		...user,
		token: token.token,
		issuedAt: Date.now(),
		version: SESSION_VERSION,
		refreshToken: token.refreshToken,
		tokenExpiresAt: token.tokenExpiresAt,
		refreshTokenExpiresAt: token.refreshTokenExpiresAt
	};
	await setSessionCookie(cookies, session, config.sessionSecret);
}

/**
 * Rotate an expiring GitHub token using the refresh token in the cookie.
 * GitHub invalidates both the old refresh token and the old access token once
 * this succeeds, so the sealed session cookie must be rewritten with the new
 * pair (while keeping the original identity and issuedAt).
 */
export async function refreshSession(cookies: Cookies, session: Session): Promise<Session> {
	const config = authConfig();
	if (!config) throw new Error('GitHub sign-in is not configured');
	if (!session.refreshToken) throw new Error('Session has no refresh token');
	const refreshed = await refreshOAuthToken(session.refreshToken);
	const updated: Session = {
		...session,
		token: refreshed.token,
		refreshToken: refreshed.refreshToken,
		tokenExpiresAt: refreshed.tokenExpiresAt,
		refreshTokenExpiresAt: refreshed.refreshTokenExpiresAt
	};
	await setSessionCookie(cookies, updated, config.sessionSecret);
	return updated;
}

export function clearSession(cookies: Cookies): void {
	cookies.delete(SESSION_COOKIE, { path: '/' });
	// Also cancel any authorization that was started but not completed.
	cookies.delete(OAUTH_STATE_COOKIE, { path: '/auth/github' });
}

export function publicUser(session: Session): SessionUser {
	return {
		login: session.login,
		name: session.name,
		avatarUrl: session.avatarUrl,
		scopes: session.scopes
	};
}

/** --- OAuth state cookie --- */

function isPendingOAuthState(value: unknown): value is PendingOAuthState {
	if (typeof value !== 'object' || value === null) return false;
	const entry = value as Partial<PendingOAuthState>;
	return (
		typeof entry.state === 'string' &&
		entry.state.length > 0 &&
		typeof entry.next === 'string' &&
		typeof entry.privateRepos === 'boolean' &&
		typeof entry.createdAt === 'number'
	);
}

function readPendingOAuthStates(cookies: Cookies): PendingOAuthState[] {
	const raw = cookies.get(OAUTH_STATE_COOKIE);
	if (!raw) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const cutoff = Date.now() - OAUTH_STATE_MAX_AGE_SECONDS * 1000;
		return parsed.filter(isPendingOAuthState).filter((entry) => entry.createdAt >= cutoff);
	} catch {
		return [];
	}
}

function writePendingOAuthStates(cookies: Cookies, states: PendingOAuthState[]): void {
	if (states.length === 0) {
		cookies.delete(OAUTH_STATE_COOKIE, { path: '/auth/github' });
		return;
	}
	cookies.set(OAUTH_STATE_COOKIE, JSON.stringify(states), {
		path: '/auth/github',
		httpOnly: true,
		sameSite: 'lax',
		maxAge: OAUTH_STATE_MAX_AGE_SECONDS
	});
}

/**
 * Record a pending authorization. Keeping the last few entries lets another
 * tab start a sign-in without making this tab's callback fail.
 */
export function writeOAuthState(cookies: Cookies, value: OAuthState): void {
	const pending = readPendingOAuthStates(cookies).filter((entry) => entry.state !== value.state);
	pending.push({ ...value, createdAt: Date.now() });
	writePendingOAuthStates(cookies, pending.slice(-MAX_PENDING_OAUTH_STATES));
}

export function readOAuthState(cookies: Cookies, state: string | null): OAuthState | null {
	if (!state) return null;
	const match = readPendingOAuthStates(cookies).find((entry) => entry.state === state);
	if (!match) return null;
	return {
		state: match.state,
		next: safeNext(match.next),
		privateRepos: match.privateRepos,
		write: match.write === true,
		projects: match.projects === true
	};
}

/** Remove only the completed attempt so other tabs keep their pending state. */
export function clearOAuthState(cookies: Cookies, state: string): void {
	const pending = readPendingOAuthStates(cookies).filter((entry) => entry.state !== state);
	writePendingOAuthStates(cookies, pending);
}

/** --- GitHub OAuth calls --- */

export interface OAuthAuthorizeOptions {
	privateRepos: boolean;
	/** Request write access so the board can edit issues. */
	write: boolean;
	/** Request read access to Projects v2 iteration fields. */
	projects: boolean;
}

/**
 * Private repos need the broad `repo` scope (GitHub OAuth Apps have no
 * read-only private scope), which also allows writes. Public-only editing
 * needs `public_repo`; plain reads request no scopes at all. Project
 * iterations are independent and need `read:project`.
 */
export function oauthScopes(options: OAuthAuthorizeOptions): string[] {
	const scopes: string[] = [];
	if (options.privateRepos) scopes.push('repo');
	else if (options.write) scopes.push('public_repo');
	if (options.projects) scopes.push('read:project');
	return scopes;
}

/** Whether the granted scopes already cover `scope`, including broader ones. */
export function hasScope(granted: ReadonlySet<string>, scope: string): boolean {
	if (scope === 'public_repo') return granted.has('public_repo') || granted.has('repo');
	if (scope === 'read:project') return granted.has('read:project') || granted.has('project');
	return granted.has(scope);
}

export function oauthAuthorizeUrl(
	origin: string,
	state: string,
	options: OAuthAuthorizeOptions
): string {
	const config = authConfig();
	if (!config) throw new Error('GitHub sign-in is not configured');
	const url = new URL(GITHUB_AUTHORIZE_URL);
	url.searchParams.set('client_id', config.clientId);
	url.searchParams.set('redirect_uri', `${origin}/auth/github/callback`);
	url.searchParams.set('state', state);
	url.searchParams.set('allow_signup', 'true');
	const scopes = oauthScopes(options);
	if (scopes.length > 0) url.searchParams.set('scope', scopes.join(' '));
	return url.toString();
}

interface OAuthTokenPayload {
	access_token?: string;
	refresh_token?: string;
	expires_in?: number | string;
	refresh_token_expires_in?: number | string;
	scope?: string;
	error?: string;
	error_description?: string;
}

function expiryFromSeconds(value: unknown, now: number): number | undefined {
	const seconds = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
	return now + seconds * 1000;
}

async function requestOAuthToken(
	body: URLSearchParams,
	action: 'exchange' | 'refresh'
): Promise<OAuthToken> {
	const response = await fetch(GITHUB_TOKEN_URL, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/x-www-form-urlencoded'
		},
		body
	});
	if (!response.ok) {
		throw new Error(`GitHub token ${action} failed (${response.status})`);
	}
	const payload = await response.json<OAuthTokenPayload>();
	if (!payload.access_token) {
		throw new Error(payload.error_description ?? payload.error ?? 'No access token returned');
	}
	const now = Date.now();
	return {
		token: payload.access_token,
		scopes: payload.scope ? payload.scope.split(/[,\s]+/).filter(Boolean) : [],
		refreshToken:
			typeof payload.refresh_token === 'string' && payload.refresh_token.length > 0
				? payload.refresh_token
				: undefined,
		tokenExpiresAt: expiryFromSeconds(payload.expires_in, now),
		refreshTokenExpiresAt: expiryFromSeconds(payload.refresh_token_expires_in, now)
	};
}

export async function exchangeCode(code: string, redirectUri: string): Promise<OAuthToken> {
	const config = authConfig();
	if (!config) throw new Error('GitHub sign-in is not configured');
	return requestOAuthToken(
		new URLSearchParams({
			client_id: config.clientId,
			client_secret: config.clientSecret,
			code,
			redirect_uri: redirectUri
		}),
		'exchange'
	);
}

async function refreshOAuthToken(refreshToken: string): Promise<OAuthToken> {
	const config = authConfig();
	if (!config) throw new Error('GitHub sign-in is not configured');
	return requestOAuthToken(
		new URLSearchParams({
			client_id: config.clientId,
			client_secret: config.clientSecret,
			grant_type: 'refresh_token',
			refresh_token: refreshToken
		}),
		'refresh'
	);
}

export interface GitHubProfile {
	login: string;
	name: string | null;
	avatarUrl: string;
	/** Authoritative scopes from `X-OAuth-Scopes`; null when GitHub omitted the header. */
	scopes: string[] | null;
}

export async function fetchGitHubUser(token: string): Promise<GitHubProfile> {
	const response = await fetch(GITHUB_API_USER_URL, {
		headers: {
			Accept: 'application/vnd.github+json',
			Authorization: `Bearer ${token}`,
			'User-Agent': 'unblock',
			'X-GitHub-Api-Version': GITHUB_API_VERSION
		}
	});
	if (!response.ok) {
		throw new Error(`GitHub user lookup failed (${response.status})`);
	}
	const payload = await response.json<{
		login?: string;
		name?: string | null;
		avatar_url?: string;
	}>();
	if (!payload.login) throw new Error('GitHub user lookup returned no login');
	// The token exchange omits `scope` when GitHub reuses an existing token, so
	// read the granted scopes from the authenticated request instead.
	const scopeHeader = response.headers.get('x-oauth-scopes');
	return {
		login: payload.login,
		name: payload.name ?? null,
		avatarUrl: payload.avatar_url ?? '',
		scopes: scopeHeader === null ? null : scopeHeader.split(/[,\s]+/).filter(Boolean)
	};
}
