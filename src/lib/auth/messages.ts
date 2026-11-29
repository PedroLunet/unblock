/** One wording for every place that reports a failed GitHub authorization. */
export function authFailureMessage(reason: string | null | undefined): string {
	switch (reason) {
		case 'access_denied':
			return 'GitHub sign-in was cancelled.';
		case 'invalid_state':
			return 'GitHub sign-in expired. Try again.';
		case 'exchange_failed':
			return 'GitHub could not complete sign-in. Try again.';
		default:
			return 'GitHub sign-in didn’t complete. Try again.';
	}
}
