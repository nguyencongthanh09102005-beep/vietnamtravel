import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export type SqlValue = string | number | null;
export type DbRow = Record<string, SqlValue>;
export interface QueryResult { rows: DbRow[]; changes: number; }

const schema = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL, avatar_url TEXT, created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS user_travel_data (
    user_id TEXT PRIMARY KEY, saved_provinces TEXT NOT NULL DEFAULT '[]',
    visited_provinces TEXT NOT NULL DEFAULT '[]', ai_chats TEXT NOT NULL DEFAULT '{}',
    itineraries TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
    consumed_at INTEGER, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    scope TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id)',
  `CREATE TABLE IF NOT EXISTS travel_plans (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    title TEXT NOT NULL,
    days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 14),
    party_size INTEGER NOT NULL CHECK(party_size BETWEEN 1 AND 20),
    budget_vnd INTEGER NOT NULL CHECK(budget_vnd > 0),
    travel_style TEXT NOT NULL,
    plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  'CREATE INDEX IF NOT EXISTS travel_plans_user_idx ON travel_plans(user_id,updated_at DESC)',
  `CREATE TABLE IF NOT EXISTS place_geocodes (
    query_key TEXT PRIMARY KEY, lat REAL, lon REAL,
    label TEXT NOT NULL, checked_at INTEGER NOT NULL
  )`,
  // Additive, non-destructive catalog schema. Existing manual province data
  // stays in source code until import and read-side fallback are tested.
  // A candidate version must be approved before it can become the active item.
  `CREATE TABLE IF NOT EXISTS travel_content_versions (
    version_id TEXT PRIMARY KEY,
    content_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    section TEXT NOT NULL CHECK(section IN ('overview','history','places','cuisine')),
    payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
    source_kind TEXT NOT NULL CHECK(source_kind IN ('legacy_manual','verified_external','ai_draft')),
    source_ref TEXT,
    reviewed_status TEXT NOT NULL DEFAULT 'pending'
      CHECK(reviewed_status IN ('pending','approved','rejected')),
    checked_at TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS content_versions_item_idx ON travel_content_versions(content_id,created_at DESC)',
  `CREATE TABLE IF NOT EXISTS travel_content_items (
    content_id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    section TEXT NOT NULL CHECK(section IN ('overview','history','places','cuisine')),
    current_version_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(current_version_id) REFERENCES travel_content_versions(version_id)
  )`,
  'CREATE INDEX IF NOT EXISTS travel_content_province_idx ON travel_content_items(province_id,section)',
  `CREATE TABLE IF NOT EXISTS travel_content_quarantine (
    content_id TEXT PRIMARY KEY,
    old_version_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    section TEXT NOT NULL,
    reason TEXT NOT NULL,
    quarantined_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS travel_content_refresh_runs (
    day_key TEXT PRIMARY KEY, state TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0, staged INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL, finished_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS travel_admin_checks (
    day_key TEXT PRIMARY KEY,
    observed_count INTEGER NOT NULL,
    observed_hash TEXT NOT NULL,
    state TEXT NOT NULL,
    checked_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS travel_admin_candidates (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL CHECK(category IN ('count_mismatch','source_changed','official_news')),
    title TEXT NOT NULL, source_url TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','reviewed','dismissed')),
    discovered_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS travel_province_aliases (
    alias_name TEXT PRIMARY KEY, province_id TEXT NOT NULL,
    source_url TEXT NOT NULL, approved_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS travel_content_enrichment (
    scan_key TEXT PRIMARY KEY,
    checked_at TEXT NOT NULL,
    found INTEGER NOT NULL DEFAULT 0,
    approved INTEGER NOT NULL DEFAULT 0,
    pending INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS travel_source_leads (
    lead_id TEXT PRIMARY KEY, source_id TEXT NOT NULL,
    article_url TEXT NOT NULL UNIQUE,
    headline TEXT NOT NULL, summary TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'unknown',
    province_id TEXT, subject TEXT NOT NULL DEFAULT '',
    review_status TEXT NOT NULL DEFAULT 'pending'
      CHECK(review_status IN ('pending','reviewed','discarded')),
    first_seen_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS trusted_news_review_idx ON travel_source_leads(review_status,first_seen_at)',
  // Both pipelines use this queue; neither RSS nor fuzzy photo search can
  // publish a card. Province+section+canonical identity prevents duplicates.
  `CREATE TABLE IF NOT EXISTS travel_core_candidates (
    candidate_id TEXT PRIMARY KEY,
    province_id TEXT NOT NULL,
    section TEXT NOT NULL CHECK(section IN ('places','cuisine')),
    subject_key TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','ready_for_review','published','rejected')),
    is_core_data INTEGER NOT NULL DEFAULT 0,
    image_url TEXT NOT NULL DEFAULT '',
    image_license TEXT NOT NULL DEFAULT '',
    image_credit_url TEXT NOT NULL DEFAULT '',
    image_attribution TEXT NOT NULL DEFAULT '',
    photo_reviewed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(province_id,section,subject_key)
  )`,
  `CREATE TABLE IF NOT EXISTS travel_core_candidate_sources (
    candidate_id TEXT NOT NULL,
    url TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_role TEXT NOT NULL,
    independent_host TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    PRIMARY KEY(candidate_id,url),
    FOREIGN KEY(candidate_id) REFERENCES travel_core_candidates(candidate_id)
  )`,
  `CREATE TABLE IF NOT EXISTS travel_image_candidates (
    image_id TEXT PRIMARY KEY,
    content_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    section TEXT NOT NULL CHECK(section IN ('places','cuisine')),
    subject_name TEXT NOT NULL,
    image_url TEXT NOT NULL,
    source_url TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    license TEXT NOT NULL,
    attribution TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending'
      CHECK(state IN ('pending','approved','rejected')),
    created_at TEXT NOT NULL,
    UNIQUE(content_id,source_url)
  )`,
  'CREATE INDEX IF NOT EXISTS travel_image_pending_idx ON travel_image_candidates(content_id,state)',
  `CREATE TABLE IF NOT EXISTS travel_external_geodata (
    osm_type TEXT NOT NULL CHECK(osm_type IN ('node','way','relation')),
    osm_id INTEGER NOT NULL,
    candidate_id TEXT NOT NULL,
    province_id TEXT NOT NULL,
    name TEXT NOT NULL,
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    category TEXT NOT NULL,
    source_url TEXT NOT NULL,
    license TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    PRIMARY KEY (osm_type,osm_id)
  )`,
  'CREATE INDEX IF NOT EXISTS travel_osm_by_province_idx ON travel_external_geodata(province_id)',
  // Small, province-specific Wikipedia coordinates accepted only for known
  // destination names whose article text confirms the correct province.
  // Never published as editorial content or image records automatically.
  `CREATE TABLE IF NOT EXISTS travel_wikipedia_geodata (
    province_id TEXT NOT NULL,
    name TEXT NOT NULL,
    latitude REAL NOT NULL,
    longitude REAL NOT NULL,
    source_url TEXT NOT NULL,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY(province_id,name)
  )`,
  'CREATE INDEX IF NOT EXISTS travel_wiki_province_idx ON travel_wikipedia_geodata(province_id)',
  `CREATE TABLE IF NOT EXISTS travel_wiki_bootstrap (
    province_id TEXT PRIMARY KEY,
    attempted_at INTEGER NOT NULL,
    found INTEGER NOT NULL DEFAULT 0
  )`,


  `CREATE TABLE IF NOT EXISTS travel_sync_control (
    id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL DEFAULT 1,
    batch INTEGER NOT NULL DEFAULT 6, interval_hours INTEGER NOT NULL DEFAULT 24,
    next_at INTEGER NOT NULL DEFAULT 0, lease TEXT, expires INTEGER NOT NULL DEFAULT 0,
    day TEXT, calls INTEGER NOT NULL DEFAULT 0
  )`,
  'INSERT OR IGNORE INTO travel_sync_control(id) VALUES(1)',
  `CREATE TABLE IF NOT EXISTS travel_sync_checks (
    version_id TEXT PRIMARY KEY, checked INTEGER NOT NULL, retry INTEGER NOT NULL,
    result TEXT NOT NULL, detail TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS travel_sync_media (
    version_id TEXT PRIMARY KEY, content_id TEXT NOT NULL, previous_id TEXT,
    original_url TEXT NOT NULL, mime TEXT NOT NULL, bytes TEXT NOT NULL, created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS travel_media_owner ON travel_sync_media(content_id)',
  `CREATE TABLE IF NOT EXISTS travel_admin_audit (
    audit_id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL,
    content_id TEXT, version_id TEXT, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS travel_admin_jobs (
    job_id TEXT PRIMARY KEY, province_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('photos','sources')),
    state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','completed','failed')),
    attempts INTEGER NOT NULL DEFAULT 0, requested_by TEXT NOT NULL,
    result_json TEXT NOT NULL DEFAULT '{}', error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS admin_jobs_status_idx ON travel_admin_jobs(state,created_at)',
  `CREATE TABLE IF NOT EXISTS travel_content_source_suggestions (
    content_id TEXT NOT NULL,province_id TEXT NOT NULL,section TEXT NOT NULL,
    source_url TEXT NOT NULL,title TEXT NOT NULL,snippet TEXT NOT NULL,
    source_host TEXT NOT NULL,provider TEXT NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'suggested',
    created_at TEXT NOT NULL,
    PRIMARY KEY(content_id,source_url)
  )`,
  'CREATE INDEX IF NOT EXISTS source_suggestions_content_idx ON travel_content_source_suggestions(content_id,review_status)',
];

const hosted = () => Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
const remoteConfig = () => ({
  url: process.env.TURSO_DATABASE_URL?.trim() ?? '',
  token: process.env.TURSO_AUTH_TOKEN?.trim() ?? '',
});

export function databaseConfigured() {
  const { url, token } = remoteConfig();
  return Boolean(url && token) || !hosted();
}

function remoteEndpoint(url: string) {
  const parsed = new URL(url);
  if (!['libsql:', 'https:'].includes(parsed.protocol)) throw new Error('INVALID_TURSO_URL');
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('INVALID_TURSO_URL');
  // URL.protocol cannot reliably switch a non-special "libsql:" scheme to "https:".
  return 'https://' + parsed.host + '/v2/pipeline';
}

function toHrana(value: SqlValue) {
  if (value === null) return { type: 'null' };
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? { type: 'integer', value: String(value) }
      : { type: 'float', value };
  }
  return { type: 'text', value };
}

interface HranaValue { type: 'text' | 'integer' | 'float' | 'null' | 'blob'; value?: string | number; }
interface HranaPayload {
  results?: Array<{
    type: 'ok' | 'error';
    response?: {
      type: string;
      result?: { cols: Array<{ name: string | null }>; rows: HranaValue[][]; affected_row_count?: number };
    };
    error?: { message: string };
  }>;
}

async function remoteRaw(sql: string, args: SqlValue[] = []): Promise<QueryResult> {
  const { url, token } = remoteConfig();
  if (!url || !token) throw new Error('REMOTE_DATABASE_NOT_CONFIGURED');
  const response = await fetch(remoteEndpoint(url), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      requests: [
        { type: 'execute', stmt: { sql, args: args.map(toHrana), want_rows: true } },
        { type: 'close' },
      ],
    }),
  });
  if (!response.ok) throw new Error(`REMOTE_DATABASE_HTTP_${response.status}`);
  const payload = await response.json() as HranaPayload;
  const result = payload.results?.[0];
  if (!result || result.type !== 'ok' || !result.response?.result) {
    throw new Error('REMOTE_DATABASE_QUERY_FAILED: ' + (result?.error?.message ?? 'Unknown error').slice(0, 160));
  }
  const data = result.response.result;
  const rows = data.rows.map((row) => {
    const obj: DbRow = {};
    row.forEach((cell, index) => {
      const name = data.cols[index]?.name;
      if (!name) return;
      if (cell.type === 'null') obj[name] = null;
      else if (cell.type === 'integer' || cell.type === 'float') obj[name] = Number(cell.value);
      else obj[name] = String(cell.value ?? '');
    });
    return obj;
  });
  return { rows, changes: data.affected_row_count ?? 0 };
}

let localDb: import('node:sqlite').DatabaseSync | null = null;

/**
 * Release the native SQLite file handle on test teardown or local shutdown.
 * Windows does not allow unlinking an SQLite file while DatabaseSync is open.
 * Call only after all requests using the local database have settled.
 */
export function closeLocalDatabase() {
  if (localDb) {
    localDb.close();
    localDb = null;
  }
  ready = undefined;
}

async function localRaw(sql: string, args: SqlValue[] = []): Promise<QueryResult> {
  if (!localDb) {
    const { DatabaseSync } = await import('node:sqlite');
    const filename = resolve(process.env.LOCAL_DB_PATH || '.data/vietnamtravel.sqlite');
    mkdirSync(dirname(filename), { recursive: true });
    localDb = new DatabaseSync(filename);
    localDb.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  }
  const statement = localDb.prepare(sql);
  if (statement.columns().length) {
    const rows = statement.all(...args).map((record) => {
      const row: DbRow = {};
      for (const [key, value] of Object.entries(record)) {
        row[key] = typeof value === 'bigint' ? Number(value) : value as SqlValue;
      }
      return row;
    });
    return { rows, changes: 0 };
  }
  const meta = statement.run(...args);
  return { rows: [], changes: Number(meta.changes) };
}

const raw = (sql: string, args: SqlValue[] = []) =>
  remoteConfig().url || hosted() ? remoteRaw(sql, args) : localRaw(sql, args);

let ready: Promise<void> | undefined;
async function ensureSchema() {
  if (!databaseConfigured()) throw new Error('DATABASE_NOT_CONFIGURED');
  ready ??= (async () => {
    for (const sql of schema) await raw(sql);
  })().catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  await ready;
}

export async function dbQuery(sql: string, args: SqlValue[] = []): Promise<QueryResult> {
  await ensureSchema();
  return raw(sql, args);
}

export async function dbOne(sql: string, args: SqlValue[] = []): Promise<DbRow | null> {
  return (await dbQuery(sql, args)).rows[0] ?? null;
}
