# unblock

A minimalist, open-source PM board for GitHub issues: paste a repository URL and
see its issues, dependencies, and linked pull requests. No account required —
sign in with GitHub only when you want private repositories or higher limits.

This is a staged build — currently at **Step 2 (infinite dependency canvas)**
plus inline issue editing: paste a repository on the home page and get an
interactive, auto-laid-out dependency graph of its issues
(`/[owner]/[repo]`), with filters and a detail drawer. Signed-in users with
write access can change an issue's assignees, labels, milestone and open/closed
state straight from the drawer, mirroring GitHub's issue sidebar. Blocking
relationships come exclusively from **GitHub's native issue Relationships
attribute** — body text and task lists are not parsed. The raw
data-verification view lives at `/debug`.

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
  Every browser/device signs in once and keeps its own session cookie for up
  to 400 days, so several devices can stay signed in to the same account at
  once. Sessions are independent: signing out only affects the device you are
  on, and a request that started before a sign-in can never overwrite the fresh
  cookie. Expiring GitHub user access tokens (eight-hour access token plus a
  six-month refresh token) are supported transparently: the refresh token is
  stored in the same encrypted cookie, refreshed before expiry (once across
  open tabs), and the GraphQL request retries after rotation. If a token or
  refresh token is revoked or the refresh token expires (for example from
  GitHub's authorized-apps settings), the board reports that GitHub sign-in is
  needed and offers **Sign in again** instead of silently logging the account
  out.
  Signing in unlocks GraphQL mode: 5,000 req/hr, complete linked-PR and
  native-relationship data, and private repos if you also grant the `repo`
  scope. Public-only editing asks for `public_repo` (requested when "Allow
  editing issues" is checked, or when you click **Enable editing**); read-only
  sign-in still requests no scopes at all. **Project iterations** are a separate
  opt-in that asks for `read:project` (the "Show project iterations" checkbox or
  the filter's **Enable iterations** action). GitHub OAuth Apps do not offer a
  read-only private-repo scope, so private access is the broad all-or-nothing
  `repo` scope, which also permits writes.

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
reports that sign-in is not configured. Rotating `SESSION_SECRET` invalidates
every existing session cookie, so only do it when you intend to sign everyone
out. Both non-expiring and **expiring user access tokens** are supported on the
OAuth App; when expiring tokens are enabled, unblock automatically rotates the
refresh token to keep the session alive.

## Recent repositories

The last six repositories that loaded successfully are kept in this browser's
localStorage and offered in a dropdown as soon as the home page's repository
field is focused. Typing filters the list on `owner/repo`; each entry remembers
whether it was last opened with the open or all-issues scope. Arrow keys move
through the list, Enter opens the active entry (or submits the typed repository
when none is active), Escape dismisses the panel, and **Clear** empties the
list. Signing out clears it along with the repository cache.

## Sidebar modes

On desktop the left workspace rail can stay **docked** as a full-height column
that shrinks the board, or **float** as a compact rounded card over the
full-width canvas. Toggle it from **Float sidebar / Dock sidebar** in the rail
footer or with `⌘\` (`Ctrl+\`), and collapse it independently: a docked rail
becomes the 64px icon strip, while a floating rail shrinks to a small floating
bubble. The floating card is resizable from **all four edges**: left/right
resize width anchored to the opposite edge (**240–520px**), and top/bottom
resize height anchored to the opposite edge (**330px minimum**, up to the
available viewport height), with double-click reset and arrow keys/Home/End on
each edge handle. As it gets shorter, secondary chrome folds away: the repo
becomes an icon, the overview becomes a values strip with the data notes as an
icon-only hover action, the Filters label disappears, rows tighten, and
Account/Dock/Collapse become one row of icon buttons; at the smallest step the
overview drops entirely so the minimum height still fits without scrolling. The
card and bubble can be dragged anywhere inside the viewport by their grip (or
with arrow keys on the grip). Dragging past the left edge arms a muted ghost of
the docked sidebar that **slides in from the left edge** (with a little content
parallax and dimmed, desaturated contents); releasing there disarms the preview
and promotes the real docked sidebar in place as its contents settle from muted
to full, with no duplicate card left behind. Toggling from the footer or
shortcut morphs the rail itself from its card geometry into the docked column
(or the 64px strip if it was the bubble). When the floating card overlaps the
legend or the zoom controls in either left corner, both slide together to the
right with a damped spring and return once the card is clear. Position, width
and custom height are remembered in `localStorage`
(`unblock:rail-float-position`, `unblock:rail-float-width`,
`unblock:rail-float-height`) along with the mode; the mode is applied before
first paint, and the board's viewport is compensated during the mode change so
cards stay anchored. Fit/focus insets account for wherever the floating card
ends up. Phones and short windows keep the compact top bar.

## Refreshing data

The board's **Refresh** action always refetches from GitHub — a full refetch is
the only reliable way to see newly opened/closed issues, changed native
relationships and new linked PRs. The result is diffed against the data already
on the board, and the canvas is only rebuilt when something actually changed.

The full payload stays in localStorage for an hour. A separate compact,
body-free snapshot is kept next to it so a refresh can diff against the board
without storing a second full payload; it is cleared with the cache on sign-out.
If the refresh fails, the current board is kept and the error is shown with a
retry.

## Editing issues

The drawer mirrors GitHub's issue sidebar. The **assignees**, **labels** and
**milestone** rows each have a small gear that opens a floating picker anchored
to that row; the footer adds a red **Close issue** with a confirmation step and
**Reopen issue**. There is no full edit form — changes apply as you pick them.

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
**Sign in to edit** link. Title and description are still read-only in unblock.

## Assignment age

Cards show how long an assigned issue has been assigned, measured from the
start of its earliest still-active assignment. GitHub has no `assignedAt`
scalar: the start comes from the issue timeline's `AssignedEvent` /
`UnassignedEvent` entries. Signed-in GraphQL loads read the last 20 assignment
events alongside each issue in the existing page query, so this adds no extra
requests. Anonymous REST would need one timeline request per issue, which does
not fit the 60-request hourly budget; signed-out cards simply omit the age.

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
  users, labels, milestones, the partial update mutation), the localStorage
  cache (1-hour TTL), the compact refresh snapshot and diff, and the
  orchestrator.
- `src/lib/server/auth.ts` and `src/routes/auth/` — GitHub OAuth, encrypted
  session cookie, the GraphQL proxy, and write-scope opt-in.
- `src/lib/board/` — the canvas: `graph.ts` (ELK layout + routing, chain
  frames, filters), `IssueNode.svelte`, `ChainFrame.svelte`, `RoundedEdge.svelte`
  (rounded orthogonal bottom→top edges), `BoardCanvas.svelte` (Svelte Flow
  wrapper), `IssueDrawer.svelte`, `IssueSidebar.svelte`.
- `src/routes/+page.svelte` — entry form (repo URL, optional GitHub sign-in, initial scope).
- `src/routes/[owner]/[repo]/` — the board route (client-only: `ssr = false`).
- `src/routes/debug/+page.svelte` — raw data verification view.
