# Changelog

All notable changes to Nora are documented here. Each entry summarizes the
corresponding [GitHub release](https://github.com/solomon2773/nora/releases),
which carries the full notes and verification details.

## [v2.0.0](https://github.com/solomon2773/nora/releases/tag/v2.0.0) — 2027-01-02

Nora no longer includes billing, and every limit is now optional. The Stripe integration that agents
use is unchanged. This release also carries nine contributions from @IshaanNene and a dependency refresh. Read
the upgrade notes before updating: they cover what to cancel in Stripe and how to keep your current
limits.

### Upgrade notes

- **Stripe keeps charging until you cancel.** Nora no longer talks to Stripe. Cancel existing
  subscriptions there. Nora logs a warning at startup while uncanceled ones remain in its database,
  and keeps the old records.
- **`MAX_AGENTS` is now each user's limit.** It used to be 3 agents per user unless an administrator
  changed it. Set `MAX_AGENTS=3` to keep that.
- **Blank limits now mean no limit.** This covers `MAX_VCPU`, `MAX_RAM_MB`, `MAX_DISK_GB`,
  `MAX_AGENTS`, `NORA_BACKUP_LIMIT_PER_AGENT`, and `NORA_BACKUP_STORAGE_MB`. Set them if people you
  do not know can sign up.
- **Log retention in hosted mode** is `NORA_LOG_RETENTION_CEILING_DAYS` (30 days by default) instead
  of a value per plan. Set it to `90` before upgrading if you kept logs that long.
- **API clients:** `GET /limits` replaces `GET /billing/subscription`, and a reached limit returns
  `403` with a `code` instead of `402`.

The [upgrade guide](https://docs.norafleet.ai/guides/upgrades) has the full list.

### Added

- **Optional limits in both platform modes.** Operators can limit CPU, memory, and disk per agent,
  and agents and backups per user. Administrators can set a different agent or backup limit for one
  user. Users see their limits and usage under **Settings → Usage & Limits**.

### Changed

- **Users choose their agent's size in hosted mode,** within the operator's limits, instead of always
  getting the platform default.
- **Copies of an agent follow the current size limits.** A copy used to keep the size of its source.
- **`PLATFORM_MODE=paas` is now called hosted mode** and only controls safety checks for instances
  that strangers can sign up to.
- **Dependency refresh across all workspaces,** including Next.js 16.5, React 19.3.1, Express 5.3,
  BullMQ 6.9, and OpenTelemetry 0.223. It clears the high advisories in `js-yaml` and `ws`.
- **The admin Queue and Health pages are fully localized** in Spanish, French, and Simplified and
  Traditional Chinese. Contributed by @IshaanNene (#531).

### Fixed

- **A stopped command no longer counts as still running.** After Nora stopped a timed-out command in
  an agent, it could report that the command was not confirmed stopped, because the exited process
  had not been cleaned up by the system yet. Nora now checks whether the process is really running.
- **Testing an alert rule only notifies that rule's channels.** A test used to reach every other
  matching rule too. Contributed by @IshaanNene (#547).
- **Budget alerts fire again after spending falls** and then rises past the threshold. Contributed by
  @IshaanNene (#530).
- **Workspace and fleet cost totals are rounded once,** so many small costs no longer disappear.
  Contributed by @IshaanNene (#548).
- **Updating a schedule checks its prompt,** so a schedule can no longer be saved in a state where
  every run fails. Contributed by @IshaanNene (#549).
- **CLI:** `agents start`, `stop`, `restart`, and `redeploy` work again, `monitoring tail` no longer
  drops events, `agents versions` shows the ids that `rollback` needs, and `--help` prints help
  instead of running the command. Contributed by @IshaanNene (#528, #529, #550, #551).

### Removed

- **Billing:** Stripe checkout, customer portal, webhook, plans, plan settings, and the `stripe`
  package, along with the `BILLING_ENABLED` and `STRIPE_*` settings.
- **The pricing page.** Its address redirects to the home page.

## [v1.23.0](https://github.com/solomon2773/nora/releases/tag/v1.23.0) — 2026-11-21

Observability release. Nora gains a full logging and tracing control plane — opt-in encrypted
log collection with search and export, OTLP trace ingest, and Runtime/Traces lenses in the
operator dashboard — alongside a six-bug community fix batch (thanks @rileydev and
@abhiishek-sharma) and a security dependency sweep that clears every open critical and high
advisory. Read the upgrade notes below before updating: this release adds two required secrets
and runs a one-way workspace-link migration.

### Added

- **Logging and tracing control plane.** Agent output is collected (opt-in), encrypted, and
  stored in S3/R2-compatible object storage with retention sweeping, search, export, deletion,
  and recovery; agents can emit OTLP traces into the same plane. The operator dashboard's Logs
  page gains Runtime and Traces lenses (including a trace waterfall), workspaces control
  retention, and the admin dashboard gains Log Collection, Log Storage, and Log Recovery
  surfaces. Collection is **off** until an admin turns it on; `setup.sh`/`setup.ps1` ask during
  install and upgrade. Kubernetes installs get Helm parity with chart guards. See the
  [logging guide](https://docs.norafleet.ai/guides/logging) for the full feature.

### Upgrade notes — logging control plane

- **An agent now belongs to at most one workspace.** On first start after upgrading, any agent
  linked to more than one workspace keeps its **oldest** link; the others are removed and each
  removal is recorded in the `events` table (`type = 'workspace_agent_link_removed'`, with the
  agent, workspace, and role in `metadata`). The removal cannot be undone, so check first:

  ```sql
  SELECT agent_id, count(*) AS workspaces
  FROM workspace_agents
  GROUP BY agent_id
  HAVING count(*) > 1;
  ```

  No rows means nothing is removed. Otherwise, decide which workspace should keep each agent
  before upgrading.

- **Log collection is off after an upgrade until you turn it on.** It stores agent output on
  disk, so Nora does not enable it for you. `setup.sh --update` and `setup.ps1` ask three
  questions (on or off, days to keep, disk cap; a bare Enter means off) when run from a terminal
  on an install that has no `NORA_LOG_ENABLED` yet. The one-click upgrade and unattended runs
  cannot ask, so they leave it unset and collection stays off. Fresh installs ask during setup.
  To turn it on later, use **Settings → Log Collection** in the admin dashboard (a banner points
  there until someone decides), or set `NORA_LOG_ENABLED=true` in `.env` and restart
  `worker-provisioner`. Turning collection off while logs exist asks whether to keep or delete them.
- **New required secrets:** `NORA_LOG_ENCRYPTION_KEY` and `NORA_OTLP_INGEST_SECRET`. `setup.sh`,
  `setup.ps1`, and one-click upgrades generate them (this does not turn collection on); if you
  upgrade by pulling and restarting manually, add them to `.env` first. Without
  `NORA_LOG_ENCRYPTION_KEY`, log segments are not persisted once collection is on.
- **Helm:** once log collection is enabled (`backendEnv.NORA_LOG_ENABLED=true`),
  `backendEnv.NORA_LOG_STORAGE` must be `s3` or `r2` (the chart refuses to render with `local` or
  unset), and `workerProvisioner.replicas` must stay `1`. An install that never enables logging
  needs no log storage settings.

### Fixed

- **Advisory-lock sessions work through pooled Postgres endpoints.** Provider writes, demo
  activation, and the worker's provisioning locks bounded their lock waits with a
  `-c lock_timeout=` connect-time startup parameter, which transaction poolers (for example
  Neon's pooled URLs) reject outright — so after upgrading past v1.17.0, provider changes and
  deploy finalization failed silently against a pooled `DATABASE_URL` while the API booted
  healthy. The bound is now applied as a session-scoped `set_config` right after connecting,
  the same pooler-safe mechanism the migration runner already used. Session-level advisory
  locks still work best on a direct (unpooled) connection; the environment-variable docs now
  say so next to `DATABASE_URL`. Reported with a full diagnosis by @rileydev (#453).
- **Remote-docker Hermes agents now return the `connect` block** (runtime API URL and key,
  dashboard URL and basic-auth credentials) from `GET /api/agents/:id/hermes-ui`, built from the
  host and published ports the worker persisted at deploy time. Previously only local-Docker
  agents returned it, leaving no control-plane path to recover a remote agent's runtime
  credentials. When the placement supports a connect block but the key cannot be resolved, the
  response now carries an explicit `apiKeyIssue` reason instead of a silently null credential.
  Reported with a full diagnosis by @rileydev (#456).
- **Remote Hermes deploys publish the runtime port correctly.** `RemoteHermesBackend` imported
  `HERMES_RUNTIME_PORT` from a module that never exported it, so the runtime port binding was
  built under the literal key `"undefined/tcp"` — Docker rejects the create request and the
  readiness probe could never pass. The constant is now exported from the shared contracts
  module and all four previously drifted copies import it. Reported with a full diagnosis by
  @rileydev (#450).
- **The deploy picker offers remote Docker hosts for every runtime family that supports them.**
  Registered remote hosts were injected for the openclaw family only, so a Hermes agent could
  not be deployed to a remote host from the dashboard even though the API supports it. The
  picker now gates on the backend catalog's own support signal, and host targets carry the
  correct runtime family. Reported with a full diagnosis by @rileydev (#455).
- **A mixed-case `DEFAULT_ADMIN_EMAIL` no longer seeds an admin account that can never log
  in.** The bootstrap seed trimmed but did not lowercase the address, while login normalizes
  with trim + lowercase. Contributed by @abhiishek-sharma (#451).
- **Compose-network detection fails closed on ambiguity.** On a Docker host running several
  Compose projects, all three detection strategies picked the first `*_default` match in
  enumeration order, so agents could silently attach to the wrong project's network. With more
  than one candidate, detection now refuses to guess (logging the candidates) and agents fall
  back to the default bridge with published ports — predictable instead of silently wrong. The
  new `NORA_COMPOSE_NETWORK` variable names the platform network explicitly and is consulted
  before any heuristic. Reported by @rileydev (#452).

### Changed

- **Security dependency sweep across all workspaces**, clearing every open critical and high
  advisory: Next.js 16.4.6 (all three frontends), nodemailer 10.6, undici 7.30, body-parser
  2.4.0, proxy-addr 2.0.8, handlebars 4.7.10, the legacy transitive js-yaml copy to 3.15.2,
  @grpc/grpc-js 1.14.7, ip-address 10.7.6, follow-redirects 1.16.3, source-map-js 1.2.4, sharp
  0.35.5, @modelcontextprotocol/sdk 1.32 (with hono 4.13.19 and @hono/node-server 2.1), zod
  4.6, fast-uri 3.1.9, and the agent-runtime dev toolchain to vite 8.3.8 / vitest 5.1.
  `npm audit --omit=dev --audit-level=high` is clean in every workspace; the deliberate
  sanitize-html hold (moderate; its fix requires an ESM-only htmlparser2 the Jest sandbox
  cannot load) remains in place.

## [v1.22.0](https://github.com/solomon2773/nora/releases/tag/v1.22.0) — 2026-09-16

Admin localization and dependency refresh release. The remaining top-level admin dashboard
pages — Overview, Audit, and Users — are now fully localized, and the dependency baseline
moves forward across all workspaces.

### Added

- **Admin Overview, Audit, and Users pages are localized** into Spanish, French, Simplified and
  Traditional Chinese. All visible copy routes through the shared `useI18n().t()` dictionary with
  placeholder-based sentence templates, and React-rendered copy that mixes translations with
  dynamic backend values is shielded from the static DOM localizer so switching languages can no
  longer overwrite live metrics, pagination, or limit summaries. Closes #255, #248, and #253.
  Contributed by @Amidwestnoob.

### Changed

- **Dependency refresh across all workspaces:** React 19.3, Next.js 16.3.4, Jest 30.5,
  Playwright 1.63, OpenTelemetry SDK 2.11 / exporters 0.222, bullmq 6.3.4, js-yaml 4.3.2,
  nodemailer 9.1.1, hono 4.13.7, and vitest 5 (agent-runtime dev suite), plus the CodeQL actions
  at v4.38.0.

## [v1.21.0](https://github.com/solomon2773/nora/releases/tag/v1.21.0) — 2026-09-07

Domain migration release. The hosted platform moves from `nora.solomontsao.com` to
**norafleet.ai**, and the documentation site from `noradocs.solomontsao.com` to
**docs.norafleet.ai**. Old URLs keep working through edge redirects (301, with
method-preserving 308 for `/api/*`).

### Changed

- **Platform domain → norafleet.ai** across every product-owned surface: marketing SEO
  (canonical/OG URLs, sitemap, robots, JSON-LD), legal pages, installers, in-product
  documentation links, Agent Hub template guides, MCP server metadata, press kit, and the
  Cloudflare launch runbook. Contact addresses move to `privacy@` / `legal@` /
  `support@norafleet.ai`.
- **Agent Hub default URL → `https://norafleet.ai`.** New append-only migrations update the
  column default and migrate settings rows still pointing at the old default; operators who
  configured a custom hub URL are untouched. Self-hosted installs pointed at the old hosted
  hub keep working via the API-path 308 redirect.
- **Kubernetes managed-env tracking annotation renamed** to `norafleet.ai/managed-env-names`
  with a read-compatibility fallback: Deployments provisioned under the legacy
  `nora.solomontsao.com` key are read correctly and rewritten to the new key on their next
  env update, so no fleet state is lost.

## [v1.20.0](https://github.com/solomon2773/nora/releases/tag/v1.20.0) — 2026-09-06

Deploy-status integrity and signup control release. Every backend write that could still overwrite
an agent's `deploying`/`queued` lifecycle status is now compare-and-swap guarded, closing the
remaining window in the v1.19.0 race class. Self-hosted operators can now disable public signup at
runtime, and the CLI gains monitoring-event filters.

### Added

- **`SIGNUP_ENABLED` runtime signup control.** Setting `SIGNUP_ENABLED=false` blocks public
  password signup and new-OAuth account creation at the backend while existing users keep logging
  in; the marketing site hides signup entry points only on an explicit disabled flag (fail-open, so
  a transient API failure or an older backend never strips CTAs), and both setup scripts persist
  the choice. The signup gate runs before rate limiting, and the backend warns at boot when signup
  is disabled on an empty database.
- **CLI monitoring-event filters.** `nora monitoring events` accepts `--search`, `--type`,
  `--from`, and `--to` to narrow the event stream from the terminal.
- **Admin Remote Hosts pages are localized** into Spanish, French, Simplified and Traditional
  Chinese, with an AST-based contract test that fails if untranslated copy is added to those pages.
  Contributed by @be-student.

### Fixed

- **Log/exec stream liveness writes no longer clobber a deploying agent.** Every status write from
  the exec and log stream paths, agent routes, admin routes, and the gateway proxy is now
  compare-and-swap guarded on the observed status (`deploying` and `queued` excluded), and the
  in-memory status mirror updates only when the database row actually changed. Contributed in part
  by @MichaelAtram.
- **Status reconciliation refuses to overwrite deploy-lifecycle states**, so a stale health
  snapshot arriving mid-deployment can no longer flip an agent out of `deploying` and trigger the
  cleanup path that destroys its replacement runtime.
- **`setup.ps1` preserves the last environment assignment** when rewriting `.env` on Windows.

### Changed

- **CI runs the frontend-marketing unit suite** in the compose pipeline, the OpenAPI drift test
  now covers the `hermes-skills` routes in both directions, and `agentHubSafety` and `releaseInfo`
  gained dedicated unit tests.

## [v1.19.0](https://github.com/solomon2773/nora/releases/tag/v1.19.0) — 2026-09-01

Redeploy data-integrity release. Redeploying an agent could delete the durable state it was supposed
to preserve — under concurrency for Hermes, and on every redeploy for OpenClaw on Docker and for
Kubernetes. Upgrade before your next redeploy.

### Fixed

- **A failed redeploy no longer deletes the agent's data.** Durable agent state is keyed by agent id,
  not container id, so the cleanup that removed a failed replacement runtime was also removing the
  state of the agent it was replacing — and the queued retry then rebuilt the runtime against an
  empty volume, leaving an agent that looked healthy with none of its configuration. Deployment
  cleanup now preserves state for any agent that still exists; removing it belongs solely to agent
  deletion, which already runs under the same per-agent provision lock. That also protects an agent
  whose runtime a newer deployment has already taken over.
- **OpenClaw on Docker keeps `/root/.openclaw` across a redeploy**, and **Kubernetes keeps its state
  claim**. `preserveState` was implemented only in the Hermes adapter, so the redeploy path's request
  to preserve was a silent no-op for both — every OpenClaw Docker redeploy discarded the agent's
  state root, and every Kubernetes redeploy deleted its PersistentVolumeClaim.
- **A failed container create no longer removes volumes it did not create.** `create()` now cleans up
  only the volumes it brought into existence, so a transient failure during a replacement cannot
  erase state that predates it.
- **A slow Hermes restart no longer destroys a healthy runtime.** Reapplying saved model
  configuration and channels restarts Hermes and waits for its runtime API; a container slow to come
  back — several concurrent redeploys contending for one host — used to fail the whole deployment.
  The reseed is now warn-only, matching the OpenClaw channel reseed beside it, and the agent is left
  in `warning` with an `agent_deployed_degraded` event naming what did not apply. A runtime that is
  genuinely unreachable still fails through the readiness barrier as before.

### Changed

- **Backend adapters preserve durable state by default.** `preserveState` previously had to be passed
  to keep data, so any caller that omitted it deleted an agent's volumes. Omitting it now leaks a
  volume — recoverable — instead of destroying configuration, which is not; only an explicit
  `preserveState: false` removes state. `containerManager.destroy` still defaults to removing state,
  so deleting an agent is unchanged. The requirement is now documented on `ProvisionerBackend.destroy`
  and in the backend adapter README so a new adapter cannot drop it silently.

## [v1.18.0](https://github.com/solomon2773/nora/releases/tag/v1.18.0) — 2026-08-27

Reliability and supply-chain hardening release: agents that previously needed manual repair now come
up working (Hermes gateway auth, remote-docker connection details), stranded database locks no longer
wedge deploys and provider saves, backups stay restorable after their agent is deleted, and the
installer stops building runtimes you declined. Dependency, secret, and code scanning are now wired
end to end.

### Added

- **Account-level backups**: a backup now outlives the agent it came from. New account routes
  (`GET /backups`, `GET /backups/{id}/download`, `DELETE /backups/{id}`,
  `POST /backups/{id}/restore`) list every backup you own, report whether the source agent still
  exists, and restore an orphaned backup into a new agent. The service layer already supported
  agent-less backups — only the routing was missing.
- **Runtime opt-out during setup**: `setup.sh` and `setup.ps1` now ask whether you want OpenClaw
  rather than assuming it, carry forward the runtime families already recorded in `.env` on re-runs
  (previously they were pinned off, silently discarding earlier choices), only offer NemoClaw when
  OpenClaw is enabled, and skip building images for runtimes you declined.
- **CLI JSON output**: the `agents` and `monitoring` commands can emit JSON for scripting and
  automation. Thanks to @har5h1tha.
- **Dependabot configuration**: `.github/dependabot.yml` covers all eleven npm manifests plus GitHub
  Actions. Two workflows already delegated remediation to Dependabot, but no configuration existed
  for it to act on.

### Fixed

- **Hermes agents no longer 401 out of the box**: the runtime bootstrap reconciles `API_SERVER_KEY`
  into the Hermes environment before the gateway starts, so a freshly deployed agent is reachable
  without hand-editing it. Reconciliation is best-effort and can never stop the runtime from
  starting.
- **Stranded advisory locks no longer wedge deploys and provider saves**: PostgreSQL advisory-lock
  acquisitions now run under an explicit `lock_timeout` and surface a clean timeout instead of
  blocking forever, and long-held locks are released by a hold watchdog. Applied to LLM provider
  saves, agent routes, the provisioner worker, and dedicated-session deployment locks.
- **Agent migration drafts no longer erase their own id**: the draft preview stopped emitting a null
  `id` that overwrote the real row value.
- **remote-docker agents report a reachable host**: gateway and runtime endpoints now point at the
  registered host rather than the Docker daemon's internal view of itself.
- **Agent runtime consoles resolve through workspace membership**, so workspace members can reach
  the consoles they are entitled to. Thanks to @MichaelAtram.
- Embeds with no resolved role are denied instead of being treated as owner.
- Closed the request-forgery gaps CodeQL flagged in the dashboards, pinning the validated origin
  instead of returning a bare path.
- Admin form fields announce their label instead of label plus hint to screen readers.

### Security

- **Repo-wide secret scanning** runs in the blocking `Security gate` alongside the existing config
  linter, matching provider credential formats and Nora's own secret keys by assignment — with no
  generic entropy heuristics, so it stays quiet enough to be trusted.
- **CodeQL coverage widened to every shipped package**, including `cli/` and `mcp-server/`, which
  were previously unscanned.
- Pinned `sanitize-html` to 2.17.5 (2.17.6+ pulls an ESM-only `htmlparser2` that Jest cannot load)
  and made the `postcss` override self-referencing so installs stop failing.

### Infrastructure

- The Kubernetes Kind smoke test runs in CI as a dispatch-only job and reports what it found, and it
  validates `@kubernetes/client-node` 2 compatibility.
- The Playwright runner image is derived from the installed package, so the runner and library can no
  longer drift apart.

## [v1.17.0](https://github.com/solomon2773/nora/releases/tag/v1.17.0) — 2026-08-08

Hermes feature release: a complete skills pipeline (browse the Skills Hub, curate an instance
library, pre-install at deploy, manage per-agent, survive redeploys), Agent Hub support for Hermes
templates (publish and install preconfigured Hermes agents), durable local Docker Hermes state, and
dashboard login credentials on the Connect card.

### Added

- **Hermes Skills**: browse and search the aggregated Hermes Skills Hub index (~90k skills across
  ClawHub, skills.sh, and other registries) from a new per-agent **Skills** tab; install and remove
  skills on a running agent with job tracking and drift statuses (healthy / missing / orphaned);
  select skills during deploy via a dedicated picker step; saved skills reinstall automatically on
  every redeploy. Installs run through the Hermes CLI so its built-in security scanner always
  applies.
- **Skills Library**: an instance-level curation tier — pin hub skills once and they surface first
  in both the deploy picker and the per-agent Skills tab.
- **Agent Hub Hermes templates**: publish a running Hermes agent as a hub listing (live workspace
  capture with integration artifacts and dotfiles excluded, skills and model configuration carried
  as metadata — provider credentials are never included) and install listings as new Hermes agents
  (workspace materialization, skills and model replay on first boot). Hub cards and detail pages
  show runtime-family badges with filtering, and `runtime_family` round-trips through hub
  federation.
- The Hermes Connect card now surfaces the dashboard login credentials (username in the clear,
  password and API key masked behind reveal toggles); credentials rotate on redeploy.
- Local Docker Hermes agents keep `/opt/data` (workspace, skills, configuration) on a named volume
  that survives redeploys and image updates. Community contribution — thanks @mikelmao.

### Changed

- Sharing an agent to the Agent Hub now validates the runtime family server-side; unknown or
  disabled families are rejected instead of producing an empty template.
- Agent Hub documentation now describes the actual authorization model (browse/install for any
  signed-in user, publish for the agent owner, moderation for platform admins) with
  workspace-scoped permissions noted as roadmap.
- Dependency refresh: `ip-address`, `hono`, `fast-uri`, `sanitize-html`, and `js-yaml` advisories
  cleared across services.
- Release metadata advances the Gemini extension manifest to `1.17.0` and the Helm chart to `0.8.0`
  with application version `1.17.0`.

### Fixed

- Versioned boot migrations are strictly append-only again: a mid-array insertion introduced during
  this cycle (never released) would have failed startup on existing databases; ordering is restored
  and the append-only contract is now documented at the insertion point.

## [v1.16.6](https://github.com/solomon2773/nora/releases/tag/v1.16.6) — 2026-07-24

Terminal/Logs connectivity, Hermes dashboard access, and CI/dependency hardening patch: agent
terminal and log streaming reach the runtime again for every agent, the Hermes Web UI authenticates
on the hardened image, and advisory auditing moves off the per-pull-request gate so a newly published
upstream advisory no longer blocks unrelated changes.

### Added

- The Hermes dashboard now authenticates via HTTP basic-auth, so its Web UI works on the hardened
  image instead of being unreachable.
- Local Docker Hermes agents can now be reached through an external connect flow.
- `nora workspaces list --json` emits machine-readable output for operator automation and scripting.

### Changed

- Agent gateway global and mutation rate-limit caps are now environment-configurable
  (`GLOBAL_RATE_LIMIT_MAX` / `GLOBAL_RATE_LIMIT_WINDOW_MS`, `MUTATION_RATE_LIMIT_MAX` /
  `MUTATION_RATE_LIMIT_WINDOW_MS`), so single-source-IP deployments — CI and browser E2E behind one
  localhost address, or a shared reverse proxy — no longer self-throttle into HTTP 429 cascades.
  Production defaults are unchanged at 1000 requests per 15 minutes and 60 mutations per minute per
  IP.
- npm advisory auditing now runs as a daily scheduled sweep with Dependabot remediation instead of a
  per-pull-request blocking check. Because `npm audit` resolves against the live advisory database,
  an unrelated newly published advisory no longer fails every open pull request; the blocking
  Security gate retains the deterministic sensitive-config scan, license-policy, and infra-validation
  checks.
- Backend unit-test coverage expands to the audit-source and API-token helpers, and the integrations
  documentation index now links the existing per-provider guides.
- Release metadata advances the Gemini extension manifest to `1.16.6` and the Helm chart to `0.7.6`
  with application version `1.16.6`.

### Fixed

- Agent Terminal and Logs now connect to the runtime. The nginx `/api/ws/` location used a variable
  `proxy_pass` that does not append the matched location remainder, so `/api/ws/exec/{id}` and
  `/api/ws/logs/{id}` reached the backend as a bare `/ws/` and matched no upgrade handler; the
  WebSocket upgrade hung and surfaced as `--- Session ended ---` in the Terminal and
  `Waiting for logs...` in Logs. The full `/ws/...` path is now reconstructed with a regex capture
  and applied to both the local and E2E nginx configurations. This affected every agent, not only
  Hermes.
- The provisioner worker now resolves backend adapters from `/app/backends` in the production image
  instead of failing to locate them.
- Hermes Docker deployment no longer fails after its readiness probe times out, and the fix is
  ported to the Kubernetes backend.
- High-severity npm advisories are cleared across services, including the `postcss` path-traversal
  advisories reached transitively through `sanitize-html` in `agent-runtime` and through the build
  toolchain in the dashboards.

## [v1.16.5](https://github.com/solomon2773/nora/releases/tag/v1.16.5) — 2026-07-19

Activation, Remote Docker administration, extension safety, and operator-readiness patch: the
first-run path is browser-proven, configured bootstrap credentials fail closed, deployment targets
cannot silently fall back to local Docker, and release/deploy automation preserves exact commit
provenance.

### Added

- Self-hosted platform admins can now register and manage control-plane-owned Remote Docker hosts
  from Admin, including connection testing, configuration and masked credential updates, enablement,
  guarded SSH host-key reset, and confirmation-gated deletion. Personal/operator hosts remain masked
  and read-only in the Admin fleet, while platform hosts survive deletion of the admin who created
  them.
- Platform hosts start restricted and can grant access to all accounts, direct users, reusable
  admin-managed user groups, or workspaces. Admin now includes user-group create, rename, delete, and
  versioned membership management; workspace viewers can see granted hosts while editors and above
  can deploy, and version checks prevent concurrent access edits from silently overwriting one
  another.
- Browser E2E coverage now proves signup, HttpOnly cookie handoff, Getting Started demo activation,
  worker-backed deployment, running state, and the first rendered OpenClaw chat response in one
  operator journey.
- External Issues, ready-for-review pull requests, and Discussions receive a least-privilege queue
  acknowledgement; drafts enter the queue only when marked ready, and a scheduled audit reminds the
  maintainer at day twelve and fails visibly when an open thread exceeds the fourteen-day
  human-response target.
- A task-oriented Remote Docker guide now provides the shortest path from private-network and SSH
  prerequisites through registration, host-key pinning, deployment, lifecycle validation, and
  troubleshooting, while linking to the complete backend security and recovery reference.

### Changed

- Bootstrap-admin validation is aligned across the backend, Bash installer, and PowerShell
  installer. Password input is hidden, malformed/placeholder email and placeholder/default-derived
  passwords are rejected, Compose-sensitive password characters round-trip literally, and an
  invalid configured account on an empty database stops startup before the API listener binds.
  Hosted PaaS now also requires explicit bootstrap credentials and cannot expose public first-admin
  claim; self-hosted operators may still leave both values blank for the local claim flow.
- Hosted PaaS signup now fails closed unless Turnstile or reCAPTCHA is fully configured; self-hosted
  operators retain the explicit `none` option alongside burst and daily signup limits.
- Production deploys now skip automatic publication for untagged commits, require version overrides
  to point at the exact target commit, revalidate release/default-branch provenance after environment
  approval and on the remote host, check out the immutable CI-validated commit rather than a branch
  that can advance during approval, and base64-transport remote configuration instead of embedding
  repository/environment values in a shell command.
- PaaS production deploys now refuse to rebuild the stack unless the selected Turnstile or reCAPTCHA
  provider has both its public site key and server secret. The public homepage keeps strict browser
  revalidation while publishing a separate five-minute, homepage-only Cloudflare edge-cache policy;
  authenticated, signup, dashboard, and API routes remain dynamic.
- Docker image publication now runs the CI gate from the immutable workflow commit, builds only the
  resolved target SHA, and derives the `sha-*` image tag plus OCI revision label from that same
  commit instead of a moving ref or workflow-event SHA. `latest` moves only in a non-cancelable,
  globally serialized promotion job that rechecks the current default-branch head after immutable
  publication completes. Registry write permission is limited to the publish/promotion jobs and the
  target must remain on protected default-branch history.
- Trusted CodeQL runs now evaluate the exact commit analysis artifact and fail on every
  non-dismissed high or critical result, even if the default branch advances and later fixes the
  finding before the gate finishes.
- The root Apache-2.0 license text is restored to the canonical form so repository hosts and
  compliance tooling can identify it reliably; project attribution now lives in `NOTICE`.
- npm, Helm, and MCP Registry publication now resolve one stable published product tag, require its
  immutable commit on protected default-branch history, wait for exact-SHA CI, and revalidate after
  protected-environment approval. Privileged jobs consume validated artifacts instead of executing
  release-target code; downloaded kubeconform and MCP publisher assets are verified against pinned
  checksum manifests before execution.
- The protected Proxmox hardware gate now requires an exact OpenClaw package version, verifies
  template SHA256 values before and after the lifecycle smoke, and emits a nonsecret qualification
  artifact containing the candidate, PVE/target tuple, cell results, and cleanup evidence.
- Backend adapter scaffolds fail explicitly for lifecycle, telemetry, logs, and exec operations;
  extension validation and CI now cover provider strategy registration, tests, docs navigation, and
  the complete nine-method adapter contract.
- The platform-host Admin flow is self-hosted-only and fails closed until `/api/config/platform`
  verifies `selfhosted`. PaaS or unverified Admin pages hide credential and mutation controls, while
  hosted-mode APIs reject Remote Docker registration and management. Durable lifecycle work resolves
  credentials from the persisted agent owner rather than the admin or collaborator initiating an
  operation.
- Worker images cache bounded backend dependency installs before source copies, Cloudflare launch
  guidance now documents the exact cache/security rollout checks, and Mintlify metadata, exclusions,
  and SEO configuration are aligned with the current public docs surface.
- The quickstart reflects the current runtime/target/sandbox and optional OpenClaw skills flow.
- Release metadata advances the Gemini extension manifest to `1.16.5` and the Helm chart to `0.7.5`
  with application version `1.16.5`.

### Fixed

- External runtime adoption now rejects short, oversized, whitespace-bearing, or control-bearing
  gateway credentials before storage and rechecks legacy adopted rows before gateway use. In-memory
  connection-pool keys contain only the agent and logical endpoint, while credential rotation is
  detected with constant-time comparison instead of hashing the credential into the key.
  Paired-device derivation remains protocol-compatible with existing managed runtimes.
- Nonempty unknown runtime families, deploy targets, execution-target ids, and sandbox profiles now
  fail with a stable client error across shared runtime fields, deploy/redeploy paths, Agent Hub
  templates, and the provisioner instead of being normalized to OpenClaw, local Docker, or the
  standard sandbox. Contradictory target/id tuples and unsupported runtime/sandbox combinations are
  terminal worker errors; legacy Hermes and NemoClaw metadata remains on its explicit compatibility
  path.
- Workspace API keys now remain inside their exact workspace across agent lists and mutations,
  gateway, NemoClaw, ClawHub, monitoring, event, and cost surfaces. New non-Remote agents are
  atomically assigned to the key workspace; agent export/live-filesystem access, Remote Docker
  operations, migration drafts, demo activation, user-global LLM-provider credentials, and platform
  performance records are session-only. Explicit API credentials take precedence over ambient
  cookies, and conflicting explicit headers fail before authentication instead of inheriting a
  broader session. Keys also fail authentication once their issuer is deleted or no longer belongs
  to the bound workspace.
- Demo activation now reuses only a durably marked agent on the exact OpenClaw/local-Docker/standard
  tuple. Duplicate, migration, backup, and Agent Hub portability paths strip the internal activation
  marker so a copied agent cannot be destroyed or requeued as the user's built-in demo.
- Unregistered integration strategies no longer report successful credential verification or
  silently omit runtime environment variables; stale catalog/deployment mismatches fail closed.
- Proxmox host commands now validate executable and sudo tokens and quote every SSH argument, closing
  command-injection paths through `PROXMOX_PCT_COMMAND` and `PROXMOX_SUDO`. Proxmox remains
  experimental until the protected real-hardware lifecycle gate passes with trusted TLS/SSH and a
  verified template.
- Non-root Proxmox targets now remain unavailable unless an absolute operator-installed offline
  staging helper is configured. Both installers preserve that setting, the protected hardware gate
  forwards and validates it, and the public reference documents the helper input contract, prepared
  Hermes template checks, and the explicit lack of Proxmox Hermes backup/live-migration capture.
- Community response audits ignore closed Discussions and draft pull requests, start a pull
  request's response clock at its latest ready-for-review event, and paginate top-level comments,
  nested replies, issue comments, and pull-request reviews before deciding that a maintainer has not
  responded.
- Admin account deletion now stops before cascading a Remote Docker registration that still has
  referenced agents, including workloads owned by workspace members. Docker and Remote Docker
  deletion also treats missing managed volumes as idempotent but retains the agent record and reports
  `DOCKER_VOLUME_CLEANUP_FAILED` when durable state cannot actually be removed.
- Remote-host deletion now serializes against new placements, permanently retires deleted host ids,
  and preserves the pinned SSH identity through credential rotation so queued work cannot be
  redirected to a different machine or race a replacement registration.

## [v1.16.4](https://github.com/solomon2773/nora/releases/tag/v1.16.4) — 2026-07-13

Remote Docker security and lifecycle patch: a current workspace grant now remains authoritative
through long-running operations, revocation tears down Nora-mediated access instead of only blocking
the next request, and recovery paths retain enough authority to remove orphaned workloads safely.

### Added

- Remote host owners can explicitly reset an SSH host-key pin after independently verifying an
  expected rebuild or key rotation. The confirmation-gated API and operator UI audit the reset,
  clear the previous successful test, and require **Test** to pin the replacement key before reuse.
- The real-deploy matrix can exercise the standard OpenClaw Remote Docker lifecycle with reusable
  operator credentials and an explicit registered-host target.

### Changed

- Remote Docker queueing, lifecycle, runtime, gateway, log, metric, terminal, backup, scheduled-run,
  and ClawHub paths re-check the agent owner's current positive host grant; active streams also poll
  authorization so unsharing takes effect without waiting for a reconnect.
- Remote-host create, edit, Test, SSH-pin reset, delete, share, and unshare operations now serialize
  per host id across backend replicas. Owner-only mutations re-check the expected owner inside that
  fence, and Test holds it through one overall-bounded SSH/Docker probe and the trust-state write,
  preventing stale requests or concurrent first-use checks from retargeting a recreated host or
  publishing different host keys.
- Redeploy, rollback, scheduled redeploy, destructive restore, and provisioning now use one
  per-agent advisory-lock namespace so stale-job cancellation, runtime replacement, and queue
  publication cannot race each other. Replacement jobs always reconcile credentials from the
  durable agent owner rather than a requesting collaborator.
- Operator, admin, and scheduled start/stop/restart actions now re-load lifecycle state while that
  same provision lock is held, reject queued or deploying agents with a conflict, and keep the lock
  through runtime mutation plus status persistence. Start and restart reconcile the durable
  owner's complete current provider state before reporting success.
- PaaS mode continues to reject Remote Docker registration and normal use, but can perform
  cleanup-only stop/delete actions for already-persisted remote agents so a mode change cannot strand
  workloads that Nora still owns.
- The Remote Docker guide now documents the control and runtime network boundaries, host testing,
  sharing and revocation semantics, backup/restore behavior, capacity limits, recovery, and an
  operator promotion checklist. Docker disk sizing and Proxmox maturity claims are now explicit.
- Password and OAuth login rate-limit windows and attempt budgets are now operator-configurable;
  invalid overrides fall back to the existing secure 20-attempt, 15-minute defaults.
- Release metadata advances the Gemini extension manifest to `1.16.4` and the Helm chart to `0.7.4`
  for exact-tag publication.

### Fixed

- Tested Remote Docker hosts now become genuinely selectable in the OpenClaw Deploy flow: concrete
  host targets derive Standard and optional NemoClaw availability from the runtime family's enabled
  sandbox profiles instead of inheriting the intentionally disabled global placeholder state.
- Revoking Remote Docker access now cancels in-flight HTTP and WebSocket work, retires gateway RPCs,
  and terminates tracked remote command process groups instead of leaving work running after the
  caller loses authorization or disconnects. When a direct Remote Hermes command cannot be canceled
  independently, Nora fail-safe stops that container and records the agent as stopped.
- Remote backup capture fails closed when a host grant changes, installation backups report omitted
  live state honestly, and restore compensates for queue/create races while preserving cleanup
  identity until destruction is confirmed.
- Remote migration and backup capture reject truncated Docker streams, unconfirmed exec completion,
  non-integer exit status, and unexpected archive failures instead of storing empty or stale state.
  Only an explicitly missing optional runtime path becomes an empty archive.
- Hermes restore seeding now sanitizes archive paths, repairs ownership, and restores the durable
  manifest without allowing crafted entries to escape the managed runtime directory.
- Backup restores use the durable agent owner's Remote Docker credentials and grant rather than the
  admin or editor who initiated the restore, preventing cross-workspace credential confusion.
- Proxmox API tasks and SSH operations now require confirmed completion with an integer zero exit
  status; missing task ids, missing final task state, timeout, abort, transport close, or missing
  exit confirmation fail closed instead of being treated as successful lifecycle actions. Runtime
  description labels also strip line separators before Nora ownership markers are written.
- Migration routes are session-only, and live Docker inspection is limited to platform admins on a
  self-hosted control plane so workspace API keys and hosted users cannot read arbitrary containers
  through the backend Docker socket. Live SSH pull is disabled until pinned host verification is
  available; bundle upload remains the safe cross-host import path. Non-empty malformed imported
  `auth-profiles.json` now rejects the draft instead of silently dropping provider credentials.
- Browser deployment drafts recursively scrub password, key, credential, and token fields, discard
  legacy SSH migration metadata, and persist only the supported Docker Live Pull source fields.
  Deploy navigation also remains usable when browser session storage is disabled or unavailable.
- Runtime replacement now compares the previous host as part of the complete optimistic tuple,
  cleans Kubernetes resources through their deterministic name fallback when persisted container
  ids are absent, and re-reads rollback state after locking. Failed rollback materialization or
  queue publication restores the prior payload and wiring before releasing the lock.
- Admin start and restart use the persisted agent owner's provider credentials; reconciliation
  failure stops the runtime, persists a stopped state when cleanup is confirmed, and suppresses the
  success audit instead of leaving stale authentication active.
- Provider rotation and deletion now reconcile the exact Nora-managed environment, OpenClaw JSON
  and SQLite auth profiles, custom providers, and default model, including an empty provider set.
  Provider mutations, lifecycle resume, and deployment finalization share one per-user lock; failed
  reconciliation stops and quarantines the runtime, while unconfirmed containment returns a
  committed `502` instead of a false success.
- New deployments start without provider or integration credentials and receive the current durable
  state only while the shared mutation fence is held. Non-demo readiness failures no longer publish
  a gateway-accessible warning before reconciliation, and start/restart stays non-runnable until
  exact staging plus readiness succeeds.
- Docker, Remote Docker, Kubernetes, NemoClaw, and Proxmox bootstrap artifacts no longer retain
  provider, integration, gateway, pairing, or MCP secrets in immutable container metadata,
  world-readable startup scripts, or ConfigMaps. Mutable credentials live in owner-only managed
  state or Kubernetes Secrets and are replaced exactly without erasing invariant runtime metadata.
- Stopped Proxmox LXCs now receive exact managed state through ownership-checked `pct mount` staging
  before start. Secret-free OpenClaw/Hermes systemd prestart hooks rebuild auth and model state on
  every launch, while mount, unmount, residual-lock, path, privilege, or SSH uncertainty fails closed.
- Runtime sidecar APIs now disable sensitive routes when their gateway token is absent while keeping
  health public, cap `/exec` request bodies at 64 KiB, and treat indeterminate child completion as a
  failure. Gateway retirement rejects unresolved authorization/connect work immediately, cleans up
  synchronous RPC send failures, and prevents an upstream authenticated socket from opening after
  the relay client disconnects during authorization or DNS resolution.
- Real-credential deploy-matrix cells now have unconditional verified teardown, so a failed serial
  lifecycle step cannot skip cleanup or prevent independent later cells from running.
- Failure cleanup remains available after revocation, while all ordinary Remote Docker actions stay
  blocked, reducing the risk of orphaned containers without weakening the authorization boundary.

## [v1.16.3](https://github.com/solomon2773/nora/releases/tag/v1.16.3) — 2026-07-13

Activation and Cloudflare Access compatibility patch: demo agents now prove a real warmed Gateway
reply before becoming runnable, while the bare Admin entrypoint normalizes to the protected
trailing-slash route instead of serving a shell whose JavaScript may be intercepted separately.

### Changed

- Public nginx templates redirect exact `/admin` requests to `/admin/` before proxying the Admin
  dashboard without dropping query parameters, preserving a consistent path boundary for
  Cloudflare Access policies.
- OpenClaw installs default to Nora's validated `2026.6.11` release across standard Docker,
  Kubernetes, NemoClaw, and Proxmox paths; production rebuilds the standard image, mutable
  NemoClaw images refresh before use, and writable bootstrap paths replace stale exact versions.
- The Cloudflare launch runbook now requires cache-bypass and Access coverage for both exact
  `/admin` and descendant routes, with an explicit pre-launch regression check.
- Release metadata advances the Gemini extension manifest to `1.16.3` and the Helm chart to
  `0.7.3` for exact-tag publication.

### Fixed

- Built-in demo activation no longer publishes `running` before OpenClaw has completed a real
  Gateway-backed model turn, removing the cold first-chat timeout window.
- Streaming chat no longer converts pre-token failures or a real timeout into a success-looking
  empty response; terminal events are correlated to their run and current OpenClaw delta payloads
  are accepted.
- Anonymous visits to `/admin` no longer receive an unprotected HTML shell while `/admin/_next/*`
  assets are redirected to Cloudflare Access, which previously left the page stuck on its loading
  state under split exact-versus-wildcard Access rules.

## [v1.16.2](https://github.com/solomon2773/nora/releases/tag/v1.16.2) — 2026-07-12

Edge-activation patch: generated public nginx policy is now applied immediately during every
supported update path instead of remaining pinned to an older bind-mounted file inode.

### Changed

- Production deploys, Bash/PowerShell setup updates, and direct release upgrades pre-validate
  the generated nginx configuration without attaching stdin, refresh it, recreate only the edge
  container to remount it, and then validate the active configuration.
- Infrastructure validation now executes the nginx/secret/release regression suite in CI, and
  TLS renewal validates then gracefully reloads nginx so renewed certificates take effect.
- Release metadata advances the Gemini extension manifest to `1.16.2` and the Helm chart to
  `0.7.2` for exact-tag publication.

### Fixed

- Atomically replacing `nginx.public.conf` no longer leaves the running edge container bound to
  the previous file inode, so marketing CSP, frame denial, host-only HSTS, homepage cache
  eligibility, and backend-owned API framing headers take effect in the same deployment.
- Installer and direct-upgrade paths now refresh generated public nginx policy before recreating
  the edge instead of reactivating an old generated file.
- SSH-driven deploys no longer let the one-off nginx validator consume the remaining remote
  heredoc before the rebuild, health checks, and Docker-socket verification execute.
- Active nginx checks and container probes also read from `/dev/null`, so streamed Bash installs
  and SSH deploys cannot stop after recreation while silently skipping readiness verification.
- Public edges now emit one host-only HSTS field while preserving backend-owned API browser
  policy, and every Next.js surface disables framework disclosure through `X-Powered-By`.
- Public nginx now restores visitor addresses only from Cloudflare's published proxy networks,
  keeping launch-day per-IP limits accurate without trusting spoofed direct-client headers.

## [v1.16.1](https://github.com/solomon2773/nora/releases/tag/v1.16.1) — 2026-07-12

Activation-reliability patch: the zero-key first proof now stays behind a final readiness
barrier, production deploys carry the hardened edge configuration forward, and Remote Docker
has a complete operator guide.

### Added

- Provisioner lifecycle regression coverage for guarded runtime metadata persistence,
  provider-state drift, restart ordering, readiness failure, and atomic deployment finalization.
- A Remote Docker backend guide covering registered SSH hosts, pinned host keys, runtime support,
  workspace sharing, networking, validation, and troubleshooting.

### Changed

- Provisioning persists runtime endpoints while the agent remains `deploying`, reconciles any
  in-flight provider changes, and publishes `running` / `completed` in one guarded transaction
  only after final readiness. Unchanged demo state skips the redundant restart entirely.
- Live OpenClaw auth sync applies auth, custom-provider, and default-model writes before one
  restart, with readiness as the final runtime operation.
- Production deploys refresh the host Docker socket GID, regenerate the ignored public nginx
  config from the tracked template, verify Docker API access from every socket-using service,
  and serve hardened browser headers plus short shared caching for the public homepage only.
- Release metadata advances the Gemini extension manifest to `1.16.1` and the Helm chart to
  `0.7.1` for exact-tag publication.

### Fixed

- The first chat after zero-key activation no longer races a post-deploy OpenClaw restart and
  returns a transient `502` after Nora has already advertised the agent as running.
- Built-in demo readiness failures now fail closed and retry instead of exposing an unreachable
  runtime through the recoverable-warning path.
- Proxmox now carries the worker-resolved per-agent MCP selection into OpenClaw bootstrap instead
  of silently dropping it, and rejects malformed template, storage, or bridge values during
  catalog preflight before a deployment can be queued.

## [v1.16.0](https://github.com/solomon2773/nora/releases/tag/v1.16.0) — 2026-07-12

Launch-readiness release: a deterministic first-run demo, safer production defaults,
clearer contributor paths, extension scaffolding, broader MCP discovery, and an
experimental Proxmox LXC backend with a protected real-hardware promotion gate.

### Added

- Contributor activation tooling: a Node 24 dev container, CODEOWNERS, structured issue
  and pull-request templates, support guidance, a single contributor check command, and
  tested scaffolds for new backend adapters and integration providers.
- MCP distribution and discovery for Claude Code, Gemini CLI, GitHub Copilot CLI, Glama,
  container users, and installable MCP bundles, alongside clearer CLI version and support
  metadata.
- Experimental Proxmox unprivileged-LXC lifecycle support for OpenClaw and prepared Hermes
  images, including create/start/stop/restart/delete, exec, logs, environment rotation,
  ownership markers, retry-safe VMID allocation, and a protected destructive hardware-smoke
  workflow. NemoClaw on Proxmox remains blocked.
- Transactional, checksummed database migrations; shared PostgreSQL/Redis connection
  normalization; expanded OpenAPI coverage; and stronger Helm availability and pod-security
  defaults.

### Changed

- The public site, auth entrypoints, docs, installer, and Getting Started flow now lead with
  a zero-key demo, real product proof, current release links, contribution paths, localized
  metadata, and an explicit post-install invitation to star the project.
- Proxmox is visible only as an Experimental target and fails closed unless API TLS, pinned
  SSH trust, templates, storage, and runtime prerequisites pass validation.
- Production Compose services use non-root/read-only defaults and file-backed secrets, while
  release upgrades and deploy automation validate exact product tags and materialize secrets
  before rebuilding.

### Fixed

- OpenClaw auth bootstrap normalizes custom-provider IDs in `auth-profiles.json` for pinned
  2026.4.x images and imports the same profiles into newer runtime auth stores, so the
  deterministic demo produces a real assistant response after activation.
- Gateway pooling coalesces concurrent cold connects and retires established or pending sockets
  when an endpoint is reused or a token rotates, preventing stale authenticated sessions.
- Session-upgrade tokens are verified before cookie migration; admin, workspace, API-key,
  WebSocket, integration, and backup paths apply stricter authorization and safer failure
  behavior.
- OpenClaw channel IDs reject prototype-sensitive object keys before gateway/config access,
  and development-tool lockfiles were refreshed to clear the repository's dependency alerts.
- Provisioning retries occupied Docker ports, cancels or cleans stale jobs safely, preserves
  runtime addresses across lifecycle operations, and fails closed when stop/delete cleanup
  cannot be proven. Ambiguous Proxmox create outcomes preserve the VMID and stop retries until an
  operator reconciles ownership instead of assuming a temporarily invisible LXC is absent.
- Integration connection checks, email transport, backup handling, migration startup,
  release metadata, and public navigation/activation E2E coverage were hardened against the
  failure cases found during the launch audit.

## [v1.15.0](https://github.com/solomon2773/nora/releases/tag/v1.15.0) — 2026-07-06

Reliability release: durability and honesty hardening across Kubernetes, Docker,
integrations, channels, the gateway, and the cost dashboard, plus durable OpenClaw
channel state.

### Added

- Durable OpenClaw channel configuration: token- and configuration-backed settings are
  persisted and reseeded on provision; QR-linked device sessions still need to be
  re-paired after a rebuild. (#263)

### Fixed

- Newly deployed or redeployed agents receive durable Docker and Kubernetes runtime
  storage; existing agents pick it up on their next redeploy. MCP now works on
  Kubernetes, and sensitive environment values use Secrets. (#261)
- Integration credential trust: definitive Twitter and LinkedIn OAuth rejections surface
  `needs_reconnect`, integration environment variables are projected into Kubernetes
  Deployments, and runtime-forward webhook failures return 503 so providers can retry.
  (#262)
- Kubernetes boot hardening: pinnable OpenClaw package, startup/readiness/liveness
  probes, and status recovery once a runtime is demonstrably live. (#265)
- Gateway reconnects re-resolve service DNS, new or replaced integrations receive
  non-blocking connectivity tests, and load-balancer waits produce actionable warnings.
  (#266)
- Cost dashboard honesty: budget alerts use each budget period, totals round once, and
  Anthropic cache tokens count toward usage. (#266)

### Changed

- Repository-wide Prettier/ESLint drift cleanup so the changed-files CI stays green.
  (#264, #267)

## [v1.14.2](https://github.com/solomon2773/nora/releases/tag/v1.14.2) — 2026-07-04

Patch release: OpenClaw ≥2026.6 auth fix for custom providers (Microsoft Foundry).

### Fixed

- OpenClaw ≥2026.6 agents using custom providers (Microsoft Foundry) no longer fail
  every turn with `missing-provider-auth`: API-key profiles now import into the
  per-agent SQLite auth store (previously skipped for Foundry), auth sync no longer
  uses `openclaw models set` (which canonicalized `azure-openai-responses/<deployment>`
  to an uncredentialed `openai/<deployment>` ref), and auth now survives Kubernetes
  pod rollouts instead of evaporating with exec-written files. (#260)

## [v1.14.1](https://github.com/solomon2773/nora/releases/tag/v1.14.1) — 2026-07-04

Docs-only patch: promo-ready README refresh.

### Changed

- README reordered for first-time visitors (What Is Nora → Features → Screenshots →
  Quick Start, with Standards & isolation moved below the API/CLI/MCP section), a
  scannable feature list covering scheduled runs, budget auto-pause, the fleet
  needs-attention roll-up, alert rules, Kubernetes NetworkPolicy isolation, and SSH
  host-key pinning, a screenshot grid, live release/CI/npm badges, a Quick Start
  requirements callout, and a tightened roadmap.

### Fixed

- Removed a broken README link to the untracked `AGENTS.md`; `CONTRIBUTING.md` is the
  contributor entry point.

## [v1.14.0](https://github.com/solomon2773/nora/releases/tag/v1.14.0) — 2026-07-02

Kubernetes network isolation, BYOC SSH hardening, new MCP fleet tools, and
approval-gated Echo social publishing.

### Added

- **Kubernetes NetworkPolicy isolation**: Nora-managed runtimes on Kubernetes now get
  baseline pod-level ingress isolation at provisioning time, with admin tooling to
  inspect and manage custom ingress CIDR allow rules on registered clusters. (#240)
- **SSH host-key pinning for BYOC remote backends**: trust-on-first-use pinning with
  enforcement on every connect across the remote Docker, Hermes, and NemoClaw paths;
  a key mismatch surfaces a clear possible-MITM connection-test failure. (#241)
- **MCP fleet tools**: new read-only `get_fleet_status` and `get_agent_stats` tools
  expose the fleet needs-attention roll-up and per-agent resource/execution stats to
  MCP clients. (#242, #236)
- **Approval-gated Echo social publishing**: the Echo template moves from draft-only
  to approval-gated publishing for original X/LinkedIn posts, including LinkedIn share
  posting through the integration tool. (#243)

### Changed

- The supply-chain workflow no longer uploads container CVE reports to GitHub code
  scanning; Trivy/Syft evidence stays available as workflow artifacts.

### Fixed

- Gateway port reservation no longer fails with an ambiguous `generate_series`
  overload during Echo deploys; placeholders are cast before the query. (#244)
- OpenClaw API-key auth profiles now import into the per-agent SQLite auth store (and
  the legacy JSON file) across live auth sync plus Docker, Kubernetes, NemoClaw, and
  Proxmox startup paths. (#245)
- Microsoft Foundry saved model values normalize to OpenClaw's
  `azure-openai-responses` provider id, including legacy `openai/<deployment>`
  values, in both auth sync and post-deploy reconciliation. (#246)

## [v1.13.0](https://github.com/solomon2773/nora/releases/tag/v1.13.0) — 2026-06-23

Scheduled agent operations, production-ready NemoClaw placement, GenAI observability,
and stronger release supply-chain evidence.

### Added

- **Scheduled agent runs**: operators can create recurring cron schedules for agents,
  trigger them through the control plane, and manage schedules from the agent detail
  page. The scheduler includes queue retries, paused-agent skipping, sweep guards, and
  OpenAPI/docs coverage. (#239)
- **OpenTelemetry GenAI export**: backend spans and metrics now emit `gen_ai.*`
  telemetry with bounded attributes, fail-open startup behavior, and documentation for
  collector setup. (#233)
- **Supply-chain image evidence**: CI now publishes per-image Trivy reports and Syft
  SBOMs in a non-blocking supply-chain workflow. (#234)

### Changed

- **NemoClaw production readiness**: NemoClaw now ships as a GHCR image and can be used
  through remote NemoClaw and Kubernetes placement paths with CVE-patched bases, updated
  backend catalog handling, setup/docs coverage, and real deploy-matrix smoke support.
  (#238)
- Launch and security docs now surface the MCP/A2A/OTel story and the current isolation
  model on the first-screen adoption path. (#232)

### Fixed

- Shortened MCP Registry metadata so registry validation stays within the current
  description-length limit.
- Hardened scheduled Hermes runs against SSRF-relevant URL handling and improved retry
  and sweep behavior for scheduled enqueue paths. (#239)

## [v1.12.0](https://github.com/solomon2773/nora/releases/tag/v1.12.0) — 2026-06-21

Remote-host/BYOC expansion, adopted runtime operations, stronger runtime/gateway security,
and release/discovery automation across npm and the MCP Registry.

### Added

- **BYOC Remote Hosts**: operator and admin surfaces, owner-scoped backend routes, remote-Docker target registration, SSH-backed Docker adapter, remote deploy picker, and deploy/rollback/restore validation for registered remote targets. (#193–#203)
- **Remote Hermes and gateway port management**: Hermes can deploy to remote hosts; gateway ports are allocated per host, released on delete, and published/persisted for dashboard/runtime reachability. (#204–#206, #209)
- **Adopt existing runtimes**: operators can adopt OpenClaw/Hermes runtimes by URL and token, reconcile health, and operate adopted external runtimes from the dashboard and deploy flow. (#214, #223, #224, #226)
- **Workspace sharing for remote hosts**: remote hosts can be shared into workspaces through fail-closed backend grants and a dashboard UI. (#227, #228)
- **MCP Registry and npm release automation**: package scope moved to `@noraai`, npm release publishing is wired to GitHub releases, and the MCP server can be listed through the official MCP Registry workflow. (#187, #192, #211)

### Changed

- Agent Hub/OpenClaw channel docs and templates now reflect the live channel surface, with refreshed channel screenshot proof and real-channel smoke coverage.
- Public README, support, contribution, CLI, API, and operator docs were reconciled with the current v1.12 codebase and launch contributor flow. (#189, #190, #213)
- CLI table rendering now uses a shared helper covered by unit tests. (#225)

### Fixed

- Agent runtime sidecar routes now require bearer-token authentication when a gateway token is provisioned. (#191)
- Embed, asset, RPC-pool, and WebSocket relay gateway paths now enforce SSRF-relevant host allowlists for local and remote runtime surfaces. (#199, #202, #207, #208)
- Agent gateway tokens are encrypted at rest with AES-256-GCM. (#229)
- Patched high/moderate advisories in esbuild, form-data, protobufjs, and nodemailer. (#188, #210, #212, #231)
- Stabilized the recurring signup-heading E2E flake. (#230)

## [v1.11.0](https://github.com/solomon2773/nora/releases/tag/v1.11.0) — 2026-06-12

The pre-launch feature release: nine capabilities identified by the 2026-06 competitive research, shipped as PRs #177–#186.

### Added

- **Control-plane MCP server** (`@noraai/mcp-server` + `nora mcp` CLI alias): operate Nora from Claude Code or any MCP client — 13 tools covering agent lifecycle, metrics, events, and cost, authenticated with existing scoped `nora_` API keys; `delete_agent` gated behind `NORA_MCP_ALLOW_DESTRUCTIVE=true`. (#177)
- **Official Helm chart** (`infra/helm/nora`): full control plane on Kubernetes with optional in-chart PostgreSQL/Redis (external toggles), fail-fast secrets, Ingress support, DB-readiness init containers, and a CI-drift-guarded vendored schema. (#178)
- **Per-agent LLM budget hard caps with auto-pause**: soft thresholds emit alert events; crossing 100% stops the runtime (`status=stopped` + `paused_reason=budget_exceeded`) with sweep re-enforcement against the status reconciler; budget editor and paused-banner in the dashboard. (#180)
- **Fleet needs-attention roll-up**: `GET /monitoring/fleet-status` returns only the agents needing operator action with reasons (errored, budget-paused, stuck deploying, approaching budget, stalled telemetry); triage strip on the dashboard. (#181)
- **`nora doctor` + admin Health panel**: one-shot control-plane self-check (database, queue + DLQ, Kubernetes targets, secret posture, fleet health, gateway exposure) via CLI (`--json`, non-zero exit on failure), `GET /admin/doctor`, and an admin dashboard page. The `cli` package joined the CI quality/security matrices. (#182)
- **Per-agent MCP server management**: expose a connected integration (GitLab, Notion, Stripe, Supabase) to an agent as a stdio MCP server spawned by the OpenClaw runtime with the integration's own credentials; toggles in the agent Integrations tab. (#183)
- **First-admin claim flow**: public `GET /auth/bootstrap-status` and a "Claim this server" signup mode while the instance has zero users. (#184)
- **Zero-key demo agent**: one click on Getting Started deploys a chattable agent against a built-in deterministic OpenAI-compatible stub served by the control plane — no provider key required. (#185)
- **OpenAPI 3.1 spec + interactive reference**: every instance serves `GET /api/api.json` and `/api/api-docs` (Scalar); tier-1 coverage (agents, budgets, monitoring, LLM providers, auth) is drift-tested in CI against the actual routers. (#186)

### Changed

- Dev-mode generated JWT secrets are persisted in the database so sessions survive restarts. (#184)
- The docker adapter honors the user's explicit default LLM provider when setting the runtime's default model, instead of env-map order. (#185)
- `npm audit` advisories patched in `@grpc/grpc-js` (backend-api, workers/provisioner). (#179)

### Fixed

- Agent runtime sidecar no longer crashes with `MODULE_NOT_FOUND` on newly deployed agents (runtime bundle now ships every relatively-required module, with a CI closure test). (#185)

### Breaking

- **Production now refuses to boot with weak secrets**: a missing/placeholder `JWT_SECRET` or a missing/invalid `ENCRYPTION_KEY` is fatal when `NODE_ENV=production`. Installs that ran without a valid `ENCRYPTION_KEY` must set one (64-char hex) or explicitly opt out with `NORA_ALLOW_PLAINTEXT_SECRETS=true`. (#184)

## [v1.10.1](https://github.com/solomon2773/nora/releases/tag/v1.10.1) — 2026-06-11

- Clarified the supported runtime and deploy-target matrix across README, docs, dashboard, marketing copy, and setup prompts.
- Marked Proxmox as release-blocked/planned rather than currently supported; NemoClaw repositioned as an experimental sandbox profile.
- Backend support tests now enforce the documented Proxmox release gate.

## [v1.10.0](https://github.com/solomon2773/nora/releases/tag/v1.10.0) — 2026-06-08

- Hardened public signup: signup-specific burst and daily rate limits, duplicate-email short-circuiting before bcrypt, and safe duplicate responses.
- Optional Cloudflare Turnstile and Google reCAPTCHA bot protection on signup with server-side challenge verification.
- Documented the new signup abuse-protection settings in `.env.example` and the docs.

## [v1.9.2](https://github.com/solomon2773/nora/releases/tag/v1.9.2) — 2026-06-08

- Backend 5xx responses route through the central error handler instead of leaking raw exception text.
- Patched moderate dependency advisories (`ws`, `qs`); affected package audits back to zero vulnerabilities.
- Public-edge nginx hardening: auth/API rate-limit zones, worker tuning, Cloudflare real-IP guidance, and a launch-day runbook.
- Corrected NemoClaw setup docs (`ENABLED_SANDBOX_PROFILES=nemoclaw` + `NVIDIA_API_KEY`).

## [v1.9.1](https://github.com/solomon2773/nora/releases/tag/v1.9.1) — 2026-06-07

- Public-launch polish: homepage release badge, README tech-stack metadata, agent-runtime email polling init/reset logging fixes.

## [v1.9.0](https://github.com/solomon2773/nora/releases/tag/v1.9.0) — 2026-06-06

- Hermes runtime bootstrap support for managed environment variables and model configuration.
- Improved OpenClaw, Hermes, and Microsoft Foundry provider handling, including custom provider keys and deployment-specific Foundry models.
- Kubernetes runtime updates apply environment patches during provisioning; Docker runtime recovery improved.
- Refreshed documentation proof assets across operator, admin, and provisioning experiences.

## [v1.8.0](https://github.com/solomon2773/nora/releases/tag/v1.8.0) — 2026-06-04

- ClawHub skill deletion and drift reconciliation: view installed skills, delete from the dashboard, and surface runtime-only skills as orphaned drift.
- Actionable Kubernetes kubeconfig failure guidance.
- OpenClaw chat and tab UI polish.

## [v1.7.0](https://github.com/solomon2773/nora/releases/tag/v1.7.0) — 2026-05-26

- Kubernetes provisioning support across backend workers, admin UI, compose config, and smoke scripts for k3s, Kind, AKS, EKS, and GKE.
- WeCom integration with backend activation flow, catalog entries, and setup docs.
- Workspace cost visibility improvements and broader Agent Hub templates.

## [v1.6.1](https://github.com/solomon2773/nora/releases/tag/v1.6.1) — 2026-05-17

- Microsoft Foundry (Azure OpenAI) as a first-class LLM provider, wired from the setup wizard through OpenClaw custom-provider resolution.

## [v1.6.0](https://github.com/solomon2773/nora/releases/tag/v1.6.0) — 2026-05-16

- Email IMAP/SMTP integration with provider presets, live connection testing, optional reminder cron, and two-way sync.
- K3s as a first-class Kubernetes provisioner backend.
- Operator-runnable smoke harness covering K3s, AKS, EKS, and GKE.

## [v1.5.1](https://github.com/solomon2773/nora/releases/tag/v1.5.1) — 2026-05-10

- AKS/EKS/GKE Docker Compose overlays for managed Kubernetes provisioning.
- Hardened WebSocket access control on live exec/log/metrics streams.
- Provisioner-backend docs reorganized into per-backend pages.

## [v1.5.0](https://github.com/solomon2773/nora/releases/tag/v1.5.0) — 2026-05-10

- Integrations module reshaped around a Provider strategy pattern: 69 providers as discrete strategy files with unit tests, replacing the legacy 1,435-line adapter.
- Full set of per-provider operator docs.

## [v1.4.1](https://github.com/solomon2773/nora/releases/tag/v1.4.1) — 2026-05-08

- LinkedIn integration; Twitter/X (and any OAuth2) tokens auto-refresh on demand.
- Integrations subsystem restructured as a feature module behind a thin re-export shim.

## [v1.4.0](https://github.com/solomon2773/nora/releases/tag/v1.4.0) — 2026-05-07

- Public documentation site at [noradocs.solomontsao.com](https://noradocs.solomontsao.com).
- Workspace operator console: API keys, cost, members.
- Webhook alert delivery with retries; scheduled encrypted backups; internationalization; Twitter OAuth.

## [v1.3.1](https://github.com/solomon2773/nora/releases/tag/v1.3.1) — 2026-05-01

- Self-healing Hermes embed proxy for surrogate-corrupted runtime configs (fixes a production 500 on the embed config endpoint).

## [v1.3.0](https://github.com/solomon2773/nora/releases/tag/v1.3.0) — 2026-05-01

- First-class K3s flow in the provisioner backend with expanded installer paths.
- Agent Hub API keys: issue, rotate, and revoke per-tenant keys with scoped middleware.
- Control-plane-minted Hermes embed sessions.

## [v1.2.0](https://github.com/solomon2773/nora/releases/tag/v1.2.0) — 2026-04-27

- Admin one-click release upgrade with a Docker-based job runner, persistent job state, and live logs.
- Token-validated access control for proxied agent assets.
- Worker provisioner image self-containment (no brittle bind mounts on fresh hosts).

## [v1.1.0](https://github.com/solomon2773/nora/releases/tag/v1.1.0) — 2026-04-26

- Agent Hub: Platform Presets, Community listings, My Listings, and centralized sharing flows.
- ClawHub skill browsing and deployment; richer OpenClaw channel/runtime controls; Hermes dashboard integration.
- Imported agent files, migration tooling, secret overrides, and stronger session/security protections.

## [v1.0.0](https://github.com/solomon2773/nora/releases/tag/v1.0.0) — 2026-04-12

- Full operator surface for OpenClaw: deploy agents, validate gateway health, chat with the runtime, inspect logs and terminal output, manage integrations, schedule cron jobs, and open the embedded OpenClaw UI from the dashboard.
