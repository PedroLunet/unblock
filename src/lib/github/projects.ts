import { GithubError } from './errors';
import { gql } from './gql';
import { ISSUE_CORE, PR_CORE, mapGqlIssue, type GqlIssue } from './graphql';
import type { IssueRecord } from './types';

/**
 * GitHub Projects (v2) data.
 *
 * The dependency canvas only needs an issue's project *iterations*. The board
 * view mirrors GitHub's project page: the project's views/tabs define the
 * layout, grouping, filter and visible fields, and the items come back already
 * filtered by GitHub when the view carries a filter.
 */

export type ProjectOptionColor =
	'GRAY' | 'BLUE' | 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'PINK' | 'PURPLE';

export type ProjectFieldType =
	| 'ASSIGNEES'
	| 'CLOSED'
	| 'CREATED'
	| 'DATE'
	| 'ISSUE_TYPE'
	| 'ITERATION'
	| 'LABELS'
	| 'LINKED_PULL_REQUESTS'
	| 'MILESTONE'
	| 'MULTI_SELECT'
	| 'NUMBER'
	| 'PARENT_ISSUE'
	| 'REPOSITORY'
	| 'REVIEWERS'
	| 'SINGLE_SELECT'
	| 'SUB_ISSUES_PROGRESS'
	| 'TEXT'
	| 'TITLE'
	| 'TRACKED_BY'
	| 'TRACKS'
	| 'UPDATED';

export interface ProjectSummary {
	id: string;
	number: number;
	title: string;
	url: string;
	closed: boolean;
	updatedAt: string;
}

export interface ProjectListing {
	repositoryId: string;
	projects: ProjectSummary[];
}

export interface ProjectFieldOption {
	id: string;
	name: string;
	color: ProjectOptionColor;
	description: string;
}

export interface ProjectIterationInfo {
	id: string;
	title: string;
	startDate: string;
	duration: number;
}

/** Every project field, including built-ins and non-single-select fields. */
export interface ProjectFieldDefinition {
	id: string;
	name: string;
	dataType: ProjectFieldType;
	options: ProjectFieldOption[];
	iterations: ProjectIterationInfo[];
}

/** A single-select field, the only kind that can group board columns. */
export interface ProjectField {
	id: string;
	name: string;
	options: ProjectFieldOption[];
}

/** The selected value of one single-select field on one item. */
export interface ProjectFieldValue {
	fieldId: string;
	fieldName: string;
	optionId: string;
	optionName: string;
	optionColor: ProjectOptionColor;
}

export type ProjectDisplayKind =
	'singleSelect' | 'multiSelect' | 'iteration' | 'text' | 'number' | 'date';

/** A normalised value for table cells and card chips. */
export interface ProjectDisplayValue {
	fieldId: string;
	fieldName: string;
	kind: ProjectDisplayKind;
	option?: ProjectFieldOption;
	options?: ProjectFieldOption[];
	iteration?: ProjectIterationInfo;
	text?: string;
	number?: number;
	date?: string;
}

export type ProjectViewLayout = 'BOARD_LAYOUT' | 'TABLE_LAYOUT' | 'ROADMAP_LAYOUT';

/** One project tab from GitHub (Board, Table, Roadmap, …). */
export interface ProjectView {
	id: string;
	number: number;
	name: string;
	layout: ProjectViewLayout;
	/** GitHub's project-view filter query, passed back to `items(query:)`. */
	filter: string;
	groupByFieldId: string | null;
	groupByFieldName: string | null;
	verticalGroupByFieldId: string | null;
	/** Field IDs in the view's configured visible order. */
	visibleFieldIds: string[];
}

export type ProjectItemKind = 'issue' | 'draft' | 'pullRequest' | 'redacted';

export interface ProjectItemRecord {
	/** ProjectV2Item node ID. */
	id: string;
	kind: ProjectItemKind;
	issue: IssueRecord | null;
	draftTitle: string | null;
	draftBody: string | null;
	/** Selected single-select values, keyed by field ID. */
	fields: Record<string, ProjectFieldValue>;
	/** Every mapped field value, keyed by field ID. */
	displayValues: Record<string, ProjectDisplayValue>;
}

/** The drawer's project context for one board card. */
export interface ProjectItemContext {
	projectId: string;
	projectTitle: string;
	projectUrl: string;
	itemId: string;
	fields: ProjectField[];
	values: Record<string, ProjectFieldValue>;
}

export interface ProjectMeta {
	id: string;
	number: number;
	title: string;
	url: string;
	closed: boolean;
	/** Single-select fields used for grouping and the drawer pickers. */
	fields: ProjectField[];
	/** Every field definition, used by table/roadmap/tab columns. */
	fieldDefinitions: ProjectFieldDefinition[];
	views: ProjectView[];
	fetchedAt: string;
	fromCache: boolean;
}

export interface ProjectItems {
	items: ProjectItemRecord[];
	totalItems: number;
	skippedDrafts: number;
	skippedPullRequests: number;
	skippedRedacted: number;
	truncated: boolean;
	fetchedAt: string;
	fromCache: boolean;
	/** False when GitHub rejected the view filter and items were fetched unfiltered. */
	filterApplied: boolean;
	filterWarning: string | null;
}

export interface ProjectBoard extends ProjectMeta, ProjectItems {
	activeView: ProjectView;
}

export interface ProjectSelection {
	projectId: string;
	viewNumber: number | null;
}

const META_CACHE_PREFIX = 'unblock:project-meta:v1:';
const ITEMS_CACHE_PREFIX = 'unblock:project-items:v1:';
const PROJECT_SELECTION_PREFIX = 'unblock:project-selection:v1:';
const VIEW_ORDER_PREFIX = 'unblock:project-view-order:v1:';
const TTL_MS = 60 * 60 * 1000;
const PAGE_SIZE = 100;
const MAX_PAGES = 5;

function available(): boolean {
	return typeof localStorage !== 'undefined';
}

/** The board grouping field from the view, with Status/first-selected fallbacks. */
export function groupFieldForView(
	fields: ProjectField[],
	view: ProjectView | null
): ProjectField | null {
	const preferred = view?.groupByFieldId
		? fields.find((field) => field.id === view.groupByFieldId)
		: undefined;
	return (
		preferred ?? fields.find((field) => field.name.toLowerCase() === 'status') ?? fields[0] ?? null
	);
}

export function projectFieldById(fields: ProjectField[], fieldId: string): ProjectField | null {
	return fields.find((field) => field.id === fieldId) ?? null;
}

function displayValueForOption(
	field: ProjectField,
	option: ProjectFieldOption | null
): ProjectDisplayValue | null {
	if (!option) return null;
	return {
		fieldId: field.id,
		fieldName: field.name,
		kind: 'singleSelect',
		option
	};
}

/** A board-safe copy with one item's selected option replaced (or cleared). */
export function withItemOption(
	board: ProjectBoard,
	itemId: string,
	field: ProjectField,
	option: ProjectFieldOption | null
): ProjectBoard {
	const display = displayValueForOption(field, option);
	return {
		...board,
		items: board.items.map((item) => {
			if (item.id !== itemId) return item;
			const fields = { ...item.fields };
			const displayValues = { ...item.displayValues };
			if (option) {
				fields[field.id] = {
					fieldId: field.id,
					fieldName: field.name,
					optionId: option.id,
					optionName: option.name,
					optionColor: option.color
				};
				if (display) displayValues[field.id] = display;
			} else {
				delete fields[field.id];
				delete displayValues[field.id];
			}
			return { ...item, fields, displayValues };
		})
	};
}

/** Insert a just-created/added item, replacing any earlier row for the same issue. */
export function withProjectItem(board: ProjectBoard, item: ProjectItemRecord): ProjectBoard {
	const issueNumber = item.issue?.number;
	const items = issueNumber
		? board.items.filter((entry) => entry.issue?.number !== issueNumber)
		: board.items;
	return { ...board, items: [...items, item], totalItems: board.totalItems + 1 };
}

/** Remove an item; totalItems drops too so counts stay honest without a refetch. */
export function withoutProjectItem(board: ProjectBoard, itemId: string): ProjectBoard {
	const items = board.items.filter((item) => item.id !== itemId);
	if (items.length === board.items.length) return board;
	return { ...board, items, totalItems: Math.max(0, board.totalItems - 1) };
}

/** --- local persistence --- */

export function readProjectSelection(owner: string, repo: string): ProjectSelection | null {
	if (!available()) return null;
	const key = `${PROJECT_SELECTION_PREFIX}${owner.toLowerCase()}/${repo.toLowerCase()}`;
	const raw = localStorage.getItem(key);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as Partial<ProjectSelection>;
		if (typeof parsed.projectId !== 'string') return null;
		const viewNumber =
			typeof parsed.viewNumber === 'number' && parsed.viewNumber > 0 ? parsed.viewNumber : null;
		return { projectId: parsed.projectId, viewNumber };
	} catch {
		return null;
	}
}

export function writeProjectSelection(
	owner: string,
	repo: string,
	selection: ProjectSelection
): void {
	if (!available()) return;
	try {
		localStorage.setItem(
			`${PROJECT_SELECTION_PREFIX}${owner.toLowerCase()}/${repo.toLowerCase()}`,
			JSON.stringify(selection)
		);
	} catch {
		/* best effort */
	}
}

/**
 * Tab order is a local preference: GitHub's GraphQL API exposes view ordering
 * for reads but no mutation to change a view's position.
 */
export function readProjectViewOrder(projectId: string): number[] {
	if (!available()) return [];
	try {
		const raw = localStorage.getItem(`${VIEW_ORDER_PREFIX}${projectId}`);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0
		);
	} catch {
		return [];
	}
}

export function writeProjectViewOrder(projectId: string, order: number[]): void {
	if (!available()) return;
	try {
		localStorage.setItem(
			`${VIEW_ORDER_PREFIX}${projectId}`,
			JSON.stringify(order.filter((value) => Number.isInteger(value) && value > 0))
		);
	} catch {
		/* best effort */
	}
}

/** Apply a saved local order; views added on GitHub keep their relative position. */
export function orderProjectViews(views: ProjectView[], order: number[]): ProjectView[] {
	if (order.length === 0) return views;
	const rank = new Map(order.map((number, index) => [number, index]));
	return views.slice().sort((a, b) => {
		const aRank = rank.get(a.number);
		const bRank = rank.get(b.number);
		if (aRank !== undefined && bRank !== undefined) return aRank - bRank;
		if (aRank !== undefined) return -1;
		if (bRank !== undefined) return 1;
		return 0;
	});
}

function readMetaCache(projectId: string): ProjectMeta | null {
	if (!available()) return null;
	const key = `${META_CACHE_PREFIX}${projectId}`;
	const raw = localStorage.getItem(key);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as { storedAt: number; meta: ProjectMeta };
		if (Date.now() - parsed.storedAt > TTL_MS) {
			localStorage.removeItem(key);
			return null;
		}
		if (
			!parsed.meta ||
			!Array.isArray(parsed.meta.fields) ||
			!Array.isArray(parsed.meta.fieldDefinitions) ||
			!Array.isArray(parsed.meta.views)
		) {
			localStorage.removeItem(key);
			return null;
		}
		parsed.meta.fromCache = true;
		return parsed.meta;
	} catch {
		localStorage.removeItem(key);
		return null;
	}
}

function writeMetaCache(meta: ProjectMeta): boolean {
	if (!available()) return false;
	try {
		localStorage.setItem(
			`${META_CACHE_PREFIX}${meta.id}`,
			JSON.stringify({ storedAt: Date.now(), meta })
		);
		return true;
	} catch {
		try {
			localStorage.removeItem(`${META_CACHE_PREFIX}${meta.id}`);
		} catch {
			/* ignore */
		}
		return false;
	}
}

function itemsCacheKey(projectId: string, viewNumber: number): string {
	return `${ITEMS_CACHE_PREFIX}${projectId}:${viewNumber}`;
}

function readItemsCache(projectId: string, viewNumber: number): ProjectItems | null {
	if (!available()) return null;
	const key = itemsCacheKey(projectId, viewNumber);
	const raw = localStorage.getItem(key);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as { storedAt: number; items: ProjectItems };
		if (Date.now() - parsed.storedAt > TTL_MS) {
			localStorage.removeItem(key);
			return null;
		}
		if (!parsed.items || !Array.isArray(parsed.items.items)) {
			localStorage.removeItem(key);
			return null;
		}
		parsed.items.fromCache = true;
		return parsed.items;
	} catch {
		localStorage.removeItem(key);
		return null;
	}
}

function writeItemsCache(projectId: string, viewNumber: number, items: ProjectItems): boolean {
	if (!available()) return false;
	const key = itemsCacheKey(projectId, viewNumber);
	try {
		localStorage.setItem(key, JSON.stringify({ storedAt: Date.now(), items }));
		return true;
	} catch {
		try {
			localStorage.removeItem(key);
		} catch {
			/* ignore */
		}
		return false;
	}
}

/**
 * Persist an assembled board after a local move/addition. Meta and items are
 * cached separately so switching tabs only refetches the affected view. Other
 * views' item caches are dropped because a status change can change a filtered
 * view's membership.
 */
export function writeProjectBoardCache(board: ProjectBoard): boolean {
	const meta: ProjectMeta = {
		id: board.id,
		number: board.number,
		title: board.title,
		url: board.url,
		closed: board.closed,
		fields: board.fields,
		fieldDefinitions: board.fieldDefinitions,
		views: board.views,
		fetchedAt: board.fetchedAt,
		fromCache: board.fromCache
	};
	const items: ProjectItems = {
		items: board.items,
		totalItems: board.totalItems,
		skippedDrafts: board.skippedDrafts,
		skippedPullRequests: board.skippedPullRequests,
		skippedRedacted: board.skippedRedacted,
		truncated: board.truncated,
		fetchedAt: board.fetchedAt,
		fromCache: board.fromCache,
		filterApplied: board.filterApplied,
		filterWarning: board.filterWarning
	};
	const metaOk = writeMetaCache(meta);
	const itemsOk = writeItemsCache(board.id, board.activeView.number, items);
	if (available()) {
		const prefix = `${ITEMS_CACHE_PREFIX}${board.id}:`;
		const keep = itemsCacheKey(board.id, board.activeView.number);
		const stale: string[] = [];
		for (let i = 0; i < localStorage.length; i++) {
			const key = localStorage.key(i);
			if (key?.startsWith(prefix) && key !== keep) stale.push(key);
		}
		for (const key of stale) localStorage.removeItem(key);
	}
	return metaOk && itemsOk;
}

/**
 * Drop every cached project. Project cache keys are per-project, so there is
 * no repo key to target; refetching one board is cheaper than stale cards.
 */
export function clearProjectBoardCache(): void {
	if (!available()) return;
	const keys: string[] = [];
	for (let i = 0; i < localStorage.length; i++) {
		const key = localStorage.key(i);
		if (
			key?.startsWith(META_CACHE_PREFIX) ||
			key?.startsWith(ITEMS_CACHE_PREFIX) ||
			key?.startsWith('unblock:project:v1:')
		) {
			keys.push(key);
		}
	}
	for (const key of keys) localStorage.removeItem(key);
}

/** --- GraphQL reads --- */

interface GqlProjectSummary {
	id: string;
	number: number;
	title: string;
	url: string;
	closed: boolean;
	updatedAt: string;
}

interface RepoProjectsData {
	repository: {
		id: string;
		projectsV2: {
			totalCount: number;
			nodes: GqlProjectSummary[] | null;
		} | null;
	} | null;
}

const REPO_PROJECTS_QUERY = `
	query RepoProjects($owner: String!, $repo: String!) {
		repository(owner: $owner, name: $repo) {
			id
			projectsV2(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
				totalCount
				nodes { id number title url closed updatedAt }
			}
		}
	}
`;

function repositoryMissing(owner: string, repo: string): GithubError {
	return new GithubError(
		'not-found',
		`Repository ${owner}/${repo} not found, or your GitHub account cannot see it.`,
		404
	);
}

/** Projects linked to the repository. Requires `read:project` or `project`. */
export async function loadRepoProjects(owner: string, repo: string): Promise<ProjectListing> {
	const data = await gql<RepoProjectsData>(REPO_PROJECTS_QUERY, { owner, repo });
	if (!data.repository) throw repositoryMissing(owner, repo);
	const projects = (data.repository.projectsV2?.nodes ?? []).slice();
	projects.sort((a, b) => {
		if (a.closed !== b.closed) return a.closed ? 1 : -1;
		return b.updatedAt.localeCompare(a.updatedAt);
	});
	return { repositoryId: data.repository.id, projects };
}

interface GqlProjectFieldNode {
	__typename?: string;
	id: string;
	name: string;
	dataType: ProjectFieldType;
	options?:
		| {
				id: string;
				name: string;
				color: ProjectOptionColor;
				description: string;
		  }[]
		| null;
	multiSelectOptions?:
		| {
				id: string;
				name: string;
				color: ProjectOptionColor;
				description: string;
		  }[]
		| null;
	configuration?: {
		iterations: {
			id: string;
			title: string;
			startDate: string;
			duration: number;
		}[];
	} | null;
}

interface GqlProjectViewNode {
	id: string;
	number: number;
	name: string;
	layout: ProjectViewLayout;
	filter: string | null;
	groupByFields: { nodes: ({ id: string; name: string } | null)[] } | null;
	verticalGroupByFields: { nodes: ({ id: string; name: string } | null)[] } | null;
	configuration: {
		visibleFields: { nodes: ({ id: string } | null)[] };
	} | null;
}

interface ProjectMetaData {
	node: {
		id: string;
		number: number;
		title: string;
		url: string;
		closed: boolean;
		fields: { nodes: (GqlProjectFieldNode | null)[] } | null;
		views: { nodes: (GqlProjectViewNode | null)[] } | null;
	} | null;
}

const PROJECT_META_QUERY = `
	query ProjectMeta($projectId: ID!) {
		node(id: $projectId) {
			... on ProjectV2 {
				id number title url closed
				fields(first: 100) {
					nodes {
						__typename
						... on ProjectV2FieldCommon { id name dataType }
						... on ProjectV2SingleSelectField {
							options { id name color description }
						}
						... on ProjectV2MultiSelectField {
							multiSelectOptions { id name color description }
						}
						... on ProjectV2IterationField {
							configuration {
								iterations { id title startDate duration }
							}
						}
					}
				}
				views(first: 20) {
					nodes {
						id number name layout filter
						groupByFields(first: 1) {
							nodes { ... on ProjectV2FieldCommon { id name } }
						}
						verticalGroupByFields(first: 1) {
							nodes { ... on ProjectV2FieldCommon { id name } }
						}
						configuration {
							visibleFields(first: 100) {
								nodes { ... on ProjectV2FieldCommon { id } }
							}
						}
					}
				}
			}
		}
	}
`;

function mapFieldDefinition(node: GqlProjectFieldNode): ProjectFieldDefinition | null {
	if (!node.id || !node.name || !node.dataType) return null;
	const rawOptions = node.options ?? node.multiSelectOptions ?? [];
	return {
		id: node.id,
		name: node.name,
		dataType: node.dataType,
		options: rawOptions.map((option) => ({
			id: option.id,
			name: option.name,
			color: option.color,
			description: option.description
		})),
		iterations: (node.configuration?.iterations ?? []).map((iteration) => ({
			id: iteration.id,
			title: iteration.title,
			startDate: iteration.startDate,
			duration: iteration.duration
		}))
	};
}

function toSingleSelectField(definition: ProjectFieldDefinition): ProjectField | null {
	if (definition.dataType !== 'SINGLE_SELECT' || definition.options.length === 0) return null;
	return { id: definition.id, name: definition.name, options: definition.options };
}

function fallbackView(fields: ProjectField[], definitions: ProjectFieldDefinition[]): ProjectView {
	const status = fields.find((field) => field.name.toLowerCase() === 'status') ?? fields[0] ?? null;
	return {
		id: 'fallback-view',
		number: 0,
		name: 'Board',
		layout: 'BOARD_LAYOUT',
		filter: '',
		groupByFieldId: status?.id ?? null,
		groupByFieldName: status?.name ?? null,
		verticalGroupByFieldId: null,
		visibleFieldIds: definitions.map((definition) => definition.id).slice(0, 8)
	};
}

function mapView(node: GqlProjectViewNode): ProjectView {
	const groupBy = node.groupByFields?.nodes?.[0] ?? null;
	const vertical = node.verticalGroupByFields?.nodes?.[0] ?? null;
	return {
		id: node.id,
		number: node.number,
		name: node.name,
		layout: node.layout,
		filter: node.filter?.trim() ?? '',
		groupByFieldId: groupBy?.id ?? null,
		groupByFieldName: groupBy?.name ?? null,
		verticalGroupByFieldId: vertical?.id ?? null,
		visibleFieldIds: (node.configuration?.visibleFields.nodes ?? [])
			.map((field) => field?.id)
			.filter((id): id is string => typeof id === 'string')
	};
}

async function fetchProjectMeta(
	projectId: string,
	options: { progress?: (message: string) => void } = {}
): Promise<ProjectMeta> {
	options.progress?.('Loading project views…');
	const data = await gql<ProjectMetaData>(PROJECT_META_QUERY, { projectId });
	const node = data.node;
	if (!node) {
		throw new GithubError(
			'not-found',
			'That GitHub project is not available, or your account cannot read it.'
		);
	}
	const fieldDefinitions = (node.fields?.nodes ?? [])
		.map((field) => (field ? mapFieldDefinition(field) : null))
		.filter((field): field is ProjectFieldDefinition => field !== null);
	const fields = fieldDefinitions
		.map((definition) => toSingleSelectField(definition))
		.filter((field): field is ProjectField => field !== null);
	const views = (node.views?.nodes ?? [])
		.map((view) => (view ? mapView(view) : null))
		.filter((view): view is ProjectView => view !== null);
	const meta: ProjectMeta = {
		id: node.id,
		number: node.number,
		title: node.title,
		url: node.url,
		closed: node.closed,
		fields,
		fieldDefinitions,
		views: views.length > 0 ? views : [fallbackView(fields, fieldDefinitions)],
		fetchedAt: new Date().toISOString(),
		fromCache: false
	};
	writeMetaCache(meta);
	return meta;
}

export async function loadProjectMeta(
	projectId: string,
	options: { refresh?: boolean; progress?: (message: string) => void } = {}
): Promise<ProjectMeta> {
	if (!options.refresh) {
		const cached = readMetaCache(projectId);
		if (cached) return cached;
	}
	return fetchProjectMeta(projectId, options);
}

interface GqlFieldValue {
	__typename?: string;
	field?: { id: string; name: string } | null;
	optionId?: string | null;
	name?: string | null;
	color?: ProjectOptionColor | null;
	iterationId?: string | null;
	title?: string | null;
	startDate?: string | null;
	duration?: number | null;
	text?: string | null;
	number?: number | null;
	date?: string | null;
	options?:
		| {
				id: string;
				name: string;
				color: ProjectOptionColor;
				description?: string;
		  }[]
		| null;
	users?: { nodes: { login: string; avatarUrl: string }[] } | null;
	labels?: { nodes: { id: string; name: string; color: string }[] } | null;
	milestone?: { title: string } | null;
	repository?: { nameWithOwner: string } | null;
	pullRequests?: { nodes: { number: number }[] } | null;
}

interface GqlDraftIssue {
	__typename?: string;
	id: string;
	title: string;
	body: string;
	createdAt: string;
	updatedAt: string;
	creator: { login: string } | null;
}

interface GqlProjectItemNode {
	id: string;
	type: 'ISSUE' | 'DRAFT_ISSUE' | 'PULL_REQUEST' | 'REDACTED';
	content: (GqlIssue | GqlDraftIssue) | null;
	fieldValues: { nodes: (GqlFieldValue | null)[] } | null;
}

interface ProjectItemsData {
	node: {
		items: {
			totalCount: number;
			pageInfo: { hasNextPage: boolean; endCursor: string | null };
			nodes: (GqlProjectItemNode | null)[] | null;
		};
	} | null;
}

const PROJECT_ITEMS_QUERY = `
	query ProjectItems($projectId: ID!, $cursor: String, $query: String) {
		node(id: $projectId) {
			... on ProjectV2 {
				items(first: ${PAGE_SIZE}, after: $cursor, query: $query) {
					totalCount
					pageInfo { hasNextPage endCursor }
					nodes {
						id
						type
						content {
							__typename
							... on Issue {
								${ISSUE_CORE}
								blockedBy(first: 50) { totalCount nodes { number } }
								closedByPullRequestsReferences(includeClosedPrs: true, first: 20) {
									totalCount
									nodes { ${PR_CORE} }
								}
								projectItems(first: 20) {
									nodes {
										project { number title }
										fieldValues(first: 50) {
											nodes {
												... on ProjectV2ItemFieldIterationValue {
													iterationId title startDate duration
												}
											}
										}
									}
								}
							}
							... on DraftIssue {
								id title body createdAt updatedAt creator { login }
							}
						}
						fieldValues(first: 50) {
							nodes {
								__typename
								... on ProjectV2ItemFieldSingleSelectValue {
									optionId name color
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldIterationValue {
									iterationId title startDate duration
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldTextValue {
									text
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldNumberValue {
									number
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldDateValue {
									date
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldMultiSelectValue {
									options { id name color description }
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldUserValue {
									users(first: 10) { nodes { login avatarUrl } }
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldLabelValue {
									labels(first: 20) { nodes { id name color } }
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldMilestoneValue {
									milestone { title }
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldRepositoryValue {
									repository { nameWithOwner }
									field { ... on ProjectV2FieldCommon { id name } }
								}
								... on ProjectV2ItemFieldPullRequestValue {
									pullRequests(first: 10) { nodes { number } }
									field { ... on ProjectV2FieldCommon { id name } }
								}
							}
						}
					}
				}
			}
		}
	}
`;

function mapDisplayValues(node: GqlProjectItemNode): Record<string, ProjectDisplayValue> {
	const values: Record<string, ProjectDisplayValue> = {};
	for (const value of node.fieldValues?.nodes ?? []) {
		if (!value?.field?.id || !value.field.name) continue;
		const fieldId = value.field.id;
		const fieldName = value.field.name;
		switch (value.__typename) {
			case 'ProjectV2ItemFieldSingleSelectValue': {
				if (!value.optionId || !value.name) break;
				const option: ProjectFieldOption = {
					id: value.optionId,
					name: value.name,
					color: value.color ?? 'GRAY',
					description: ''
				};
				values[fieldId] = { fieldId, fieldName, kind: 'singleSelect', option };
				break;
			}
			case 'ProjectV2ItemFieldMultiSelectValue': {
				const options = (value.options ?? []).map((option) => ({
					id: option.id,
					name: option.name,
					color: option.color,
					description: option.description ?? ''
				}));
				if (options.length > 0) {
					values[fieldId] = { fieldId, fieldName, kind: 'multiSelect', options };
				}
				break;
			}
			case 'ProjectV2ItemFieldIterationValue': {
				if (
					!value.iterationId ||
					!value.title ||
					!value.startDate ||
					typeof value.duration !== 'number'
				) {
					break;
				}
				values[fieldId] = {
					fieldId,
					fieldName,
					kind: 'iteration',
					iteration: {
						id: value.iterationId,
						title: value.title,
						startDate: value.startDate,
						duration: value.duration
					}
				};
				break;
			}
			case 'ProjectV2ItemFieldTextValue': {
				if (value.text == null) break;
				values[fieldId] = { fieldId, fieldName, kind: 'text', text: value.text };
				break;
			}
			case 'ProjectV2ItemFieldNumberValue': {
				if (value.number == null) break;
				values[fieldId] = { fieldId, fieldName, kind: 'number', number: value.number };
				break;
			}
			case 'ProjectV2ItemFieldDateValue': {
				if (!value.date) break;
				values[fieldId] = { fieldId, fieldName, kind: 'date', date: value.date };
				break;
			}
			case 'ProjectV2ItemFieldUserValue': {
				const users = value.users?.nodes ?? [];
				if (users.length === 0) break;
				values[fieldId] = {
					fieldId,
					fieldName,
					kind: 'text',
					text: users.map((user) => `@${user.login}`).join(', ')
				};
				break;
			}
			case 'ProjectV2ItemFieldLabelValue': {
				const labels = value.labels?.nodes ?? [];
				if (labels.length === 0) break;
				values[fieldId] = {
					fieldId,
					fieldName,
					kind: 'text',
					text: labels.map((label) => label.name).join(', ')
				};
				break;
			}
			case 'ProjectV2ItemFieldMilestoneValue': {
				if (!value.milestone) break;
				values[fieldId] = {
					fieldId,
					fieldName,
					kind: 'text',
					text: value.milestone.title
				};
				break;
			}
			case 'ProjectV2ItemFieldRepositoryValue': {
				if (!value.repository) break;
				values[fieldId] = {
					fieldId,
					fieldName,
					kind: 'text',
					text: value.repository.nameWithOwner
				};
				break;
			}
			case 'ProjectV2ItemFieldPullRequestValue': {
				const prs = value.pullRequests?.nodes ?? [];
				if (prs.length === 0) break;
				values[fieldId] = {
					fieldId,
					fieldName,
					kind: 'text',
					text: prs.map((pr) => `#${pr.number}`).join(', ')
				};
				break;
			}
		}
	}
	return values;
}

function singleSelectFromDisplay(
	values: Record<string, ProjectDisplayValue>
): Record<string, ProjectFieldValue> {
	const fields: Record<string, ProjectFieldValue> = {};
	for (const [fieldId, value] of Object.entries(values)) {
		if (value.kind === 'singleSelect' && value.option) {
			fields[fieldId] = {
				fieldId,
				fieldName: value.fieldName,
				optionId: value.option.id,
				optionName: value.option.name,
				optionColor: value.option.color
			};
		}
	}
	return fields;
}

function filterWarningFor(view: ProjectView): string | null {
	if (!view.filter) return null;
	return `GitHub could not apply the “${view.name}” view filter, so the view is showing all items.`;
}

async function fetchItems(
	projectId: string,
	owner: string,
	repo: string,
	view: ProjectView,
	filter: string | null,
	progress?: (message: string) => void
): Promise<Omit<ProjectItems, 'filterApplied' | 'filterWarning'>> {
	const items: ProjectItemRecord[] = [];
	let totalItems = 0;
	let skippedDrafts = 0;
	let skippedPullRequests = 0;
	let skippedRedacted = 0;
	let cursor: string | null = null;
	let truncated = false;

	for (let page = 1; page <= MAX_PAGES; page++) {
		progress?.(
			page === 1
				? 'Loading project items…'
				: `Loading project items (${items.length}/${totalItems})…`
		);
		const result: ProjectItemsData = await gql<ProjectItemsData>(PROJECT_ITEMS_QUERY, {
			projectId,
			cursor,
			query: filter
		});
		const node = result.node;
		if (!node) {
			throw new GithubError(
				'not-found',
				'That GitHub project is not available, or your account cannot read it.'
			);
		}
		totalItems = node.items.totalCount;
		for (const item of node.items.nodes ?? []) {
			if (!item) continue;
			if (item.type === 'DRAFT_ISSUE') {
				skippedDrafts += 1;
				continue;
			}
			if (item.type === 'PULL_REQUEST') {
				skippedPullRequests += 1;
				continue;
			}
			if (item.type === 'REDACTED') {
				skippedRedacted += 1;
				continue;
			}
			if (item.type !== 'ISSUE') continue;
			const content = item.content as (GqlIssue & { __typename?: string }) | null;
			if (content?.__typename !== 'Issue') continue;
			const displayValues = mapDisplayValues(item);
			items.push({
				id: item.id,
				kind: 'issue',
				issue: mapGqlIssue(content, true, owner, repo),
				draftTitle: null,
				draftBody: null,
				fields: singleSelectFromDisplay(displayValues),
				displayValues
			});
		}
		if (!node.items.pageInfo.hasNextPage) break;
		cursor = node.items.pageInfo.endCursor;
		truncated = page === MAX_PAGES;
	}

	const loaded = items.length + skippedDrafts + skippedPullRequests + skippedRedacted;
	if (loaded < totalItems && !truncated) truncated = true;
	return {
		items,
		totalItems,
		skippedDrafts,
		skippedPullRequests,
		skippedRedacted,
		truncated,
		fetchedAt: new Date().toISOString(),
		fromCache: false
	};
}

export async function loadProjectItems(
	projectId: string,
	owner: string,
	repo: string,
	view: ProjectView,
	options: { refresh?: boolean; progress?: (message: string) => void } = {}
): Promise<ProjectItems> {
	if (!options.refresh) {
		const cached = readItemsCache(projectId, view.number);
		if (cached) return cached;
	}
	try {
		const result = await fetchItems(
			projectId,
			owner,
			repo,
			view,
			view.filter || null,
			options.progress
		);
		const items: ProjectItems = {
			...result,
			filterApplied: true,
			filterWarning: null
		};
		writeItemsCache(projectId, view.number, items);
		return items;
	} catch (err) {
		const filterRejected =
			err instanceof GithubError &&
			err.kind === 'unknown' &&
			/filter|query|argument|invalid|syntax|parse/i.test(err.message);
		if (!view.filter || !filterRejected) throw err;
		// Some project filter queries are rejected by the items(query:) argument.
		// Keep the project usable and say exactly what was skipped.
		const fallback = await fetchItems(projectId, owner, repo, view, null, options.progress);
		const items: ProjectItems = {
			...fallback,
			filterApplied: false,
			filterWarning: filterWarningFor(view)
		};
		writeItemsCache(projectId, view.number, items);
		return items;
	}
}

export async function loadProjectBoard(
	projectId: string,
	owner: string,
	repo: string,
	options: {
		viewNumber?: number | null;
		refresh?: boolean;
		progress?: (message: string) => void;
	} = {}
): Promise<ProjectBoard> {
	const meta = await loadProjectMeta(projectId, {
		refresh: options.refresh,
		progress: options.progress
	});
	const activeView =
		meta.views.find((view) => view.number === options.viewNumber) ??
		meta.views[0] ??
		fallbackView(meta.fields, meta.fieldDefinitions);
	const items = await loadProjectItems(projectId, owner, repo, activeView, {
		refresh: options.refresh,
		progress: options.progress
	});
	return { ...meta, ...items, activeView };
}

/** --- GraphQL writes --- */

interface AddItemData {
	addProjectV2ItemById: { item: { id: string } | null } | null;
}

/** Add an existing issue to a project; returns the new ProjectV2Item ID. */
export async function addIssueToProject(projectId: string, issueId: string): Promise<string> {
	const data = await gql<AddItemData>(
		`mutation AddProjectItem($projectId: ID!, $contentId: ID!) {
			addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
				item { id }
			}
		}`,
		{ projectId, contentId: issueId },
		// Retrying an add could create a second project item.
		{ retry: false }
	);
	const itemId = data.addProjectV2ItemById?.item?.id;
	if (!itemId) {
		throw new GithubError('unknown', 'GitHub did not return the new project item.');
	}
	return itemId;
}

/** Set a single-select field value (move a card between columns). */
export async function setProjectItemOption(
	projectId: string,
	itemId: string,
	fieldId: string,
	optionId: string
): Promise<void> {
	await gql(
		`mutation SetProjectItemOption(
			$projectId: ID!
			$itemId: ID!
			$fieldId: ID!
			$optionId: String!
		) {
			updateProjectV2ItemFieldValue(input: {
				projectId: $projectId
				itemId: $itemId
				fieldId: $fieldId
				value: { singleSelectOptionId: $optionId }
			}) {
				projectV2Item { id }
			}
		}`,
		{ projectId, itemId, fieldId, optionId }
	);
}

/** Clear a single-select field value (the "No status" column). */
export async function clearProjectItemOption(
	projectId: string,
	itemId: string,
	fieldId: string
): Promise<void> {
	await gql(
		`mutation ClearProjectItemOption($projectId: ID!, $itemId: ID!, $fieldId: ID!) {
			clearProjectV2ItemFieldValue(input: {
				projectId: $projectId
				itemId: $itemId
				fieldId: $fieldId
			}) {
				projectV2Item { id }
			}
		}`,
		{ projectId, itemId, fieldId }
	);
}

/** Remove an issue from a project (does not delete the issue). */
export async function removeProjectItem(projectId: string, itemId: string): Promise<void> {
	await gql(
		`mutation RemoveProjectItem($projectId: ID!, $itemId: ID!) {
			deleteProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) {
				deletedItemId
			}
		}`,
		{ projectId, itemId },
		// A retried delete would report "not found" after the first one worked.
		{ retry: false }
	);
}

interface CreateIssueData {
	createIssue: {
		issue: (GqlIssue & { __typename?: string }) | null;
	} | null;
}

export interface CreatedProjectIssue {
	issue: IssueRecord;
	itemId: string;
}

/**
 * Create a real issue, add it to the project and set its column. If the issue
 * is created but the board write fails, say so instead of claiming nothing
 * happened.
 */
export async function createIssueInProject(input: {
	repositoryId: string;
	projectId: string;
	owner: string;
	repo: string;
	title: string;
	body: string;
	fieldId: string | null;
	optionId: string | null;
}): Promise<CreatedProjectIssue> {
	const data = await gql<CreateIssueData>(
		`mutation CreateProjectIssue($input: CreateIssueInput!) {
			createIssue(input: $input) {
				issue { ${ISSUE_CORE} }
			}
		}`,
		{
			input: {
				repositoryId: input.repositoryId,
				title: input.title,
				body: input.body.trim() ? input.body : null
			}
		},
		// Creating an issue twice on a retry is worse than surfacing the error.
		{ retry: false }
	);
	const node = data.createIssue?.issue;
	if (!node) {
		throw new GithubError('unknown', 'GitHub did not return the new issue.');
	}
	const issue = mapGqlIssue(node, true, input.owner, input.repo);
	issue.prScan = 'none';

	let itemId: string;
	try {
		itemId = await addIssueToProject(input.projectId, issue.id);
	} catch (err) {
		const reason = err instanceof GithubError ? err.message : 'GitHub rejected the request.';
		throw new GithubError(
			'unknown',
			`Issue #${issue.number} was created, but adding it to the project failed. ${reason}`
		);
	}

	if (input.optionId && input.fieldId) {
		try {
			await setProjectItemOption(input.projectId, itemId, input.fieldId, input.optionId);
		} catch (err) {
			const reason = err instanceof GithubError ? err.message : 'GitHub rejected the request.';
			throw new GithubError(
				'unknown',
				`Issue #${issue.number} was created and added to the board, but its column could not be set. ${reason}`
			);
		}
	}

	return { issue, itemId };
}
