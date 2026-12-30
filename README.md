# Chronote

A Discord bot that records voice meetings, transcribes them with OpenAI, generates notes, and posts results back to Discord. It also supports billing, tagging, dictionary terms for domain jargon, Notion export, and a static frontend.

[Add the bot to your server](https://discord.com/oauth2/authorize?client_id=1278729036528619633)

Record up to 90 minutes per Discord meeting on Free or up to 4 hours on Basic and Pro. Compare [server plans and weekly recording limits](https://docs.chronote.gg/features/#server-plans).

Supported meeting edits, imports, approved corrections and renames save the meeting record before updating existing Discord posts. The portal shows separate save and delivery status. See [delivery behavior](docs/discord-delivery-outcomes.md#later-intentional-updates) for holds, retry limits and index-first rollout.

## Commands

- `/startmeeting`: Begin recording the meeting (audio + chat logs). You can also right-click yourself, Chronote, or someone in your voice channel and choose **Apps** -> **Start meeting**.
- `/autorecord`: Configure auto-recording for a server/channel.
- `/context`: Manage prompt context.
- `/dictionary`: Manage dictionary terms used in prompts.
- `/ask`: Ask questions over accessible meeting history (guild scope by default).

## Recording outcomes

Notes guidance covers explicit assignments and volunteered follow-ups with stated
owners and deadlines, preserving tentative plans and completed status. See
[action items](apps/docs-site/docs/features/feature-overview.md#action-items).

Recordings with no usable speech skip notes generation. Incomplete transcripts
still produce notes with a separate warning. Processing outcomes are independent
of meeting completion; see [meeting lifecycle](apps/docs-site/docs/core-concepts/meeting-lifecycle.md).

## Permissions

- Discord summary/notes messages follow Discord channel permissions.
- Past and future server meetings default to recorded attendees, the owner and Discord Administrators. Readers must still be members. Server managers can change who browses the portal and which members qualify by role or channel permissions.
- Owners and Administrators can add or limit readers for one meeting. A signed-in direct link can open that meeting for a selected person or role outside the portal audience.
- Server managers can independently disable transcripts and audio while keeping summaries available. Discord posts have their own audience.
- Later summaries and live voice replies can repeat details from earlier meetings to a different audience. Limiting a meeting to selected readers excludes it from future automatic context.
- [Connect an AI assistant with Remote MCP](https://docs.chronote.gg/integrations/remote-mcp) using Discord sign-in and scoped consent. Restricted integrations also need the channel permission rule enabled.
- See the [meeting access reference](docs/meeting-access.md) for permissions and exceptions.

## Run locally

1. Set up the [native voice build prerequisites](#native-voice-build-prerequisites), then run `yarn install --frozen-lockfile`.
   - The portal uses Git to install the shared design system. `yarn.lock` pins the reviewed commit. A dependency refresh can pick up newer `0.x` releases. The bot and worker images omit the portal source and its Git dependency.
2. Install FFMPEG (e.g., `choco install ffmpeg` on Windows).
3. Copy `.env.example` to `.env`; set required keys: `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `OPENAI_API_KEY`. Optional: Stripe keys to enable checkout/portal endpoints; `USE_LOCAL_DYNAMODB=true` for local tables. For Langfuse prompt sync or tracing, set `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`. Optional: `LANGFUSE_BASE_URL`, `LANGFUSE_PROMPT_LABEL`, `LANGFUSE_PROMPT_DICTIONARY_TEACHING`. For Notion export, set `NOTION_CLIENT_ID`, `NOTION_CLIENT_SECRET`, and `NOTION_REDIRECT_URI`.
   - For mock portal data + OAuth bypass, set `MOCK_MODE=true` (no Discord/Dynamo required), or run `yarn start:mock` / `yarn dev:mock` to toggle mock mode without editing `.env`.
   - Deployed ECS uses **AWS Secrets Manager** for secrets (see `_infra/README.md`).
4. Start everything (local Dynamo + table init + bot): `yarn dev`
5. Frontend (Vite + Mantine) hot reload: `yarn frontend:dev`
6. Public docs site (Docusaurus) hot reload: `yarn docs:dev`
7. Cloud workspace prep and mock-friendly env snippets: see `AGENTS.md` and `scripts/mock.env.example`
8. Optional MCP tooling (OpenCode, Codex, Claude Code): set `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` in `.env.local`, then run `node scripts/setup-langfuse-mcp-auth.js` to generate `.opencode/langfuse.mcp.auth`, `.opencode/langfuse.public`, and `.opencode/langfuse.secret` for OpenCode. Codex and Claude Code still read `LANGFUSE_MCP_AUTH` from the environment.

### DynamoDB local helpers

- `yarn docker:up` / `yarn docker:down` – start/stop local Dynamo + admin UI
- `yarn db:init` – create tables locally
- `yarn dev:clean` – wipe local Dynamo data and restart

### Integration tests

`yarn test:integration` runs every `*.integration.test.ts` against DynamoDB Local. Start it with `yarn docker:up`, then run `TEST_DYNAMODB_ENDPOINT=http://127.0.0.1:8000 yarn test:integration`. The endpoint must be a loopback HTTP address; the suite refuses anything else and never uses your AWS credentials.

#### Checkpoint finish/storage acceptance

The checkpoint finish/storage suite tests compiled capture and checkpoint code against isolated DynamoDB and MinIO services. It verifies that finish waits for a pending storage retry, reads saved audio back byte-for-byte, and retains local audio when retries are exhausted. It does not exercise Discord commands, voice capture, notes generation, AWS IAM or production routing.

Build both images before running the suite, as CI does. MinIO is built from pinned official source because its prebuilt community images are no longer available.

```sh
docker build -t chronote-deployment-test:local .
docker build -f test/deployment/fixtures/Minio.Dockerfile -t chronote-minio-test:source .
DEPLOYMENT_TEST_IMAGE=chronote-deployment-test:local node test/deployment/checkpointFinishStorage.mjs
```

`Deployment Images` runs this command while `Deployment Integration` runs the other suites. Local `yarn test:integration` still runs the same fixture through Jest. The fixture creates and removes its own internal Docker network and generated-data containers without exposing ports or using host credentials. The complete deployment suite additionally needs DynamoDB Local at the configured loopback endpoint. Sandbox unit-test failures block deployment.

### Langfuse prompt sync

- Prompts live in `prompts/` as Markdown with YAML front matter.
- Shared prompt blocks live in `prompts/_fragments/` and can be composed via `extends` in front matter.
- `yarn prompts:push` syncs local prompts to Langfuse and skips unchanged prompts by default. Use `--dry-run` or `--debug-diff` when needed.
- `yarn prompts:pull` pulls prompts from Langfuse into `prompts/`. It skips prompts that use `extends` unless `--force` is passed.
- `yarn prompts:check` compares local prompts to Langfuse. It runs inside `yarn run check` and CI.
- Prompt sync scripts use the Langfuse JS SDK and read the same `LANGFUSE_*` env vars as runtime.

### Langfuse LLM connection sync

- LLM connections live in `langfuse/llm-connections/*.yml`.
- `yarn llm-connections:push` upserts local connections to Langfuse.
- `yarn llm-connections:pull` pulls connections from Langfuse into YAML files.
- `yarn llm-connections:check` compares local YAML with Langfuse (keys only, no secrets). It runs inside `yarn run check` and CI.
- Production automatically syncs only the OpenAI connection after backend deployment. Staging shares Langfuse and checks drift without pushing; other providers remain explicitly managed.
- Details and schema: `docs/langfuse-llm-connections.md`.

### Native voice build prerequisites

Install [rustup](https://rustup.rs/) and the native linker/build tools for your host before `yarn install` (MSVC C++ build tools on Windows, Xcode Command Line Tools on macOS, or a C/C++ toolchain on Linux). A cold install needs network access: postinstall installs Rust 1.88.0 with its minimal profile and builds Chronote's pinned Davey source with `Cargo.lock`. Later builds reuse the local Cargo target cache.

The source and MIT license live in [`native/davey`](native/davey/UPSTREAM.md). `scripts/build-native-davey.mjs` installs the rebuilt N-API binding into the pinned JavaScript package; its loader requires that artifact instead of an unpatched prebuilt fallback. The build targets the host OS and architecture through Cargo. Native execution is verified on Windows x64 and glibc Linux x64; other upstream native targets, including macOS and arm64, are not qualified by those results.

Docker compiles the same source in a Rust builder stage and installs the artifact during Node postinstall. The unit-test job builds from source and tests the parser before Jest. Other [CI installs](.github/actions/install-dependencies/action.yml) can reuse an exact, loadable build of that source, including Windows visual tests with `--ignore-scripts`. Missing or invalid builds fall back to Cargo. Keep the patched binding and the independent source builds when changing installation or CI settings.

## Checks

These checks run before PR merge and deployment. Use `yarn run check` for the full local gate with auto-fix. Use `yarn run check:ci` to mirror CI, including prompt sync, e2e, and IaC scans.

- Lint (ESLint) keeps code quality and catches common bugs. Commands: `yarn lint` (auto-fix) or `yarn lint:check` (CI). Docs: https://eslint.org/docs/latest/use/command-line-interface
- Format (Prettier) enforces consistent formatting. Commands: `yarn prettier` (write) or `yarn prettier:check` (CI). Docs: https://prettier.io/docs/cli
- Unit and integration tests (Jest) protect behavior and enforce coverage thresholds in `jest.config.ts`. Command: `yarn test`. Coverage requirements (global): statements 30%, branches 60%, functions 40%, lines 30%. Docs: https://jestjs.io/docs/29.7/configuration
- Build (TypeScript + Vite) validates type safety and production bundles. Commands: `yarn build` (tsc), `yarn build:web` (vite build), and `yarn build:all` (both). Docs: https://www.typescriptlang.org/docs/handbook/compiler-options.html and https://vite.dev/guide/
- Docs build (Docusaurus) validates docs compilation and links. Command: `yarn docs:check`.
- E2E tests (Playwright) validate critical user flows. Command: `yarn test:e2e`. Docs: https://playwright.dev/docs/running-tests
- Visual regression keeps representative desktop and phone page baselines. Storybook covers component edge states and interactions without capturing every permutation. Review screenshots before updating them. Commands: `yarn test:visual` and `yarn test:visual:update`. Details: `docs/visual-regression.md`.
- Code stats and complexity (scc + lizard) keep size and complexity visible. Command: `yarn code:stats`. Use `.sccignore` to exclude paths from scc output. Lizard reports all warnings without suppressing or blocking on legacy debt. Use `yarn check:quality` for enforced limits. Docs: https://github.com/boyter/scc and https://github.com/terryyin/lizard
- Prompt sync (Langfuse) keeps repo prompt files aligned with Langfuse. Command: `yarn prompts:check`.
- LLM connection sync (Langfuse) keeps LLM connection YAML aligned with Langfuse. Command: `yarn llm-connections:check`.
- IaC scan (Checkov via uvx) catches Terraform misconfigurations. Command: `yarn checkov`. Docs: https://www.checkov.io/2.Basics/CLI%20Command%20Reference.html and https://docs.astral.sh/uv/concepts/tools/
- Terraform drift visibility and reconciliation are manual through `.github/workflows/terraform-plan.yml` and `.github/workflows/terraform-apply.yml`. Apply uses a reviewed saved plan in the state bucket, a run-owned digest and GitHub environment approval.

CI covers the local checks in `yarn run check:ci`. The separate PR quality workflow may accept an explicitly reviewed exception; local quality commands remain strict. See [code quality checks](docs/engineering/code-quality.md).

### Check dependencies (Mermaid)

`yarn run check`

```mermaid
flowchart LR
  A["yarn run check"] --> B["lint (fix)"]
  B --> C["prettier (write)"]
  C --> D["test"]
  C --> E["build:all"]
  C --> F["docs:check"]
  C --> G["code:stats"]
  C --> H["prompts:check"]
  C --> I["llm-connections:check"]
```

`yarn run check:ci`

```mermaid
flowchart LR
  A["yarn run check:ci"] --> B["lint:check"]
  A --> C["prettier:check"]
  A --> D["test"]
  A --> E["build:all"]
  A --> F["docs:check"]
  A --> G["test:e2e"]
  A --> H["checkov"]
  A --> I["code:stats"]
  A --> J["prompts:check"]
  A --> K["llm-connections:check"]
```

PR CI workflow

```mermaid
flowchart LR
  A["PR CI (.github/workflows/ci.yml)"] --> B["Path detection"]
  B --> C["Reusable core CI (.github/workflows/ci-core.yml)"]
  C --> D["Code quality, tests, build, docs, E2E, Checkov, code stats"]
  C --> E["Prompts, LLM, Storybook, Docker"]
  B --> F["Path-filtered Windows desktop check"]
  B --> G["PR-only visual regression publishing"]
```

Deploy workflow (prod)

```mermaid
flowchart LR
  A["Deploy (.github/workflows/deploy.yml)"] --> B["Reusable core CI (.github/workflows/ci-core.yml)"]
  B --> C["Core checks + full desktop check (blocking)"]
  B --> D["Prompts, LLM, Storybook, Docker (advisory)"]
  C --> Z["CI complete"]
  D --> Z
  Z --> K["deploy-docs: publish docs"]
  K --> L["deploybackend: wait for drain, roll out, wait for ready"]
  L --> J["deploy-frontend: publish frontend"]
```

Production backend deployment waits for CI and docs publication. Frontend publication waits for backend success; docs publication can finish even if the backend later fails. The backend job waits for any older task that is still recording a meeting (bounded), rolls out a new task definition revision, waits for a ready worker on it and rolls back on failure. Meetings can start throughout. See [deployment](docs/deployment.md).

Sandbox deployment uses its own preflight, skips Checkov and allows unit test failures to continue. Its frontend, docs and backend jobs depend on that preflight, and frontend publication waits for the backend as in production. All three jobs use the Sandbox OIDC deployment role; site jobs restrict each session to its own publishing targets. Install the existing site policy before enabling them, as described in [Sandbox site publishing](_infra/README.md#sandbox-site-publishing). The Sandbox backend job runs the same deploy script as production.

Coverage update rule:

- After coverage improvements or coverage scope changes, round each threshold down to the nearest 10 and keep it in sync with `jest.config.ts`. Do not lower a threshold below its pre-PR value unless the coverage scope meaningfully expands, in which case reset to the new rounded baseline and call it out in the PR.

## Frontend

Portal sign-in reconnects expired sessions and returns to the requested page. It warns before leaving unfinished work. See [sign-in help](https://docs.chronote.gg/getting-started/#sign-in-to-the-portal).

- Vite + React 19 + Mantine 8 UI under `src/frontend/`, builds to `build/frontend/`.
- Public product docs use Docusaurus under `apps/docs-site`, builds to `build/docs-site/`.
- Routing/data/state: TanStack Router + TanStack Query + tRPC + Zustand.
- The public homepage at `/` opens the portal for signed-in visitors. Anyone can try the examples at `/#home`, compare recording limits at `/#plans` and see prices at `/upgrade` before signing in.
  - `/portal` opens Home with recent meetings and a quick chat. Follow up there or open the full conversation in Ask
  - `/portal/ask` opens your chat history across servers and a new private chat. Choose a server to narrow both history and meeting search
  - `/portal/meetings` opens My Meetings with All time results and a Load more control
  - `/portal/meetings/:serverId/:meetingId`
  - `/portal/settings` opens Personal settings for account-owned integrations
  - `/portal/select-server`
  - `/portal/server/:serverId/{library|ask|billing|settings}`
- Upgrade flow entry points live under `/upgrade`, `/promo/:code`, and `/upgrade/select-server` with a success page at `/upgrade/success`. See `docs/upgrade-flow.md` for details and planned short-link support.
- Successful Free-server meeting summaries and final notes can include a weekly Upgrade reminder with recorded time across saved meetings, more recording time and support for Chronote's operation, preserving the server and Basic plan selection.
- Deployed via GitHub Actions to S3 + CloudFront (see `_infra/` and `.github/workflows/deploy.yml`).
- Static hosting variables (frontend): `FRONTEND_BUCKET`, `FRONTEND_DOMAIN` (optional), `FRONTEND_CERT_ARN` (when custom domain is set).
- Static hosting variables (docs): `DOCS_BUCKET`, `DOCS_DOMAIN` (optional), `DOCS_CERT_ARN` (when custom domain is set).
- Allow the SPA to call the API by setting `FRONTEND_ALLOWED_ORIGINS` (comma-separated, e.g., CloudFront domain). CloudFront distribution outputs are emitted by Terraform.
- The public API uses an ALB by default. A [staged production tunnel](docs/production-api-tunnel.md) can take over the same `API_DOMAIN` after parallel validation. Keep `VITE_API_BASE_URL` and `https://api.<domain>/auth/discord/callback` on the public hostname.
- Local dev uses Vite proxying for `/auth`, `/user`, `/api`, and `/trpc` (tRPC).

## Architecture decision records

- ADRs live in `docs/` and use the existing format (see `docs/adr-20260106-voice-receiver-resubscribe.md`).
- Naming: `adr-YYYYMMDD-<slug>.md`.
- Required sections: Status, Date, Owners, Context, Decision, Consequences, Alternatives Considered, Notes.
- Create or update an ADR when a decision changes behavior, data contracts, or system structure.

## Backend / services

- Bot + API: Node 24.22.3, Express 5. API routes are modularized under `src/api/` (billing, guilds). New typed API surface is tRPC at `/trpc` (routers in `src/trpc/`).
- Voice capture: discord.js v14, @discordjs/voice/opus, prism-media.
- Transcription flow and tuning: `docs/audio-transcription.md`.
- Snippet ASR sends no prompt, and a language hint only when a server pins one; deterministic guards suppress hallucinated text on quiet or non-speech audio.
- Feature toggle evaluation checklist: `docs/feature-toggles.md`.
- OpenAI: gpt-transcribe for ASR (`models.transcription`), gpt-6.2-sol for notes, summaries, cleanup, corrections and image prompts, gpt-6.1-terra for Ask, the live voice responder and dictionary teaching, gpt-6-luna for the live gate, auto-record cancellation and image captions, DALL-E 3 for images. Per-role `models.*` settings, including production's global AppConfig pins, take precedence. `NOTES_MODEL` overrides notes generation only; other roles use their existing per-role settings.
- Deepgram: optional speaker separation for Chronote Desktop system audio (`DEEPGRAM_API_KEY` plus the default-off `transcription.diarization.enabled` flag).
- Text generation uses OpenAI's Responses API through one shared service for notes, corrections, Ask, live-voice text decisions, captions and dictionary suggestions. See the [Responses and model evaluation design](docs/superpowers/specs/2026-10-21-responses-meeting-evaluation-design.md) for request contracts and model comparisons.
- Prompt management and tracing: Langfuse for prompt versioning, tracing, and prompt sync scripts.
- Langfuse transcription traces attach compressed MP3 snippets (mono 16 kHz VBR, 8 MB cap) for observability.
- Billing: Stripe Checkout + Billing Portal; webhook handler persists GuildSubscription and PaymentTransaction in DynamoDB and handles payment_failed / subscription_deleted to downgrade appropriately (guild-scoped billing only).
- Sessions: Express sessions stored in DynamoDB `SessionTable` (TTL on `expiresAt`).
- Storage: DynamoDB tables include GuildSubscription, PaymentTransaction, StripeWebhookEventTable (idempotency with TTL), InteractionReceiptTable (interaction idempotency with TTL), ActiveMeetingTable (active meeting lease ownership with TTL), AccessLogs, RecordingTranscript, AutoRecordSettings, ServerContext, ChannelContext, DictionaryTable, UserSpeechSettingsTable, MeetingHistory, MeetingShareTable, AskConversationTable, SessionTable, InstallerTable, OnboardingStateTable, and FeedbackTable. Transcripts and audio artifacts go to S3 (`TRANSCRIPTS_BUCKET`).

### Stripe webhook testing (local)

1. Install the Stripe CLI and authenticate: `stripe login`.
2. In one terminal, start the webhook forwarder and copy the webhook signing secret it prints:
   - `yarn stripe:listen`
   - Set `STRIPE_WEBHOOK_SECRET` to the secret value for local testing.
3. In another terminal, send fixture events:
   - `yarn stripe:trigger:checkout`
   - `yarn stripe:trigger:invoice-paid`
   - `yarn stripe:trigger:invoice-failed`
   - `yarn stripe:trigger:subscription-updated`
   - `yarn stripe:trigger:subscription-deleted`

Notes:

- CLI triggers emit fixture events. For end-to-end metadata (guild_id, discord_id), run a real checkout from the UI and complete the Stripe test flow.
- The webhook route expects a raw request body (`express.raw`) for signature verification, so it must be mounted before `express.json()` (already wired in `src/webserver.ts`).

## Infrastructure

- Terraform in `_infra/` provisions ECS/Fargate bot, Dynamo tables, transcripts bucket, SessionTable, the static frontend (S3 + CloudFront with OAC, SPA fallback), and the docs site (S3 + CloudFront with OAC).
- See [infrastructure notes](_infra/README.md#changing-worker-capacity-and-operating-costs) for the optional worker platform, storage, alerts, indexed reads and encrypted parameter references. [Park Sandbox](_infra/README.md#parking-a-non-production-environment) when testing finishes.
- Runtime secrets for ECS are stored in **AWS Secrets Manager** and referenced by the task definition (see `_infra/README.md`).
- Hosted desktop recorder routes are open to any signed-in account, gated by desktop OAuth token scopes rather than an allowlist. Desktop recordings use segmented upload state in DynamoDB plus S3 audio objects.
- Desktop productization and release gates are documented in `docs/desktop-productization.md`.
- Helpers: `yarn terraform:init | plan | apply`.
- IaC scanning: `yarn checkov` (Checkov) locally; also runs in CI.

### GitHub personal access token rotation

Terraform uses a GitHub provider to manage the Actions environment and variables for this repo. Rotate the PAT when it expires or after moving the repo to a new org.

1. Generate a fine-grained token using the GitHub URL template (pre-fills the form):

   ```text
   https://github.com/settings/personal-access-tokens/new?name=Chronote+Terraform&description=Terraform+GitHub+provider&target_name=Chronote-gg&expires_in=90
   ```

2. In the token UI, set **Repository access** to **Only select repositories** and choose `Chronote` (manual step), then grant these **Repository permissions**:
   - **Actions**: Read (Terraform reads environments).
   - **Administration**: Read and write (Terraform creates/updates environments).
   - **Environments**: Read and write (Terraform manages environment variables).
   - **Metadata**: Read (Terraform reads repo metadata).
3. Set the new token in the active Terraform vars file:
   - `_infra/terraform.tfvars` for prod.
   - `_infra/terraform.staging.tfvars` if you use a separate staging var file.
4. Re-run `yarn terraform:plan` and `yarn terraform:apply` (or `terraform -chdir=_infra plan` and `terraform -chdir=_infra apply`) to confirm the GitHub provider can read `Chronote-gg/Chronote` and update Actions env variables.

### Observability (hosted)

CloudWatch alarms and SNS provide hosted operational monitoring and
notifications. Chronote uses PostHog for product analytics.

### Observability (local)

- `yarn observability:up` → starts local Prometheus (scrapes `host.docker.internal:3001/metrics`) and Grafana on :3000 with a pre-provisioned Prom datasource.
- `yarn observability:down` to stop.

## Code quality checks

Set up the pinned shared tool checkout with `QUALITY_RATCHET_HOME`, then run `yarn check:quality` before committing. The pinned BASIC-BIT/quality-ratchet action and local CLI use Chronote's `quality-ratchet.json` to prevent new duplication, complex functions, and oversized files relative to Git history, including tests. See the [policy and PR exception process](docs/engineering/code-quality.md).

### Diagnostic statistics with scc and lizard

Setup:

- Install scc (Windows): `choco install scc` (run in an elevated shell).
- Install lizard: `python -m pip install lizard`
- Run: `yarn code:stats`

## Contribution

Contributions are welcome! Open an issue or PR with ideas or improvements.

## License

AGPL-3.0-or-later.
