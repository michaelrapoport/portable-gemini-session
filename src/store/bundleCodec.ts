import {
  PortableSessionBundle,
  PortableSessionBundleSchema,
  SessionRecord,
  TurnRecord,
} from '../types.js';
import { SqliteSessionStore } from './sqliteStore.js';

const SENSITIVE_KEY_NORMALIZED = new Set([
  'apikey',
  'xgoogapikey',
  'refreshtoken',
  'accesstoken',
  'idtoken',
  'clientsecret',
  'privatekey',
  'privatekeyid',
  'authorization',
  'proxyauthorization',
  'bearer',
  'password',
  'secret',
  'credentials',
  'authprofile',
  'cookie',
  'setcookie',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_NORMALIZED.has(normalizeKey(key));
}

/**
 * Recursively strips any credential/secret fields from arbitrary nested metadata
 * before writing portable `.gsession.json` bundles.
 */
export function scrubSecrets<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => scrubSecrets(item)) as unknown as T;
  }

  const input = value as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(input)) {
    if (isSensitiveKey(key)) {
      continue;
    }
    cleaned[key] = scrubSecrets(val);
  }

  return cleaned as T;
}

/**
 * Throws if any sensitive credential keys are found anywhere inside `value`.
 */
export function assertNoSecrets(value: unknown, path = '$'): void {
  if (value === null || value === undefined || typeof value !== 'object') {
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoSecrets(item, `${path}[${index}]`));
    return;
  }

  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const nextPath = `${path}.${key}`;
    if (isSensitiveKey(key)) {
      throw new Error(`Secret field detected in portable bundle at ${nextPath}`);
    }
    assertNoSecrets(val, nextPath);
  }
}

/**
 * Produces deterministic key-ordered copies of objects for stable JSON serialization.
 */
function sortKeysDeterministic(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sortKeysDeterministic(item));
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = sortKeysDeterministic(obj[key]);
  }
  return sorted;
}

export interface ExportBundleOptions {
  headTurnId?: string;
  exportedAt?: string;
}

export function exportBundle(
  store: SqliteSessionStore,
  sessionId: string,
  options: ExportBundleOptions = {}
): PortableSessionBundle {
  const session = store.getSession(sessionId);
  if (!session) {
    throw new Error(`Session not found: ${sessionId}`);
  }

  const turns = options.headTurnId
    ? store.getBranchHistory(sessionId, options.headTurnId)
    : store.getAllTurns(sessionId);

  const exportedSession: SessionRecord = scrubSecrets({
    ...session,
    activeHeadTurnId: options.headTurnId ?? session.activeHeadTurnId,
  });

  const exportedTurns: TurnRecord[] = turns.map((turn) => scrubSecrets(turn));

  const bundle: PortableSessionBundle = PortableSessionBundleSchema.parse({
    schemaVersion: 1,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    session: exportedSession,
    turns: exportedTurns,
  });

  assertNoSecrets(bundle);
  return bundle;
}

export function serializeBundle(bundle: PortableSessionBundle): string {
  assertNoSecrets(bundle);
  return `${JSON.stringify(sortKeysDeterministic(bundle), null, 2)}\n`;
}

export interface ImportBundleOptions {
  title?: string;
}

export function importBundle(
  store: SqliteSessionStore,
  bundleInput: string | PortableSessionBundle,
  options: ImportBundleOptions = {}
): { session: SessionRecord; importedTurnCount: number } {
  const raw =
    typeof bundleInput === 'string'
      ? (JSON.parse(bundleInput) as unknown)
      : bundleInput;

  const parsed = PortableSessionBundleSchema.parse(raw);
  const scrubbedSession = scrubSecrets(parsed.session);
  const scrubbedTurns = parsed.turns.map((turn) => scrubSecrets(turn));

  return store.importSessionGraph(scrubbedSession, scrubbedTurns, options.title);
}
