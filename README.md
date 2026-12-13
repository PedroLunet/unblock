# unblock

A minimalist, open-source PM board for GitHub issues: paste a repository URL and
see its issues, dependencies, linked pull requests, and its GitHub Projects
board. No account required for the dependency graph — sign in with GitHub when
you want private repositories, higher limits, or the project board.

This is a staged build — currently at **Step 2 (infinite dependency canvas)**
plus inline issue editing and a **GitHub Projects (v2) board**. Paste a
repository on the home page and get an interactive, auto-laid-out dependency
graph of its issues (`/[owner]/[repo]`), with filters and a detail drawer. The
board view mirrors the projects linked to the repository — their own view tabs,
layouts, grouping and filters — and lets signed-in users work cards, create
issues, add existing issues and edit issue fields. Blocking relationships come
exclusively from **GitHub's native issue Relationships attribute** — body text
and task lists are not parsed. The raw data-verification view lives at `/debug`.

## Development

```sh
bun install
bun run dev        # vite dev server
bun run check      # wrangler types + svelte-check
bun run build      # production build via @sveltejs/adapter-cloudflare
bun run preview    # run the production worker locally (wrangler dev)
bun src/lib/github/verify.ts   # offline parser/input + snapshot-diff suite
```

Note: run `bun run check` before `bun run build` (or remove `.svelte-kit/output`
afterwards) — svelte-check currently also type-checks build-output chunks when
they exist, which drowns out real diagnostics. Also run `bun run gen` after a
`bun run preview` session: `wrangler dev` leaves the generated
`worker-configuration.d.ts` in a state `wrangler types --check` considers stale.

## GitHub access

- Anonymous: public repos, 60 req/hr per IP (the app budget-caps its calls and
  says exactly what was skipped). Native dependency enumeration is cheap for
  small graphs but capped on larger repos — signing in is recommended for
  complete dependency data.
- Sign in with GitHub: OAuth App flow. The access token stays server-side in an
  encrypted, HttpOnly cookie and is never exposed to browser JavaScript; the
  browser talks to `/api/github/graphql`, which proxies requests to GitHub.
  Signing in unlocks GraphQL mode: 5,000 req/hr, complete linked-PR and
  native-relationship data, and private repos if you also grant the `repo`
  scope. Public-only editing asks for `public_repo` (requested when "Allow
  editing issues" is checked, or when you click **Enable editing**); read-only
  sign-in still requests no scopes at all. **Project data** is a separate opt-in:
  `read:project` lets the app show iterations and project boards, and the
  broader `project` scope lets it move cards, set fields and remove board items
  (the "Manage project boards" checkbox, the board's **Enable board editing**
  action, or the account drawer). GitHub OAuth Apps do not offer a read-only
  private-repo scope, so private access is the broad all-or-nothing `repo`
  scope, which also permits writes.

### Sign-in setup

1. Create a GitHub OAuth App at <https://github.com/settings/developers>.
2. Set its **Authorization callback URL** to
   `http://localhost:5173/auth/github/callback` for local development (use a
   second OAuth App, or update the URL, for production).
3. Copy `.env.example` to `.env` and fill in `GITHUB_CLIENT_ID`,
   `GITHUB_CLIENT_SECRET`, and a random `SESSION_SECRET`
   (`openssl rand -base64 32`).
4. For production, add the same values as Worker secrets:
   `bunx wrangler secret put GITHUB_CLIENT_ID` (and the other two). For
   `bun run preview`, put them in `.dev.vars` instead.

If the three variables are absent, the app still runs anonymously and the UI
reports that sign-in is not configured.

## Recent repositories

The last six repositories that loaded successfully are kept in this browser's
localStorage and offered in a dropdown as soon as the home page's repository
field is focused. Typing filters the list on `owner/repo`; each entry remembers
whether it was last opened with the open or all-issues scope. Arrow keys move
through the list, Enter opens the active entry (or submits the typed repository
when none is active), Escape dismisses the panel, and **Clear** empties the
list. Signing out clears it along with the repository cache.

## Refreshing data

The board's **Refresh** action always refetches from GitHub — a full refetch is
the only reliable way to see newly opened/closed issues, changed native
relationships and new linked PRs. The result is diffed against the data already
on the board, and the canvas is only rebuilt when something actually changed.

The full payload stays in IndexedDB for an hour, which avoids localStorage's
small quota on repositories with long issue bodies; small payloads fall back to
localStorage. A separate compact, body-free snapshot is kept next to it so a
refresh can diff against the board without storing a second full payload; it is
cleared with the cache on sign-out.
Project boards use the same one-hour freshness window, but a saved board is
painted first and revalidated behind it instead of returning to a loading
screen.
If the refresh fails, the current board is kept and the error is shown with a
retry.

## Editing issues

The drawer mirrors GitHub's issue sidebar. The **assignees**, **labels** and
**milestone** rows each have a small gear that opens a floating picker anchored
to that row; the footer adds a red **Close issue** with a confirmation step and
**Reopen issue**. There is no full edit form — changes apply as you pick them.
The title and description can be edited in place, and the drawer includes the
issue conversation with a composer at the end.

- **Title and description** — the pencil next to the title and the **Edit**
  action on the description open an inline editor. Save writes through the same
  partial `updateIssue` mutation (⌘/Ctrl+Enter saves, Escape cancels).
- **Comments** — the conversation loads lazily from GitHub when the drawer opens
  for a signed-in session. Up to 30 comments load at first with **Load more**;
  the composer posts through `addComment`. Commenting needs write access.
- **Assignees** — search GitHub's own `assignableUsers` list, add or remove up
  to 10 people (GitHub's limit).
- **Labels** — filter and toggle the repository's labels.
- **Milestone** — pick an open milestone or clear it; the row shows the due date
  and GitHub's completion percentage.
- **State** — close the issue from the footer after confirming, or reopen it
  directly. Closing is the only destructive action and keeps its own busy and
  error state inside the confirmation.

Every change goes straight to GitHub through a partial GraphQL `updateIssue`
mutation containing only the changed fields. The result is merged back into the
board (and its cache/snapshot) without a full refetch, and the canvas only
rebuilds if the visible data changed. Closing an issue in open-only scope
removes it from the canvas, matching the board scope.

Editing requires write access. Signed-in sessions that only have read access
show **Enable editing**, which re-runs OAuth with `public_repo`; private-repo
sessions already hold `repo`, which includes writes. Anonymous visitors get a
**Sign in to edit** link.

## Project boards

The board is an optional companion to the graph, never a destination of its own.
The rail's **Layout** switch either keeps the graph alone or opens a split
workspace with the graph and the repository's GitHub Projects (v2) board beside
it (`?view=split`; older `?view=board` links open the same split). It mirrors
GitHub's project structure: a project header, the project's own **view tabs**
(Board, Table, Roadmap, and any custom views), and the active view's grouping,
filter and visible fields. `?view=split&project=<number>&pview=<viewNumber>` is
linkable, and the last project/view is remembered per repository.

- **The graph is always on screen.** On wide canvases the split is side by side;
  below a comfortable two-pane width it stacks, graph on top and board below.
  The graph stays mounted across layout changes, so its pan/zoom survives and
  only the companion pane enters and leaves.
- **Two floating sheets, one black table — in the split only.** On desktop the
  split view sits on a black frame: the graph and board are separate warm
  panels with rounded corners, a 2px gray edge and a tight gap instead of two
  pages welded together. Side by side, the graph sheet sits flush against the
  rail — the rail is the table's left edge, so there is no second inset
  between them. Graph-only keeps its original full-bleed dependency canvas
  with no window around it. On compact screens the split sheets go full-bleed
  for vertical space.
- **The gutter is the resize control.** Drag the gap between the panels to set
  the graph/board width (or height when stacked); the cursor and a quiet grip
  appear on hover, the ratio is saved for this browser, `←/→` (or `↑/↓` when
  stacked) nudge it from the keyboard, and double-clicking the grip restores the
  54/46 default. Minimum pane widths keep either side from collapsing into a
  sliver.
- **The split rail stays collapsed.** In the split layout the desktop
  navigation is the 56px icon strip: brand, repo, search, layout, filters,
  refresh, notes and account. Menus float beside it, and search opens a small
  floating palette rather than widening the rail. Graph-only keeps the original
  collapsible rail — 300/264px expanded with labels and overview, 64px collapsed
  — plus the inline search field and collapse control.
- **Focus is shared.** Selecting an issue in the graph brings its card or row
  into view on the board and rings it. Selecting a card/row on the board pans
  and selects the same node on the graph. Both open the same drawer, so the
  dependency context and the project context describe one issue at a time. The
  focus outlives the drawer: closing it keeps both rings in place until another
  issue is chosen or the graph canvas is clicked.
- **Views are GitHub's, not unblock's.** Each tab uses the layout, group-by
  field, filter and visible fields configured on GitHub. There is no unblock
  "Group by" control, and the project view is the source of truth. The rail's
  issue filters (scope, milestone, iteration, assignee, open PR) stay visible in
  the split because they still narrow the graph beside the board.
- **Tabs can be reordered** by dragging a tab (the grip marks it) or with
  `Alt+←/→` on a focused tab. When a drag starts, the grabbed tab lifts out and
  the remaining tabs close its space on a light spring; moving between views
  opens the tab's full-width insertion slot between the nearest tabs. GitHub's
  GraphQL API exposes view order for reads but no mutation to change a view's
  position, so this order is saved in the browser per project; GitHub's own tab
  order is unchanged.
- **Board layout** renders the view's group-by field as columns (Status by
  default, plus a trailing **No status** column) and keeps the full drag-to-move
  behavior.
- **Table layout** renders the view's visible fields as a table with the issue
  title, state, assignees, labels, milestone, linked PRs, and project values
  (single/multi-select, iteration, text, number, date). Rows open the drawer.
- **Roadmap layout** renders a month timeline using the view's date field (or
  iteration dates, falling back to issue creation dates). Rows open the drawer.
- **Cards are the same issue cards** used by the dependency canvas, with the
  view's non-group, non-built-in project fields as chips in place of the
  milestone/iteration row. Blocked/resolved counts, labels, linked-PR chips and
  the selected/closed/merged tones remain.
- **GitHub view filters are applied server-side** by passing the view's filter
  to `ProjectV2.items(query:)`. If GitHub rejects a filter, the view loads
  unfiltered and says so; the rest of the view still works.
- **New issue** creates the issue on GitHub, adds it to the project and sets the
  active board column when the view is a board. **Add existing** searches the
  issues already loaded and links one to the project (or moves it in a board).
  **Add one** on an empty column does the same.
- **Remove from project** in the drawer removes the item from the project but
  never deletes the issue.
- **Project fields** in the drawer list every single-select field on the item and
  update them through `updateProjectV2ItemFieldValue` /
  `clearProjectV2ItemFieldValue`.
- **Saved boards open instantly.** Project metadata and items are cached in
  memory and IndexedDB (with a localStorage fallback). A board younger than an
  hour is used as-is; an older
  one paints immediately and refreshes in the background (a thin sweep in the
  view bar), keeping the saved copy if GitHub is unreachable. The project
  listing is cached separately, and a stale listing refreshes in the
  background. Hovering or focusing a view tab warms it, and the dependency
  graph warms the saved board in idle time for repositories already used, so
  **Layout → Graph + board** is usually a cache hit rather than three network round
  trips.
- **Refresh** bypasses the one-hour cache for the project metadata and active
  view. Moves, additions, removals and issue edits rewrite the active view cache
  and invalidate the other views' item caches.
- **Drafts, pull requests and redacted items are counted but not rendered**:
  unblock cards and rows are issue records. The view says how many were skipped.
- **Not in this pass**: creating/renaming/deleting views, editing view filters,
  grouping, sorting or swimlanes, draft-issue editing, column-card reordering,
  project creation/linking, and comment/label/milestone creation.

Project boards need GitHub sign-in. Viewing needs `read:project`; moving cards,
creating/adding issues and setting fields need the write `project` scope. The
view offers **Enable board editing** when the session is read-only; the account
drawer shows the same access. Project data is never written to unblock's own
storage beyond the browser's local cache (one hour fresh, up to a week as an
offline fallback); GitHub remains the source of truth.

## Dependency data

Blocking relationships are read exclusively from GitHub's issue
**Relationships** attribute (GraphQL `Issue.blockedBy`, REST
`dependencies/blocked_by`). Text, task lists and labels are intentionally not
parsed — real repositories showed stale prose producing false and reversed
edges. Repositories that don't use the Relationships attribute simply show no
dependency edges (the board says so).

## Project iterations

Issues that live in a GitHub Project (v2) can carry an **Iteration** field.
unblock reads the iteration values from every project item attached to an issue
(auto-detected; multiple projects are merged by title and date range):

- The rail's **Iteration** filter lists each sprint with its date range, plus
  **No iteration**. Selecting one narrows the canvas to that sprint.
- When the filter is **All iterations**, cards carry a small iteration sticker
  on their top-right corner (outside the card's content flow); an issue that
  belongs to several projects gets a `+N` marker.
- Filtering to one iteration hides the now-redundant sticker. The detail drawer
  always lists every iteration.

Iteration data is read-only and requires GitHub Projects read access
(`read:project`). Anonymous visitors and sessions without that scope get a
**Sign in** / **Enable iterations** action in the filter. Re-authorizing only
adds that scope; it preserves existing editing and private-repository access.
Plain issue browsing and editing still work without it.

## Layout

- `src/lib/github/` — the data layer: input parsing, native relationship
  mapping, REST (anonymous) and GraphQL (signed-in, via the server proxy)
  loaders, project-iteration extraction, issue edits (`edit.ts`: assignable
  users, labels, milestones, the partial update mutation), project boards
  (`projects.ts`: linked projects, fields, items, card moves, issue creation),
  issue comments (`comments.ts`), the shared GraphQL client (`gql.ts`), the
  local cache (IndexedDB with a localStorage fallback, 1-hour TTL), the compact
  refresh snapshot and diff, and the orchestrator.
- `src/lib/server/auth.ts` and `src/routes/auth/` — GitHub OAuth, encrypted
  session cookie, the GraphQL proxy, and write/project-scope opt-in.
- `src/lib/board/` — the canvas: `graph.ts` (ELK layout + routing, chain
  frames, filters), `IssueNode.svelte`, `ChainFrame.svelte`, `RoundedEdge.svelte`
  (rounded orthogonal bottom→top edges), `BoardCanvas.svelte` (Svelte Flow
  wrapper), `IssueDrawer.svelte`, `IssueSidebar.svelte`, and the project board:
  `ProjectBoard.svelte` (project header, view tabs, drag/drop), `ProjectTable.svelte`,
  `ProjectRoadmap.svelte`, `ProjectFields.svelte`, `IssueComments.svelte`,
  `CreateIssueDialog.svelte`.
- `src/routes/+page.svelte` — entry form (repo URL, optional GitHub sign-in, initial scope).
- `src/routes/[owner]/[repo]/` — the board route (client-only: `ssr = false`).
- `src/routes/debug/+page.svelte` — raw data verification view.
