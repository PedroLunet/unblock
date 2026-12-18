import { GithubError } from './errors';
import { gql } from './gql';

/**
 * GitHub Projects (v2) controls for the issue drawer.
 *
 * unblock does not mirror GitHub's project boards. The drawer reads the
 * repository's linked projects, the issue's project item and its single-select
 * fields, and writes field values or project membership through GitHub's own
 * mutations.
 */

export type ProjectOptionColor =
	'GRAY' | 'BLUE' | 'GREEN' | 'YELLOW' | 'ORANGE' | 'RED' | 'PINK' | 'PURPLE';

export interface ProjectFieldOption {
	id: string;
	name: string;
	color: ProjectOptionColor;
	description: string;
}

export interface ProjectField {
	id: string;
	name: string;
	options: ProjectFieldOption[];
}

export interface ProjectFieldValue {
	fieldId: string;
	fieldName: string;
	optionId: string;
	optionName: string;
	optionColor: ProjectOptionColor;
}

export interface ProjectSummary {
	id: string;
	number: number;
	title: string;
	url: string;
	closed: boolean;
	updatedAt: string;
}

/** The drawer's project context for one issue. */
export interface ProjectItemContext {
	projectId: string;
	projectTitle: string;
	projectUrl: string;
	itemId: string;
	fields: ProjectField[];
	values: Record<string, ProjectFieldValue>;
}

/** Linked projects plus the issue's current project item, if it has one. */
export interface IssueProjectState {
	projects: ProjectSummary[];
	current: ProjectItemContext | null;
}

interface GqlIssueProjectData {
	repository: {
		projectsV2: {
			nodes: (ProjectSummary | null)[] | null;
		} | null;
		issue: {
			projectItems: {
				nodes: ({
					id: string;
					project: {
						id: string;
						title: string;
						url: string;
						fields: { nodes: ({ id?: string; name?: string; options?: unknown } | null)[] } | null;
					} | null;
					fieldValues: {
						nodes: ({
							__typename?: string;
							optionId?: string | null;
							name?: string | null;
							color?: ProjectOptionColor | null;
							field?: { id: string; name: string } | null;
						} | null)[];
					} | null;
				} | null)[];
			} | null;
		} | null;
	} | null;
}

const ISSUE_PROJECT_QUERY = `
	query IssueProject($owner: String!, $repo: String!, $number: Int!) {
		repository(owner: $owner, name: $repo) {
			projectsV2(first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) {
				nodes { id number title url closed updatedAt }
			}
			issue(number: $number) {
				projectItems(first: 20) {
					nodes {
						id
						project {
							id title url
							fields(first: 100) {
								nodes {
									... on ProjectV2SingleSelectField {
										id name
										options { id name color description }
									}
								}
							}
						}
						fieldValues(first: 50) {
							nodes {
								... on ProjectV2ItemFieldSingleSelectValue {
									optionId name color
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

interface GqlFieldOption {
	id: string;
	name: string;
	color: ProjectOptionColor;
	description?: string;
}

/**
 * The repository's linked projects and the issue's first project item. The
 * issue may have no project item; the project list is still returned so the
 * drawer can assign one.
 */
export async function loadIssueProject(
	owner: string,
	repo: string,
	issueNumber: number
): Promise<IssueProjectState> {
	const data = await gql<GqlIssueProjectData>(ISSUE_PROJECT_QUERY, {
		owner,
		repo,
		number: issueNumber
	});
	const projects = (data.repository?.projectsV2?.nodes ?? [])
		.filter((project): project is ProjectSummary => !!project?.id)
		.slice()
		.sort((a, b) => {
			if (a.closed !== b.closed) return a.closed ? 1 : -1;
			return (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
		});
	const items = data.repository?.issue?.projectItems?.nodes ?? [];
	for (const item of items) {
		if (!item?.id || !item.project) continue;
		const fields: ProjectField[] = [];
		for (const node of item.project.fields?.nodes ?? []) {
			if (!node?.id || !node.name || !Array.isArray(node.options)) continue;
			const options = (node.options as GqlFieldOption[]).map((option) => ({
				id: option.id,
				name: option.name,
				color: option.color,
				description: option.description ?? ''
			}));
			if (options.length > 0) fields.push({ id: node.id, name: node.name, options });
		}
		const values: Record<string, ProjectFieldValue> = {};
		for (const value of item.fieldValues?.nodes ?? []) {
			if (!value) continue;
			const field = value.field;
			if (!field?.id || !field.name || !value.optionId || !value.name) continue;
			values[field.id] = {
				fieldId: field.id,
				fieldName: field.name,
				optionId: value.optionId,
				optionName: value.name,
				optionColor: value.color ?? 'GRAY'
			};
		}
		return {
			projects,
			current: {
				projectId: item.project.id,
				projectTitle: item.project.title,
				projectUrl: item.project.url,
				itemId: item.id,
				fields,
				values
			}
		};
	}
	return { projects, current: null };
}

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

/** Set a single-select field value on a project item. */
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

/** Clear a single-select field value. */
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
