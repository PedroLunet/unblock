import { GithubError } from './errors';
import { gql } from './gql';

export interface IssueComment {
	id: string;
	databaseId: number | null;
	author: { login: string; avatarUrl: string } | null;
	body: string;
	createdAt: string;
}

export interface IssueCommentsPage {
	comments: IssueComment[];
	hasNextPage: boolean;
	endCursor: string | null;
	totalCount: number;
}

interface GqlComment {
	id: string;
	databaseId: number | null;
	body: string;
	createdAt: string;
	author: { login: string; avatarUrl: string } | null;
}

interface CommentsData {
	node: {
		comments: {
			totalCount: number;
			pageInfo: { hasNextPage: boolean; endCursor: string | null };
			nodes: GqlComment[] | null;
		};
	} | null;
}

function mapComment(node: GqlComment): IssueComment {
	return {
		id: node.id,
		databaseId: node.databaseId,
		author: node.author ? { login: node.author.login, avatarUrl: node.author.avatarUrl } : null,
		body: node.body,
		createdAt: node.createdAt
	};
}

/** Read an issue's comments (signed-in GraphQL; anonymous sessions cannot). */
export async function loadIssueComments(
	issueId: string,
	cursor: string | null = null
): Promise<IssueCommentsPage> {
	const data = await gql<CommentsData>(
		`query IssueComments($issueId: ID!, $cursor: String) {
			node(id: $issueId) {
				... on Issue {
					comments(first: 30, after: $cursor) {
						totalCount
						pageInfo { hasNextPage endCursor }
						nodes {
							id databaseId body createdAt
							author { login avatarUrl }
						}
					}
				}
			}
		}`,
		{ issueId, cursor }
	);
	const comments = data.node?.comments;
	if (!comments) {
		throw new GithubError('not-found', 'This issue is not available to your GitHub account.');
	}
	return {
		comments: (comments.nodes ?? []).map(mapComment),
		hasNextPage: comments.pageInfo.hasNextPage,
		endCursor: comments.pageInfo.endCursor,
		totalCount: comments.totalCount
	};
}

interface AddCommentData {
	addComment: {
		commentEdge: { node: GqlComment | null } | null;
	} | null;
}

/** Post a comment as the signed-in user. */
export async function addIssueComment(issueId: string, body: string): Promise<IssueComment> {
	const trimmed = body.trim();
	if (!trimmed) throw new GithubError('unknown', 'Write a comment first.');
	const data = await gql<AddCommentData>(
		`mutation AddIssueComment($subjectId: ID!, $body: String!) {
			addComment(input: { subjectId: $subjectId, body: $body }) {
				commentEdge {
					node {
						id databaseId body createdAt
						author { login avatarUrl }
					}
				}
			}
		}`,
		{ subjectId: issueId, body: trimmed },
		// A retried comment would appear twice.
		{ retry: false }
	);
	const node = data.addComment?.commentEdge?.node;
	if (!node) throw new GithubError('unknown', 'GitHub did not return the new comment.');
	return mapComment(node);
}
