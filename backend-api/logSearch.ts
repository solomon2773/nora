// @ts-nocheck
// backend-api/logSearch.ts — logging control plane search and export.
// Orchestrates: prune candidate segments in SQL → fetch
// their objects in parallel → decrypt/decompress/prefilter/parse → merge
// into one chronological timeline for a single agent, optionally closing the
// last-few-minutes recency gap with worker-provisioner's live buffer.
//
// Deliberately does NOT reuse logDeletion.ts / admin-recovery
// path: search and export require a LIVE, currently-resolvable
// agent (`findAccessibleAgentForActor`), never a deleted agent's kept logs.
//
// Be careful changing the ordering/termination logic below — several
// of the choices here (buffer-then-storage read order, wave-based early
// termination, prefilter-before-parse) are load-bearing for correctness or
// performance guarantees this module promises, not arbitrary structure.

const zlib = require("zlib");

const objectStorage = require("../agent-runtime/lib/objectStorage.ts");
const segmentWriterModule = require("../workers/provisioner/logs/segmentWriter.ts");
const logStorageConfigModule = require("../workers/provisioner/logs/logStorageConfig.ts");
const { findAccessibleAgentForActor } = require("./middleware/ownership");

// ── Tunables ─────────────────────────────────────────────────────────────

// Fetch candidates in parallel at a configurable concurrency,
// default 64 — a local disk read is ~1ms, a remote object fetch is
// ~50-150ms, so a serial implementation passes tests against `local` and is
// then unusably slow against `s3`/`r2` in production.
const DEFAULT_FETCH_CONCURRENCY = Number(process.env.NORA_LOG_SEARCH_FETCH_CONCURRENCY) || 64;
const DEFAULT_SEARCH_LIMIT = 200;
const MAX_SEARCH_LIMIT = 1000;
const DECODED_SEGMENT_CACHE_MAX = Number(process.env.NORA_LOG_SEARCH_CACHE_SEGMENTS) || 256;

// Segments flush at most every 15 minutes. A query whose
// `to` predates "now minus this" cannot possibly overlap anything still
// sitting in an open, not-yet-flushed buffer, so the worker call is skipped
// entirely. This is an approximation
// — the actual oldest-open-buffer timestamp lives in worker-provisioner, and
// asking it defeats the point of skipping the call — but it is a safe
// *conservative* one: it can only cause an extra (harmless, gracefully
// degraded) worker call, never a missed recency-gap merge.
const FLUSH_INTERVAL_MS = segmentWriterModule.DEFAULT_FLUSH_INTERVAL_MS;

// Export range cap: default 30 days (about 5,760 candidate segments), the
// documented upper bound of what this path is sized for.
const DEFAULT_EXPORT_MAX_RANGE_MS = 30 * 24 * 60 * 60 * 1000;

// ── undici dispatcher sizing ──────────────────────────────
//
// Verified against the undici version actually resolved in this workspace
// (7.29.1, bundled transitively via Node's own fetch stack): `Agent`'s
// default per-origin `Pool` treats an unset `connections` option as
// unbounded (`this[kConnections] = connections || null`, and the dispatch
// gate is `if (!this[kConnections] || ...)`), so the *specific* failure mode
// the plan warns about — a low hard-coded default silently serializing
// requests — does NOT reproduce with this repo's default global dispatcher
// today. That is a fact about this exact dependency version, not a promise
// undici makes in its public contract, and it does not mean sizing is free
// to skip: an uncapped pool under a very wide (e.g. 30-day) query could open
// far more simultaneous TCP connections against S3/R2 than intended. So this
// still constructs and passes an explicit `Agent` sized to the configured
// concurrency, both as insurance against that finding not holding on a
// different undici/Node version and as a genuine upper bound on fan-out.
let cachedDispatcher = null;
let cachedDispatcherConnections = null;
function sharedDispatcher(connections) {
  const size = Math.max(1, Number(connections) || DEFAULT_FETCH_CONCURRENCY);
  if (!cachedDispatcher || cachedDispatcherConnections !== size) {
    // Lazy require: only search/export paths need this, and agent-runtime's
    // objectStorage.ts (which actually issues the fetch) has no node_modules
    // of its own — see its module header — so this stays a backend-api-only
    // dependency (added to package.json) rather than a shared one.
    //
    // The Agent is handed to Node's built-in fetch, so its major has to match
    // the undici bundled with Node (7.x on Node 24); dependabot.yml holds it
    // there and __tests__/undiciDispatcher.test.ts checks the pairing.
    const { Agent } = require("undici");
    cachedDispatcher = new Agent({ connections: size });
    cachedDispatcherConnections = size;
  }
  return cachedDispatcher;
}

// ── Line ordering ────────────────────────────────────────────────────────

function effectiveTs(line) {
  return line.ts || line.observed_ts;
}

/**
 * Comparator implementing the merge order:
 * `(COALESCE(ts, observed_ts), stream, ord)`. `order` flips the timestamp
 * direction only — `stream`/`ord` tie-breaks are always ascending, since
 * they exist purely to make same-timestamp ordering deterministic, not to
 * express a "newest first" preference of their own.
 */
function compareLines(a, b, order = "desc") {
  const ta = effectiveTs(a);
  const tb = effectiveTs(b);
  if (ta < tb) return order === "desc" ? 1 : -1;
  if (ta > tb) return order === "desc" ? -1 : 1;
  if (a.stream < b.stream) return -1;
  if (a.stream > b.stream) return 1;
  const oa = a.ord ?? Number.MAX_SAFE_INTEGER;
  const ob = b.ord ?? Number.MAX_SAFE_INTEGER;
  return oa - ob;
}

/**
 * Is the line inside the requested window? Segments are pruned by overlap, so
 * a segment that straddles `from` or `to` also holds lines outside it; every
 * line has to be checked, not just its segment.
 */
function isWithinRange(line, fromMs, toMs) {
  const tsMs = new Date(effectiveTs(line)).getTime();
  if (Number.isFinite(fromMs) && tsMs < fromMs) return false;
  if (Number.isFinite(toMs) && tsMs > toMs) return false;
  return true;
}

function messageMatches(line, q) {
  return String(line.message ?? "").includes(q);
}

/**
 * Parses a caller-supplied `from`/`to`. Returns null when absent and rejects
 * an unparseable value with a 400, instead of letting `toISOString()` throw a
 * RangeError later and surface as a 500.
 */
function parseTimeParam(value, name) {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    const error = new Error(`'${name}' must be a valid timestamp`);
    error.statusCode = 400;
    error.code = "invalid_time_range";
    throw error;
  }
  return date;
}

// ── Cursor encode/decode ───────────────────────
//
// Encodes `(ts, stream, ord)` — never an offset. An offset over a merged
// multi-source stream is unstable because a late-arriving segment shifts
// every row after it; a tuple cursor is stable because it names an actual
// position in the timeline rather than a row count.
function encodeCursor(line) {
  return Buffer.from(
    JSON.stringify({ ts: effectiveTs(line), stream: line.stream, ord: line.ord ?? null }),
    "utf8",
  ).toString("base64url");
}

function decodeCursor(str) {
  try {
    const parsed = JSON.parse(Buffer.from(str, "base64url").toString("utf8"));
    if (
      !parsed ||
      typeof parsed.ts !== "string" ||
      Number.isNaN(new Date(parsed.ts).getTime()) ||
      typeof parsed.stream !== "string"
    ) {
      throw new Error("malformed cursor");
    }
    return parsed;
  } catch {
    const error = new Error("Invalid cursor");
    error.statusCode = 400;
    error.code = "invalid_cursor";
    throw error;
  }
}

function isAfterCursor(line, cursor, order) {
  if (!cursor) return true;
  const ts = effectiveTs(line);
  if (order === "desc") {
    if (ts < cursor.ts) return true;
    if (ts > cursor.ts) return false;
  } else {
    if (ts > cursor.ts) return true;
    if (ts < cursor.ts) return false;
  }
  if (line.stream !== cursor.stream) return line.stream > cursor.stream;
  const ord = line.ord ?? Number.MAX_SAFE_INTEGER;
  const cursorOrd = cursor.ord ?? Number.MAX_SAFE_INTEGER;
  return ord > cursorOrd;
}

/**
 * Min-heap k-way merge. Implemented as a sort over
 * an already-bounded accumulator rather than a literal binary heap: at this
 * scale (a wave's worth of segments, capped by the fetch concurrency and
 * early-termination logic in `searchLogs`/`streamLogExport`) the two are
 * behaviourally equivalent, and a sort is far easier to verify against the
 * exact `(ts, stream, ord)` ordering contract under test. Correctness, not
 * micro-optimizing an already-cheap in-memory sort, is what the Search
 * Performance Model actually calls "the bottleneck" — see its "fetching and
 * parsing is not the bottleneck" note.
 */
function mergeSegments(lines, limit, cursor = null, order = "desc") {
  const filtered = cursor
    ? lines.filter((line) => isAfterCursor(line, cursor, order))
    : lines.slice();
  filtered.sort((a, b) => compareLines(a, b, order));
  const page = filtered.slice(0, limit);
  const nextCursor =
    page.length === limit && page.length > 0 ? encodeCursor(page[page.length - 1]) : null;
  return { lines: page, nextCursor };
}

// ── Segment fetch + decode ──────────────────────────────
//
// Cache holds the DECOMPRESSED, DECRYPTED plaintext NDJSON bytes for a
// storage_key — never the parsed lines and never the raw encrypted object.
// Caching at this layer (rather than post-parse) is what keeps the
// "a segment with no `q` match is never JSON-parsed" guarantee true even on
// a cache hit: a cached buffer still goes through the same
// Buffer.indexOf-before-parse prefilter on every call, it just skips the
// network fetch + decrypt + decompress that produced it the first time.
const decodedSegmentCache = new Map();

function lruGet(map, key) {
  if (!map.has(key)) return undefined;
  const value = map.get(key);
  map.delete(key);
  map.set(key, value);
  return value;
}

function lruSet(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    map.delete(map.keys().next().value);
  }
}

/**
 * `fetchSegmentLines(row, opts)` — fetches (or
 * reuses a cached decode of) one segment's object, decrypts, decompresses,
 * prefilters on `q` before ever parsing, then parses and applies `levels`.
 *
 * @param {Object} row - a `log_segments` row (from `selectCandidateSegments`).
 * @param {Object} [opts]
 * @param {string} [opts.q] - message text filter; matched with
 *   Buffer.indexOf over the raw decompressed bytes before parsing (the
 *   "prefilter"), then re-checked against each parsed line's `message`.
 * @param {string[]} [opts.levels] - level filter, applied post-parse.
 * @param {Object} [opts.keyRing] - decryption key ring; defaults to parsing
 *   NORA_LOG_ENCRYPTION_KEY once per call site (callers should pass one in
 *   to avoid re-parsing per segment).
 * @param {Object} [opts.dispatcher] - undici Agent/Pool for the underlying
 *   fetch.
 * @param {Function} [opts.getStorageObjectFn]
 * @param {Function} [opts.storageConfigForSegmentFn] - resolves
 *   THIS row's own recorded storage_backend/storage_config, not the
 *   platform's current destination, so a segment written under a previous
 *   destination is still fetched and decrypted correctly.
 * @param {Function} [opts.decryptSegmentFn]
 * @param {Map} [opts.cache]
 * @param {number} [opts.cacheMax]
 */
async function fetchSegmentLines(row, opts = {}) {
  const {
    q,
    levels,
    keyRing,
    dispatcher,
    getStorageObjectFn = objectStorage.getStorageObject,
    storageConfigForSegmentFn = logStorageConfigModule.storageConfigForSegment,
    decryptSegmentFn = segmentWriterModule.decryptSegment,
    cache = decodedSegmentCache,
    cacheMax = DECODED_SEGMENT_CACHE_MAX,
  } = opts;

  let uncompressed = lruGet(cache, row.storage_key);
  if (uncompressed === undefined) {
    const config = await storageConfigForSegmentFn(row);
    const encrypted = await getStorageObjectFn(row.storage_key, config, { dispatcher });
    const ring = keyRing || segmentWriterModule.loadLogEncryptionKeys();
    const compressed = decryptSegmentFn(encrypted, ring);
    uncompressed = zlib.zstdDecompressSync(compressed);
    lruSet(cache, row.storage_key, uncompressed, cacheMax);
  }

  // Prefilter before parse: a whole-segment miss on `q` skips
  // JSON-parsing entirely — this is the expensive part (~1.8ms/segment)
  // this guard exists to avoid paying on every miss. The stored bytes are
  // JSON, so the needle is `q` as JSON writes it inside a string: a quote or
  // backslash in `q` is escaped there and would never match unescaped.
  const needle = q ? JSON.stringify(q).slice(1, -1) : null;
  if (needle && uncompressed.indexOf(Buffer.from(needle, "utf8")) === -1) {
    return [];
  }

  const text = uncompressed.toString("utf8");
  const levelSet = Array.isArray(levels) && levels.length ? new Set(levels) : null;
  const lines = [];
  for (const rawLine of text.split("\n")) {
    if (!rawLine) continue;
    if (needle && !rawLine.includes(needle)) continue;
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (levelSet && !levelSet.has(parsed.level)) continue;
    // The raw match above can also land on a field name, stream or level.
    if (q && !messageMatches(parsed, q)) continue;
    lines.push({ ...parsed, agentId: row.agent_id, workspaceId: row.workspace_id ?? null });
  }
  return lines;
}

// ── Candidate segment selection ───────────────

function normalizeStreams(streams) {
  const list = Array.isArray(streams) ? streams : streams ? [streams] : [];
  const filtered = list.filter((s) => s === "runtime" || s === "gateway");
  return filtered.length ? filtered : ["runtime", "gateway"];
}

function normalizeLevels(levels) {
  const list = Array.isArray(levels) ? levels : levels ? [levels] : [];
  return list.filter((l) => typeof l === "string" && l.trim()).map((l) => l.trim().toUpperCase());
}

/**
 * `selectCandidateSegments(params)` — the single
 * indexed SQL query: prunes on CONTENT time (`ts_from`/`ts_to`), never
 * write/`created_at` time — gateway segments can arrive late, and a
 * write-time filter would silently drop them. Uses
 * `idx_log_segments_agent_stream_ts` (`agent_id, stream, ts_from DESC`).
 *
 * Always returns rows ordered `ts_to DESC` — callers wanting ascending
 * order reverse the (already-fetched, cheap — this is just index rows, not
 * segment bodies) array themselves rather than re-querying.
 */
async function selectCandidateSegments({ agentId, streams, from, to }, deps = {}) {
  const db = deps.db || require("./db");
  const normalizedStreams = normalizeStreams(streams);
  const conditions = ["agent_id = $1", "stream = ANY($2)"];
  const values = [agentId, normalizedStreams];
  if (from) {
    values.push(from instanceof Date ? from.toISOString() : from);
    conditions.push(`ts_to >= $${values.length}`);
  }
  if (to) {
    values.push(to instanceof Date ? to.toISOString() : to);
    conditions.push(`ts_from <= $${values.length}`);
  }
  const sql = `SELECT id, workspace_id, agent_id, stream, ts_from, ts_to, storage_key,
                      storage_backend, storage_config, encryption_key_id, bytes, lines
                 FROM log_segments
                WHERE ${conditions.join(" AND ")}
                ORDER BY ts_to DESC`;
  const result = await db.query(sql, values);
  return result.rows;
}

/**
 * Oldest-first order for a chronological read. Sorts on `ts_from` rather than
 * reversing the `ts_to DESC` rows: segments of the two streams overlap, so the
 * two orders differ, and the "nothing still to come is older than the next
 * row's ts_from" boundary checks are only true when rows ascend by `ts_from`.
 */
function oldestFirst(rows) {
  return rows.slice().sort((a, b) => new Date(a.ts_from).getTime() - new Date(b.ts_from).getTime());
}

/**
 * Narrows the window a continuation page has to read to the cursor's side of
 * it. Padded by a second because it only decides which segments to fetch; the
 * exact cut is made per line by `isAfterCursor`.
 */
function narrowRangeToCursor({ from, to }, cursor, order) {
  if (!cursor) return { from, to };
  const cursorMs = new Date(cursor.ts).getTime();
  if (order === "desc") {
    const latest = new Date(cursorMs + 1000);
    return { from, to: to && to < latest ? to : latest };
  }
  const earliest = new Date(cursorMs - 1000);
  return { from: from && from > earliest ? from : earliest, to };
}

// ── Workspace scoping ────────────────────────────────

/**
 * A platform admin signed in with a browser session. Deliberately not "any
 * actor whose role is admin": an API key request carries its ISSUER's
 * identity, so a key minted by an admin arrives with `role: "admin"` too,
 * and must stay confined to the workspace it is bound to.
 */
function isAdminSession(actor) {
  return actor?.role === "admin" && actor?.authMethod !== "api_key";
}

/**
 * Every non-admin request for an agent that belongs to a workspace
 * must name that workspace. `findAccessibleAgentForActor` resolves per-agent
 * access (ownership or membership); this check is what stops an owner, via
 * the ownership fast path, from reading an agent out of a workspace context
 * the request did not ask for.
 *
 * Platform admins are the exception, by product decision: in the Logging
 * page an admin sees every agent across every workspace, so an admin
 * session that names no workspace is let through for any agent. This
 * intentionally departs from the plan's Decision 14 ("workspace-scoped for
 * every actor, including platform admins"). It applies to admin sessions
 * only — see `isAdminSession` for why admin-issued API keys are excluded.
 *
 * A request that DOES name a workspace must name the agent's real one, for
 * every actor including admins. That is input validation, not an access
 * decision: it hides nothing from an admin, who can omit the filter.
 *
 * A null-workspace agent (owned directly by a user, with no
 * workspace row in `workspace_agents`) is reached through the
 * accessible-agent check above, NOT through a workspace filter that would
 * otherwise exclude it for having no workspace — so a request with no
 * `workspaceId` succeeds for such an agent, and a request WITH a
 * `workspaceId` can never succeed for it (there is no workspace it could
 * match), which is the correct behaviour rather than a special case to work
 * around.
 */
async function enforceWorkspaceScope({ agentId, workspaceId, actor = null }, deps = {}) {
  const db = deps.db || require("./db");
  const result = await db.query(
    `SELECT workspace_id FROM workspace_agents WHERE agent_id = $1 LIMIT 1`,
    [agentId],
  );
  const actualWorkspaceId = result.rows[0]?.workspace_id || null;

  if (actualWorkspaceId) {
    if (!workspaceId && isAdminSession(actor)) return;
    if (!workspaceId || workspaceId !== actualWorkspaceId) {
      const error = new Error("Agent belongs to a different workspace than requested");
      error.statusCode = 403;
      error.code = "wrong_workspace";
      throw error;
    }
    return;
  }

  if (workspaceId) {
    const error = new Error("Agent does not belong to any workspace");
    error.statusCode = 403;
    error.code = "wrong_workspace";
    throw error;
  }
}

// ── Recency gap ─────────────────────────────────────────────────

const WORKER_INTERNAL_URL =
  process.env.NORA_WORKER_INTERNAL_URL || "http://worker-provisioner:4001";
const WORKER_INTERNAL_TIMEOUT_MS = Number(process.env.NORA_WORKER_INTERNAL_TIMEOUT_MS) || 2000;
const RECENT_LINES_UNAVAILABLE = "recent_lines_unavailable";

/**
 * Internal backend-api → worker-provisioner call to
 * `GET /internal/log-buffer`, authenticated with the shared JWT_SECRET (see
 * worker.ts's health server extension). Returns `null` when nothing is
 * buffered; throws on any transport/auth failure so the caller can degrade
 * to storage-only results with the "recent lines unavailable" marker rather
 * than fail the whole query.
 *
 * ⚠️ Replica-count caveat: this assumes the request reaches the worker
 * replica holding the requested agent's buffer. See worker.ts's comment on
 * the internal endpoint for what was verified (Helm defaults to 1 replica,
 * with no hard validation enforcing it yet) and why this is written to be
 * safe, not merely optimistic, if that assumption doesn't hold.
 */
async function fetchWorkerBufferOverHttp(agentId, stream) {
  const url = `${WORKER_INTERNAL_URL}/internal/log-buffer?agentId=${encodeURIComponent(agentId)}&stream=${encodeURIComponent(stream)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WORKER_INTERNAL_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { "x-nora-internal-key": String(process.env.JWT_SECRET || "") },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(
        `worker-provisioner internal log-buffer request failed with ${response.status}`,
      );
    }
    const body = await response.json();
    return body && body.found ? body : null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Step 1 of the two-step recency-gap dance: read the live buffer
 * for each requested stream BEFORE storage is pruned/fetched. This must run
 * FIRST, not after — the two orderings fail differently and only one is
 * detectable:
 *
 *   - Storage-first: a flush landing between the storage prune and the
 *     buffer read means the flushed lines were not yet indexed when storage
 *     was pruned, AND are gone from the buffer by the time it's read. They
 *     appear in NEITHER result — a silent, undetectable gap.
 *   - Buffer-first (this function): the same flush means the lines appear
 *     in the buffer snapshot taken here AND in the storage segments fetched
 *     afterward — a duplicate, which `admitRecencyGapLines` below resolves
 *     deterministically via "storage wins on overlap".
 *
 * Skips the call entirely when `to` predates the oldest possible open
 * buffer (approximated as "now minus one flush interval" — see
 * `FLUSH_INTERVAL_MS`'s comment for why this is a conservative
 * approximation rather than an exact figure). An unreachable worker sets
 * `warning` rather than throwing, so the caller can degrade to
 * storage-only results instead of failing the whole query.
 */
async function readBufferSnapshots({ agentId, streams, to }, deps = {}) {
  const fetchBuffer = deps.fetchWorkerBuffer || fetchWorkerBufferOverHttp;
  const snapshots = new Map();
  let warning = null;

  for (const stream of streams) {
    if (to) {
      const oldestPossibleOpenBuffer = Date.now() - FLUSH_INTERVAL_MS;
      if (new Date(to).getTime() < oldestPossibleOpenBuffer) continue;
    }
    try {
      const snapshot = await fetchBuffer(agentId, stream, deps);
      if (snapshot && Array.isArray(snapshot.lines) && snapshot.lines.length) {
        // Buffered lines have no `ord` until they are flushed. Give them the
        // one the flush will, so a page boundary between two lines with the
        // same timestamp has a position the cursor can name.
        snapshots.set(stream, segmentWriterModule.assignOrd(snapshot.lines));
      }
    } catch {
      warning = RECENT_LINES_UNAVAILABLE;
    }
  }

  return { snapshots, warning };
}

/**
 * Applies the same `q`/`levels`/time-window filtering to a live-buffer line
 * that `fetchSegmentLines` already applies to a stored one.
 *
 * Buffer lines arrive from worker-provisioner as already-parsed objects,
 * bypassing `fetchSegmentLines` entirely — so without this they were the
 * only lines in a result that no filter was ever applied to. `q` is matched
 * against `message`, exactly as `fetchSegmentLines` does.
 */
function lineMatchesFilters(line, { q, levelSet, fromMs, toMs }) {
  if (levelSet && !levelSet.has(line.level)) return false;
  if (q && !messageMatches(line, q)) return false;
  return isWithinRange(line, fromMs, toMs);
}

/**
 * Step 2 of the recency-gap dance: once storage has actually been fetched
 * and `newestTsToByStream` reflects the newest segment ACTUALLY READ per
 * stream, admit only the buffer lines strictly newer than that boundary.
 * This is what resolves the buffer-first ordering's known duplicate risk —
 * a line that made it into both the step-1 snapshot and a freshly-flushed
 * segment is dropped here, since storage (the durable copy) wins.
 *
 * `filters` carries the caller's own `q`/`levels`/`from`/`to` so buffered
 * lines are held to the same filters as stored ones (see
 * `lineMatchesFilters`). Before this existed, a filtered query could return
 * buffer lines that matched none of its filters — including lines outside
 * the requested time window entirely — while the storage half of the very
 * same result was filtered correctly.
 */
function admitRecencyGapLines(snapshots, newestTsToByStream, agentId, filters = {}) {
  const levelSet =
    Array.isArray(filters.levels) && filters.levels.length ? new Set(filters.levels) : null;
  const fromMs = filters.from ? new Date(filters.from).getTime() : NaN;
  const toMs = filters.to ? new Date(filters.to).getTime() : NaN;
  const admitted = [];
  for (const [stream, lines] of snapshots.entries()) {
    const boundary = newestTsToByStream.get(stream) || null;
    for (const line of lines) {
      const ts = effectiveTs(line);
      if (boundary && !(new Date(ts).getTime() > new Date(boundary).getTime())) continue;
      if (!lineMatchesFilters(line, { q: filters.q, levelSet, fromMs, toMs })) continue;
      admitted.push({ ...line, agentId, workspaceId: line.workspaceId ?? null });
    }
  }
  return admitted;
}

/**
 * Stands in for a segment an export had to skip. By the time a bad segment is
 * reached the headers are long gone, so without this the file would simply
 * have a hole in it. Shaped like any other line so NDJSON and CSV readers need
 * no special case.
 */
function unreadableSegmentLine(row, from) {
  const startMs = Math.max(new Date(row.ts_from).getTime(), from.getTime());
  const start = new Date(startMs).toISOString();
  const end = new Date(row.ts_to).toISOString();
  return {
    ts: start,
    observed_ts: new Date().toISOString(),
    ts_source: "collector",
    stream: row.stream,
    level: "WARN",
    message:
      `[nora] Stored ${row.stream} logs from ${start} to ${end} could not be read ` +
      "and are missing from this export.",
    trace_id: null,
    span_id: null,
    session_id: null,
    channel: null,
    agentId: row.agent_id,
    workspaceId: row.workspace_id ?? null,
  };
}

// ── searchLogs orchestration ─────────────────

function clampLimit(rawLimit) {
  const parsed = Number.parseInt(rawLimit, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_SEARCH_LIMIT;
  return Math.min(MAX_SEARCH_LIMIT, parsed);
}

function requireAgentId(params) {
  const agentId = typeof params.agentId === "string" ? params.agentId.trim() : "";
  if (!agentId) {
    const error = new Error("agentId is required");
    error.statusCode = 400;
    error.code = "agent_id_required";
    throw error;
  }
  return agentId;
}

function notFoundAgentError() {
  const error = new Error("Agent not found");
  error.statusCode = 404;
  return error;
}

function newReadState() {
  return { readable: 0, unreadable: 0, firstError: null, skippedRows: new Set() };
}

/**
 * Reads one segment for a search, tolerating a segment that cannot be read —
 * a lost or replaced encryption key, a missing object (a restored backup keeps
 * the index rows but not the files), or a storage hiccup. Without this a single
 * bad segment failed the whole search with a 500, hiding every readable line.
 * The count is reported back so the caller can say results may be incomplete.
 */
async function fetchSegmentLinesOrSkip(fetchFn, row, opts, state, logger) {
  try {
    const lines = await fetchFn(row, opts);
    state.readable += 1;
    return lines;
  } catch (error) {
    state.unreadable += 1;
    state.skippedRows.add(row);
    if (!state.firstError) state.firstError = error;
    logger.warn?.(
      `[logSearch] skipping unreadable segment ${row.id} (${row.storage_key}): ${error.message}`,
    );
    return [];
  }
}

/**
 * `searchLogs(params, actor)` — orchestrator. Prune → fetch (waves,
 * concurrency-bounded, early termination) → merge → recency-gap merge.
 *
 * @param {Object} params - `{ workspaceId, agentId, streams, levels, from,
 *   to, q, traceId, cursor, limit, order }`. `agentId` is singular and
 *   required — this endpoint serves one agent's timeline, never a
 *   merged cross-agent view.
 * @param {Object} actor - authenticated actor (`req.user`-shaped).
 * @param {Object} [deps] - dependency injection for tests.
 */
async function searchLogs(params, actor, deps = {}) {
  const db = deps.db || require("./db");
  const findAgentFn = deps.findAccessibleAgentForActor || findAccessibleAgentForActor;

  const agentId = requireAgentId(params);
  const agent = await findAgentFn(agentId, actor, "viewer");
  if (!agent) throw notFoundAgentError();

  // This path requires a LIVE, currently-resolvable agent —
  // `findAccessibleAgentForActor` above already enforces that (it queries
  // `agents` directly), so there is nothing further to do for that item
  // beyond NOT reusing the deleted-agent recovery path, which this
  // function never calls.
  await enforceWorkspaceScope(
    {
      agentId,
      workspaceId: typeof params.workspaceId === "string" ? params.workspaceId : null,
      actor,
    },
    { db },
  );

  const streams = normalizeStreams(params.streams);
  const levels = normalizeLevels(params.levels);
  const from = parseTimeParam(params.from, "from");
  const to = parseTimeParam(params.to, "to");
  const limit = clampLimit(params.limit);
  const cursor = params.cursor ? decodeCursor(params.cursor) : null;
  const order = params.order === "asc" ? "asc" : "desc";
  const concurrency = Number(deps.fetchConcurrency) || DEFAULT_FETCH_CONCURRENCY;
  const dispatcher = deps.dispatcher || sharedDispatcher(concurrency);
  const keyRing = deps.keyRing || segmentWriterModule.loadLogEncryptionKeys();

  // Step 1: read the live buffer BEFORE pruning/fetching storage —
  // see `readBufferSnapshots`'s comment for why this ordering (not the
  // reverse) is what makes the flush-in-the-middle race a detectable
  // duplicate instead of a silent gap. Only meaningful for a newest-first
  // query; an explicitly ascending one reads storage only. Continuation pages
  // need it too: the buffer can hold more lines than one page, and the ones
  // that did not fit exist nowhere else yet. Once paging has moved past the
  // oldest possible open buffer, the narrowed `to` makes this skip the call.
  const pageRange = narrowRangeToCursor({ from, to }, cursor, order);
  const wantsRecencyGap = order === "desc";
  const bufferRead = wantsRecencyGap
    ? await readBufferSnapshots({ agentId, streams, to: pageRange.to }, deps)
    : { snapshots: new Map(), warning: null };

  const selectFn = deps.selectCandidateSegments || selectCandidateSegments;
  const rowsDesc = await selectFn(
    { agentId, streams, from: pageRange.from, to: pageRange.to },
    { db },
  );
  // Rows already come back ts_to DESC (the newest-first default
  // ordering this early-termination scheme optimizes for). An ascending
  // query re-sorts the (cheap — index rows only) array rather than
  // re-querying.
  const orderedRows = order === "asc" ? oldestFirst(rowsDesc) : rowsDesc;
  const fromMs = from ? from.getTime() : NaN;
  const toMs = to ? to.getTime() : NaN;

  const fetchFn = deps.fetchSegmentLines || fetchSegmentLines;
  const collected = [];
  const newestTsToByStream = new Map();
  const readState = newReadState();
  let index = 0;

  while (index < orderedRows.length) {
    const wave = orderedRows.slice(index, index + concurrency);
    index += wave.length;

    // Resolve each row's OWN storage config (fetchFn does this
    // internally via storageConfigForSegmentFn) and group the concurrent
    // fetch by storage_backend so connection pools stay coherent per
    // destination — done here by simply issuing the whole wave's fetches
    // together (Promise.all): rows sharing a backend naturally share the
    // sized dispatcher's connection pool for that origin, while a `local`
    // row in the same wave never touches the dispatcher at all (objectStorage
    // only uses `dispatcher` for the S3/R2 fetch path).
    const results = await Promise.all(
      wave.map((row) =>
        fetchSegmentLinesOrSkip(
          fetchFn,
          row,
          { q: params.q, levels, keyRing, dispatcher },
          readState,
          deps.logger || console,
        ),
      ),
    );
    wave.forEach((row, i) => {
      const current = newestTsToByStream.get(row.stream);
      if (!current || new Date(row.ts_to).getTime() > new Date(current).getTime()) {
        newestTsToByStream.set(row.stream, row.ts_to);
      }
      // Keep only lines this page may return. Lines outside the window or on
      // earlier pages would otherwise count towards `limit` below and stop the
      // read before it reached anything new.
      for (const line of results[i]) {
        if (isWithinRange(line, fromMs, toMs) && isAfterCursor(line, cursor, order)) {
          collected.push(line);
        }
      }
    });

    if (collected.length >= limit) {
      const boundaryRow = orderedRows[index];
      if (!boundaryRow) break;
      const boundaryTs = order === "desc" ? boundaryRow.ts_to : boundaryRow.ts_from;
      const sorted = collected.slice().sort((a, b) => compareLines(a, b, order));
      const nthTs = effectiveTs(sorted[limit - 1]);
      // Strict: an unread line with the same timestamp could still sort first.
      const done =
        order === "desc"
          ? new Date(nthTs).getTime() > new Date(boundaryTs).getTime()
          : new Date(nthTs).getTime() < new Date(boundaryTs).getTime();
      if (done) break;
    }
  }

  // Step 2: now that `newestTsToByStream` reflects the segments
  // ACTUALLY READ, admit only buffer lines strictly newer than that
  // boundary — storage wins on overlap, resolving step 1's buffer-first
  // duplicate risk deterministically.
  if (wantsRecencyGap) {
    collected.push(
      ...admitRecencyGapLines(bufferRead.snapshots, newestTsToByStream, agentId, {
        q: params.q,
        levels,
        from,
        to,
      }),
    );
  }
  // Some segments unreadable is a degraded result; every segment unreadable is
  // far more likely a global problem (storage credentials, storage down), so
  // fail loudly rather than return an empty page that looks like "no logs".
  // Not on a continuation page: it reads only the segments the cursor has left,
  // so a few bad ones at the end are not global, and are reported below.
  if (!cursor && readState.unreadable > 0 && readState.readable === 0) throw readState.firstError;
  const warning = bufferRead.warning;

  const merged = mergeSegments(collected, limit, cursor, order);
  return {
    lines: merged.lines,
    nextCursor: merged.nextCursor,
    ...(warning ? { warning } : {}),
    ...(readState.unreadable > 0 ? { unreadableSegments: readState.unreadable } : {}),
  };
}

// ── streamLogExport orchestration ──────────────────────────────

const EXPORT_MAX_RANGE_MS =
  Number(process.env.NORA_LOG_EXPORT_MAX_RANGE_MS) || DEFAULT_EXPORT_MAX_RANGE_MS;

function assertExportRangeWithinCap(from, to) {
  if (!from || !to) {
    const error = new Error("Log export requires both a from and a to timestamp");
    error.statusCode = 400;
    error.code = "export_range_required";
    throw error;
  }
  const fromMs = new Date(from).getTime();
  const toMs = new Date(to).getTime();
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    const error = new Error("Log export from/to must be valid timestamps");
    error.statusCode = 400;
    error.code = "export_range_invalid";
    throw error;
  }
  const rangeMs = toMs - fromMs;
  if (rangeMs <= 0) {
    const error = new Error("Log export 'to' must be after 'from'");
    error.statusCode = 400;
    error.code = "export_range_invalid";
    throw error;
  }
  if (rangeMs > EXPORT_MAX_RANGE_MS) {
    const maxDays = Math.round(EXPORT_MAX_RANGE_MS / (24 * 60 * 60 * 1000));
    const requestedDays = Math.round(rangeMs / (24 * 60 * 60 * 1000));
    const error = new Error(
      `Requested export range spans ${requestedDays} day(s), which exceeds the maximum exportable ` +
        `range of ${maxDays} day(s). Narrow the from/to range and try again.`,
    );
    error.statusCode = 400;
    error.code = "export_range_too_large";
    throw error;
  }
}

const CSV_HEADER =
  "ts,observed_ts,ts_source,stream,level,message,trace_id,span_id,session_id,channel";
const CSV_FIELDS = [
  "ts",
  "observed_ts",
  "ts_source",
  "stream",
  "level",
  "message",
  "trace_id",
  "span_id",
  "session_id",
  "channel",
];

function csvEscape(value) {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function csvRow(line) {
  return CSV_FIELDS.map((field) => csvEscape(line[field])).join(",");
}

/**
 * Mirrors the admin audit export's `nora-audit-<iso>.csv` naming
 * convention (see `admin-dashboard/pages/audit.tsx`'s `extractFilename` /
 * `handleExport`) — an ISO-timestamped filename, extension matching format.
 */
function exportFilename(format) {
  const iso = new Date().toISOString().replace(/[:.]/g, "-");
  return `nora-logs-${iso}.${format === "csv" ? "csv" : "ndjson"}`;
}

function resolveExportFormat(params = {}) {
  if (params.format === "csv") return "csv";
  if (params.format === "ndjson") return "ndjson";
  if (typeof params.accept === "string" && params.accept.includes("text/csv")) return "csv";
  return "ndjson";
}

/**
 * `streamLogExport(params, actor, res, deps)` — reuses
 * `selectCandidateSegments`/`fetchSegmentLines` but writes to
 * `res` incrementally as results become available, never buffering the
 * whole export.
 *
 * Incremental-but-correct ordering: lines are held in a small pending
 * buffer only until a "safe boundary" is known — the ts_from of the next
 * not-yet-fetched candidate segment (rows are walked in ascending ts_from
 * order for export). Any pending line before that boundary can never be
 * superseded by anything still to come, so it is safe to sort and flush.
 * This is the same partitioned-merge idea `searchLogs`'s early-termination
 * boundary check uses, applied to guarantee full-range ordering instead of
 * to cut a fetch short — it is what keeps memory bounded to "segments
 * currently in flight" rather than "the whole export."
 *
 * Recency gap: this closes the same last-few-minutes window `searchLogs` does,
 * via the same buffer-first/storage-wins approach, so export and search return
 * the same lines for any range touching the last ~15 minutes.
 */
async function streamLogExport(params, actor, res, deps = {}) {
  const db = deps.db || require("./db");
  const findAgentFn = deps.findAccessibleAgentForActor || findAccessibleAgentForActor;

  const agentId = requireAgentId(params);
  const agent = await findAgentFn(agentId, actor, "viewer");
  if (!agent) throw notFoundAgentError();

  await enforceWorkspaceScope(
    {
      agentId,
      workspaceId: typeof params.workspaceId === "string" ? params.workspaceId : null,
      actor,
    },
    { db },
  );

  assertExportRangeWithinCap(params.from, params.to);

  const streams = normalizeStreams(params.streams);
  const levels = normalizeLevels(params.levels);
  const from = new Date(params.from);
  const to = new Date(params.to);
  const format = resolveExportFormat(params);
  const concurrency = Number(deps.fetchConcurrency) || DEFAULT_FETCH_CONCURRENCY;
  const dispatcher = deps.dispatcher || sharedDispatcher(concurrency);
  const keyRing = deps.keyRing || segmentWriterModule.loadLogEncryptionKeys();

  // Recency gap, step 1 — the same buffer-first ordering `searchLogs` uses,
  // for the same reason (see `readBufferSnapshots`): reading storage first
  // would turn a flush landing mid-request into a silent gap instead of a
  // recoverable duplicate. Export previously skipped this entirely and read
  // storage only, which meant an export and a search over the IDENTICAL
  // range disagreed for anything still sitting in an unflushed buffer —
  // export silently omitted it, despite both endpoints documenting "the
  // same filters." `readBufferSnapshots` skips the worker call outright when
  // `to` predates the oldest possible open buffer, so a historical export
  // pays nothing for this.
  const bufferRead = await readBufferSnapshots({ agentId, streams, to }, deps);

  const selectFn = deps.selectCandidateSegments || selectCandidateSegments;
  const rowsDesc = await selectFn({ agentId, streams, from, to }, { db });
  const orderedRows = oldestFirst(rowsDesc);

  const fetchFn = deps.fetchSegmentLines || fetchSegmentLines;

  // Headers wait for the first body byte, so an export that turns out to have
  // nothing readable can still fail with an ordinary JSON error.
  let started = false;
  const startResponse = () => {
    if (started) return;
    started = true;
    const filename = exportFilename(format);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader(
      "Content-Type",
      format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
    );
    // A stream has no envelope to carry `searchLogs`'s `warning` field, so the
    // degraded-worker signal goes in a header instead.
    if (bufferRead.warning) {
      res.setHeader("X-Nora-Log-Warning", bufferRead.warning);
    }
    if (format === "csv") {
      res.write(CSV_HEADER + "\r\n");
    }
  };

  const writeLine = (line) => {
    startResponse();
    if (format === "csv") {
      res.write(csvRow(line) + "\r\n");
    } else {
      res.write(JSON.stringify(line) + "\n");
    }
  };

  let pending = [];
  let index = 0;
  const newestTsToByStream = new Map();
  const readState = newReadState();
  while (index < orderedRows.length) {
    const wave = orderedRows.slice(index, index + concurrency);
    index += wave.length;

    const results = await Promise.all(
      wave.map((row) =>
        fetchSegmentLinesOrSkip(
          fetchFn,
          row,
          { q: params.q, levels, keyRing, dispatcher },
          readState,
          deps.logger || console,
        ),
      ),
    );
    wave.forEach((row, i) => {
      const current = newestTsToByStream.get(row.stream);
      if (!current || new Date(row.ts_to).getTime() > new Date(current).getTime()) {
        newestTsToByStream.set(row.stream, row.ts_to);
      }
      for (const line of results[i]) {
        if (isWithinRange(line, from.getTime(), to.getTime())) pending.push(line);
      }
      if (readState.skippedRows.has(row)) pending.push(unreadableSegmentLine(row, from));
    });
    pending.sort((a, b) => compareLines(a, b, "asc"));

    const boundaryRow = orderedRows[index];
    if (!boundaryRow) break; // No more candidates — the tail flush below handles what's pending.
    if (readState.readable === 0) continue; // Nothing readable yet — see the all-unreadable check.
    const boundaryTs = boundaryRow.ts_from;
    const safeCount = pending.findIndex(
      (line) => new Date(effectiveTs(line)).getTime() >= new Date(boundaryTs).getTime(),
    );
    const splitAt = safeCount === -1 ? pending.length : safeCount;
    for (let i = 0; i < splitAt; i++) writeLine(pending[i]);
    pending = pending.slice(splitAt);
  }

  // Same rule as `searchLogs`: nothing readable at all points at a global
  // problem, so fail rather than hand over a file with no logs in it. No byte
  // has been written yet in that case.
  if (readState.unreadable > 0 && readState.readable === 0) throw readState.firstError;

  // Recency gap, step 2 — admit only buffer lines strictly newer than the
  // newest segment ACTUALLY READ per stream, so a line caught by both the
  // step-1 snapshot and a segment flushed mid-request is written once, with
  // storage (the durable copy) winning. Buffered lines are by definition the
  // newest content, so they sort into the tail; they are merged with
  // whatever is still pending rather than appended blindly, since a pending
  // line from one stream can be newer than an admitted line from another.
  const admitted = admitRecencyGapLines(bufferRead.snapshots, newestTsToByStream, agentId, {
    q: params.q,
    levels,
    from,
    to,
  });
  const tail = pending.concat(admitted).sort((a, b) => compareLines(a, b, "asc"));
  for (const line of tail) writeLine(line);

  startResponse(); // An empty export still needs its headers (and CSV header row).
  res.end();
}

/**
 * `listLoggingAgents(actor, { workspaceId }, deps)` — the agents the Logging
 * page may offer this actor, each with the workspace it actually belongs to.
 *
 *   - An API key sees the agents in its bound workspace (`workspaceId`).
 *   - An admin session sees every agent on the installation.
 *   - Anyone else sees agents they own, plus agents in workspaces they are a
 *     member of. Unassigned agents they don't own stay invisible.
 *
 * Separate from `GET /api/agents` on purpose. That list is shared by the
 * whole dashboard, and admins seeing every agent is a Logging-only rule. It
 * also selects `a.*`, which includes each agent's gateway token — acceptable
 * for a user's own agents, not for a dropdown listing every other user's.
 * This returns only what the agent picker renders.
 *
 * The workspace attached to each agent is its REAL workspace, not the subset
 * the caller is a member of. `GET /api/agents` attaches only the caller's
 * memberships, so an owner who had left their agent's workspace got that
 * agent back with no workspace, sent none, and was rejected by
 * `enforceWorkspaceScope`.
 */
async function listLoggingAgents(actor, { workspaceId = null } = {}, deps = {}) {
  const db = deps.db || require("./db");
  let where;
  let params;
  if (workspaceId) {
    where = "wa.workspace_id = $1";
    params = [workspaceId];
  } else if (isAdminSession(actor)) {
    where = "TRUE";
    params = [];
  } else {
    where = `a.user_id = $1
          OR EXISTS (
            SELECT 1 FROM workspace_members m
             WHERE m.workspace_id = wa.workspace_id AND m.user_id = $1
          )`;
    params = [actor?.id ?? null];
  }
  const result = await db.query(
    `SELECT a.id, a.name, a.runtime_family, a.deploy_target,
            w.id AS workspace_id, w.name AS workspace_name
       FROM agents a
       LEFT JOIN workspace_agents wa ON wa.agent_id = a.id
       LEFT JOIN workspaces w ON w.id = wa.workspace_id
      WHERE ${where}
      ORDER BY a.created_at DESC`,
    params,
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    runtime_family: row.runtime_family,
    deploy_target: row.deploy_target,
    workspaces: row.workspace_id ? [{ id: row.workspace_id, name: row.workspace_name }] : [],
  }));
}

module.exports = {
  searchLogs,
  listLoggingAgents,
  selectCandidateSegments,
  mergeSegments,
  encodeCursor,
  decodeCursor,
  fetchSegmentLines,
  fetchSegmentLinesOrSkip,
  newReadState,
  parseTimeParam,
  streamLogExport,
  assertExportRangeWithinCap,
  exportFilename,
  csvEscape,
  compareLines,
  effectiveTs,
  enforceWorkspaceScope,
  fetchWorkerBufferOverHttp,
  RECENT_LINES_UNAVAILABLE,
  DEFAULT_FETCH_CONCURRENCY,
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  EXPORT_MAX_RANGE_MS,
};
