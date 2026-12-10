/** One `assigned`/`unassigned` event from an issue's timeline. */
export interface AssignmentEvent {
	kind: 'assigned' | 'unassigned';
	login: string;
	/** ISO timestamp of when the event happened. */
	at: string;
}

/**
 * Start of the issue's current assignment: the earliest still-active
 * assignment among the people assigned now.
 *
 * GitHub has no `assignedAt` scalar; the assignment start has to be derived
 * from timeline events. Returns null when nobody is assigned, or when the
 * fetched event window does not contain the start of every current
 * assignment (an old assignee next to a recent one). Returning null is
 * deliberate: the known events would otherwise understate the age.
 */
export function assignmentStart(
	events: readonly AssignmentEvent[],
	currentAssignees: readonly string[]
): string | null {
	if (currentAssignees.length === 0) return null;

	const current = new Set(currentAssignees);
	const starts = new Map<string, string>();
	const ordered = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	for (const event of ordered) {
		if (!current.has(event.login)) continue;
		if (event.kind === 'assigned') starts.set(event.login, event.at);
		else starts.delete(event.login);
	}

	let earliest: string | null = null;
	for (const login of current) {
		const at = starts.get(login);
		if (!at) return null;
		if (earliest === null || at < earliest) earliest = at;
	}
	return earliest;
}

const DAY_MS = 86_400_000;

/** Whole days since the current assignment started. */
export function assignmentAgeDays(assignedAt: string, now = Date.now()): number {
	const started = Date.parse(assignedAt);
	if (!Number.isFinite(started)) return 0;
	return Math.max(0, Math.floor((now - started) / DAY_MS));
}

/** Compact card label: "today" or "12d". */
export function assignmentAgeLabel(assignedAt: string, now = Date.now()): string {
	const days = assignmentAgeDays(assignedAt, now);
	return days === 0 ? 'today' : `${days}d`;
}

/** Full sentence for tooltips and screen readers. */
export function assignmentAgeTitle(assignedAt: string, now = Date.now()): string {
	const days = assignmentAgeDays(assignedAt, now);
	if (days === 0) return 'Assigned today';
	if (days === 1) return 'Assigned 1 day ago';
	return `Assigned ${days} days ago`;
}
