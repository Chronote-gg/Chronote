# Frontend reference

## Frontend

### Home and meeting search

At `/`, the router waits for the initial identity check and sends authenticated visitors to `/portal`. Explicit `/#home` and `/#plans` links stay on the public site. The public question box uses local fixtures. It shares keyboard handling and layout with Ask and never queries private meetings.

The homepage shows recording limits without fetching prices. Both pricing links open `/upgrade` with purchase source `homepage_pricing`. Signed-out visitors see public monthly and annual prices and introductory terms. Once signed in, a server's billing response determines its offer. A public quote cannot authorize checkout.

After authentication, the account workspace can show Home and Ask while the server list loads. Home displays fresh, permission-checked meetings as soon as the list arrives. Once server discovery finishes, the portal also filters by current membership and invalidates the list on later membership changes. Server routes still wait for discovery. The session boundary keeps protected requests off until identity is confirmed.

Portal Home requests five recent meetings. If fewer than five remain visible and the server returned a cursor, Home fetches one extra page in a separate query. If both pages are empty, **Check more meetings** advances one page per click.

Once a minute and when the tab regains focus, Home refreshes the preview and rechecks the current manual page in parallel. The server reauthorizes that page directly from its cursor. Each refresh reads at most three pages regardless of how far the user has browsed. New results in the preview take priority. Changing the date range clears the selected page.

Home displays the first five visible rows. While a refresh reloads the extra page, Home keeps showing the previous one. If an extra request fails, Home keeps only the newly authorized rows and offers a retry. An expired cursor restarts the list on retry. Access denials and failed first-page refreshes hide previous results.

My Meetings requests 25 per page and loads more on demand. Both views use the same permission-filtered browse context, with the page size and date range in the query key. The full short description wraps beside the title on wide screens and below it on narrow screens.

A server filter narrows Discord candidates before membership checks and skips unrelated user-index keys before reading meeting records. All meetings and Personal recordings still check shared-server grants. Ask's starting picker requests three records at a time and reuses membership lookups only during discovery. Reading and delivering the results use separate authorization passes. See [response time benchmarks](product-analytics.md#response-time-benchmarks) for the request and journey measurements.

Home and `/portal/ask` start in All meetings regardless of the remembered management server. The Ask selector opens a fresh chat at `/portal/server/:serverId/ask` or returns to the account view. Unsent text stays in memory for that user. Attached meetings stay in their original scope.

Quick chat uses the same request identity, saved thread and permission checks as Ask. Opening the full conversation passes only its scope and ID through the router. The signed-in workspace keeps separate drafts for Home and Ask. They share a draft only when the scope and conversation ID match. Home retains its selection across access failures and reloads history before enabling a reply. Changing scope or starting a new chat clears the selection.

Home and Ask track unfinished sends separately in session storage. On reload, Home restores history for follow-ups. An unconfirmed send keeps its request ID. After a confirmed interruption, the user can resend in the same conversation with a fresh request ID.

Stopping a question during startup clears its recovery entry immediately. If the server accepts it later, the client uses the response only to stop that run. Navigating away leaves the request available for recovery.

The path selects the history filter. On `/portal/ask`, My chats and Archived include the caller's readable account and server chats. A selected server chat carries `conversationServerId` alongside `conversationId` so replies, references, citations and mutations use its original scope. New chat clears the selection. The server route always uses its path parameter and supports the Shared tab.

Ask loads channel and person suggestions on demand from `ask.references`. A label adds text to a question and grants no access. The [portal Ask scope decision](../adr-20261228-portal-ask-scope.md) covers server policy, personal recordings and source checks.

### Portal session recovery

`AuthContext` owns identity checks and a bounded recovery episode. Private layouts use `ProtectedSessionBoundary`; state-owning editors and uploads register `useAuthNavigationBlocker` so a paused session does not unmount local work before warning. The tRPC observer and live REST controls distinguish session rejection from permission and transport failures. Public routes do not initiate automatic sign-in.

Stream transport failures check identity in the background without spending the session-rejection budget or remounting a valid page. Notion credential failures use `PRECONDITION_FAILED` and retain their reconnect guidance; `UNAUTHORIZED` identifies a rejected portal session.

A successful authenticated operation on the rejected path ends its recovery episode. This includes a mutation the user deliberately retries; failed mutations are never replayed automatically.

Ordinary Discord login uses `prompt=none`; interactive recovery and Switch account use `consent`. The shared atomic OAuth state store keeps login and install transactions in separate namespaces and preserves each attempt's return target across session regeneration. [Session expiry](configuration.md) rolls with activity. Callback outcomes and browser recovery metadata are never proof of authentication.

## Frontend tooling

- Vite + React 19 lives in `src/frontend/`; production build is static assets in `build/frontend/` served via S3/CloudFront (see deploy workflow). Use `yarn frontend:dev` for local HMR.
- Public product docs live in `apps/docs-site/`; run `yarn docs:dev` for local authoring and `yarn docs:check` before merging docs changes.
- **A new publicly indexable route has to be added to `scripts/public-routes.json`, or it ships disowning itself.** The app is one bundle, so every route is served the same `index.html` and inherits the homepage's canonical URL and Open Graph tags. A crawler reads that as "this page is really the homepage" and folds it in rather than indexing it, and a link shared in Discord previews as the homepage pitch. `scripts/build-route-html.mjs` runs after `vite build` and rewrites those tags into `build/frontend-routes/<key>.html` per route; `deploy.yml` uploads each to an **extensionless** S3 key so CloudFront serves `/join` from its own document instead of falling through the 404-to-`index.html` SPA fallback. The `key` therefore has to match the path. That same file generates `build/frontend/sitemap.xml`, so the sitemap cannot advertise a route that lacks correct metadata; there is deliberately no hand-maintained `public/sitemap.xml` to drift from it. The script throws when a tag it needs is missing from the head, because quietly shipping the homepage's canonical URL is the failure it exists to prevent. An optional `ogImage` per route overrides the shared share card; leave it unset unless the image would carry route-specific information, since one card per route is one more asset to keep on-brand for no gain. The upload itself lives in the `./.github/actions/sync-frontend` composite action, used by both `deploy.yml` and `deploy-staging.yml`, because the two hand-maintained copies had already drifted once.
- Storybook lives in `.storybook/` for component development. Start it with `yarn storybook` (port 6006 by default, no auto-open). Use `yarn storybook:open` when you want the browser to open automatically.
- **Storybook must keep `typescript.reactDocgen: "react-docgen-typescript"`.** The default `react-docgen` parser reads the root `babel.config.js`, which exists for Jest and carries `@babel/preset-typescript` with no JSX support, so it parses every `.tsx` as plain TS and throws on the first `<Component prop={x}>`. The failure is total and misleading: every `.tsx` in the project 404s, the preview renders blank, and `test-storybook` fails all suites with `Cannot access 'StorybookTestRunnerError' before initialization`, which points nowhere near the cause. `Storybook Build` in `ci-core.yml` guards it.
- Restarting Storybook needs the port freed first. `storybook dev` survives a `pkill -f storybook`, and a fresh start silently offers port 6007 instead, so a config change can look like it did nothing while the old server is still answering on 6006. Kill by port: `Get-NetTCPConnection -LocalPort 6006 | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force }`.
- To capture component screenshots, run `yarn test-storybook` while Storybook is running. Screenshots are written to `test/storybook/screenshots`.
- When making UI changes, run Storybook and capture screenshots with `yarn test-storybook` before finishing. If the UI change is not covered by a story, add or update a story first.
- Always run Storybook screenshot capture and do a VLM review for any UI change before responding with final UI edits.
- When making UI changes, use the VLM to review the Storybook screenshots so you can verify the component changes without scanning the full page.
- When making UI changes, review Playwright visual snapshots in `test/e2e/visual.spec.ts-snapshots` with the VLM to understand existing UI flows. It is OK to update snapshots with `yarn test:visual:update` or use the Playwright MCP during UI work.
- Scroll regressions: add a Playwright assertion test that proves the intended scroll container actually scrolls (for example, checking `scrollHeight > clientHeight` and that `scrollTop` changes) and run it locally alongside visual snapshots.
