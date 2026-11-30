import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Content, Part } from '@google/genai';
import {
  BackendKind,
  CanonicalGenerationConfig,
  CanonicalPart,
  CanonicalUsageMetadata,
  GenerationConfigSchema,
  PartSchema,
  SessionRecord,
  TurnRecord,
  TurnRole,
  UsageMetadataSchema,
} from '../types.js';

interface RawSessionRow {
  id: string;
  title: string | null;
  default_model: string;
  system_instruction: string | null;
  generation_config_json: string | null;
  active_head_turn_id: string | null;
  created_at: number;
  updated_at: number;
}

interface RawTurnRow {
  id: string;
  session_id: string;
  parent_turn_id: string | null;
  role: string;
  parts_json: string;
  backend_kind: string | null;
  model_used: string | null;
  usage_json: string | null;
  created_at: number;
}

export interface CreateSessionInput {
  id?: string;
  title?: string | null;
  defaultModel: string;
  systemInstruction?: string | null;
  generationConfig?: CanonicalGenerationConfig | null;
  createdAt?: number;
}

export interface UpdateSessionPatch {
  title?: string | null;
  defaultModel?: string;
  systemInstruction?: string | null;
  generationConfig?: CanonicalGenerationConfig | null;
  activeHeadTurnId?: string | null;
}

export interface AppendTurnInput {
  id?: string;
  sessionId: string;
  parentTurnId?: string | null;
  role: TurnRole;
  parts: CanonicalPart[];
  backendKind?: BackendKind | null;
  modelUsed?: string | null;
  usage?: CanonicalUsageMetadata | null;
  createdAt?: number;
  updateHead?: boolean;
}

export interface TurnPairItemInput {
  id?: string;
  role: TurnRole;
  parts: CanonicalPart[];
  backendKind?: BackendKind | null;
  modelUsed?: string | null;
  usage?: CanonicalUsageMetadata | null;
  createdAt?: number;
}

/**
 * Synchronous SQLite session store backed by Node's built-in `node:sqlite` (`DatabaseSync`).
 * Stores sessions and branching turn trees with WAL journaling and foreign-key enforcement.
 */
export class SqliteSessionStore {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initialize();
  }

  private initialize(): void {
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT,
        default_model TEXT NOT NULL,
        system_instruction TEXT,
        generation_config_json TEXT,
        active_head_turn_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS turns (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        parent_turn_id TEXT REFERENCES turns(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'model')),
        parts_json TEXT NOT NULL,
        backend_kind TEXT CHECK (backend_kind IS NULL OR backend_kind IN ('vertexai', 'gemini-api')),
        model_used TEXT,
        usage_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_turns_session_created
        ON turns (session_id, created_at);

      CREATE INDEX IF NOT EXISTS idx_turns_parent
        ON turns (parent_turn_id);
    `);
  }

  runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error if transaction is already closed
      }
      throw error;
    }
  }

  getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode;').get() as { journal_mode?: string } | undefined;
    return row?.journal_mode ?? 'unknown';
  }

  createSession(input: CreateSessionInput): SessionRecord {
    const now = input.createdAt ?? Date.now();
    const id = input.id ?? randomUUID();
    const title = input.title ?? null;
    const systemInstruction = input.systemInstruction ?? null;
    const generationConfig = input.generationConfig
      ? GenerationConfigSchema.parse(input.generationConfig)
      : null;

    this.db
      .prepare(
        `INSERT INTO sessions (
          id, title, default_model, system_instruction, generation_config_json,
          active_head_turn_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`
      )
      .run(
        id,
        title,
        input.defaultModel,
        systemInstruction,
        generationConfig ? JSON.stringify(generationConfig) : null,
        now,
        now
      );

    return {
      id,
      title,
      defaultModel: input.defaultModel,
      systemInstruction,
      generationConfig,
      activeHeadTurnId: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  getSession(sessionId: string): SessionRecord | null {
    const row = this.db
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(sessionId) as RawSessionRow | undefined;
    return row ? this.mapSessionRow(row) : null;
  }

  listSessions(): SessionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM sessions ORDER BY updated_at DESC, rowid DESC')
      .all() as unknown as RawSessionRow[];
    return rows.map((row) => this.mapSessionRow(row));
  }

  updateSession(sessionId: string, patch: UpdateSessionPatch): SessionRecord {
    const existing = this.getSession(sessionId);
    if (!existing) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const nextTitle = patch.title !== undefined ? patch.title : existing.title;
    const nextModel = patch.defaultModel !== undefined ? patch.defaultModel : existing.defaultModel;
    const nextSystem =
      patch.systemInstruction !== undefined ? patch.systemInstruction : existing.systemInstruction;
    const nextConfig =
      patch.generationConfig !== undefined
        ? patch.generationConfig
          ? GenerationConfigSchema.parse(patch.generationConfig)
          : null
        : existing.generationConfig;
    const nextHead =
      patch.activeHeadTurnId !== undefined ? patch.activeHeadTurnId : existing.activeHeadTurnId;

    if (nextHead !== null) {
      const headTurn = this.getTurn(nextHead);
      if (!headTurn || headTurn.sessionId !== sessionId) {
        throw new Error(`Turn ${nextHead} does not belong to session ${sessionId}`);
      }
    }

    const updatedAt = Date.now();
    this.db
      .prepare(
        `UPDATE sessions
         SET title = ?, default_model = ?, system_instruction = ?,
             generation_config_json = ?, active_head_turn_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextTitle,
        nextModel,
        nextSystem,
        nextConfig ? JSON.stringify(nextConfig) : null,
        nextHead,
        updatedAt,
        sessionId
      );

    return {
      id: existing.id,
      title: nextTitle,
      defaultModel: nextModel,
      systemInstruction: nextSystem,
      generationConfig: nextConfig,
      activeHeadTurnId: nextHead,
      createdAt: existing.createdAt,
      updatedAt,
    };
  }

  deleteSession(sessionId: string): boolean {
    const res = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    return Number(res.changes) > 0;
  }

  getTurn(turnId: string): TurnRecord | null {
    const row = this.db
      .prepare('SELECT * FROM turns WHERE id = ?')
      .get(turnId) as RawTurnRow | undefined;
    return row ? this.mapTurnRow(row) : null;
  }

  getAllTurns(sessionId: string): TurnRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM turns WHERE session_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(sessionId) as unknown as RawTurnRow[];
    return rows.map((row) => this.mapTurnRow(row));
  }

  appendTurn(input: AppendTurnInput): TurnRecord {
    return this.runInTransaction(() => {
      const session = this.getSession(input.sessionId);
      if (!session) {
        throw new Error(`Session not found: ${input.sessionId}`);
      }

      const resolvedParentId =
        input.parentTurnId === undefined ? session.activeHeadTurnId : input.parentTurnId;

      if (resolvedParentId !== null) {
        const parent = this.getTurn(resolvedParentId);
        if (!parent || parent.sessionId !== input.sessionId) {
          throw new Error(
            `Parent turn ${resolvedParentId} not found in session ${input.sessionId}`
          );
        }
      }

      const turn = this.insertTurnRow({
        id: input.id ?? randomUUID(),
        sessionId: input.sessionId,
        parentTurnId: resolvedParentId,
        role: input.role,
        parts: input.parts,
        backendKind: input.backendKind ?? null,
        modelUsed: input.modelUsed ?? null,
        usage: input.usage ?? null,
        createdAt: input.createdAt ?? Date.now(),
      });

      if (input.updateHead !== false) {
        this.db
          .prepare('UPDATE sessions SET active_head_turn_id = ?, updated_at = ? WHERE id = ?')
          .run(turn.id, turn.createdAt, input.sessionId);
      }

      return turn;
    });
  }

  /**
   * Atomically appends a user turn and its corresponding model response turn in a single
   * SQLite transaction, updating `active_head_turn_id` to the model turn.
   */
  appendTurnPair(
    sessionId: string,
    userInput: Omit<TurnPairItemInput, 'role'>,
    modelInput: Omit<TurnPairItemInput, 'role'>,
    parentTurnId?: string | null
  ): { userTurn: TurnRecord; modelTurn: TurnRecord } {
    return this.runInTransaction(() => {
      const session = this.getSession(sessionId);
      if (!session) {
        throw new Error(`Session not found: ${sessionId}`);
      }

      const rootParentId =
        parentTurnId === undefined ? session.activeHeadTurnId : parentTurnId;

      if (rootParentId !== null) {
        const parent = this.getTurn(rootParentId);
        if (!parent || parent.sessionId !== sessionId) {
          throw new Error(`Parent turn ${rootParentId} not found in session ${sessionId}`);
        }
      }

      const baseTime = Date.now();
      const userCreatedAt = userInput.createdAt ?? baseTime;
      const modelCreatedAt = modelInput.createdAt ?? Math.max(baseTime, userCreatedAt);

      const userTurn = this.insertTurnRow({
        id: userInput.id ?? randomUUID(),
        sessionId,
        parentTurnId: rootParentId,
        role: 'user',
        parts: userInput.parts,
        backendKind: userInput.backendKind ?? null,
        modelUsed: userInput.modelUsed ?? null,
        usage: userInput.usage ?? null,
        createdAt: userCreatedAt,
      });

      const modelTurn = this.insertTurnRow({
        id: modelInput.id ?? randomUUID(),
        sessionId,
        parentTurnId: userTurn.id,
        role: 'model',
        parts: modelInput.parts,
        backendKind: modelInput.backendKind ?? null,
        modelUsed: modelInput.modelUsed ?? null,
        usage: modelInput.usage ?? null,
        createdAt: modelCreatedAt,
      });

      this.db
        .prepare('UPDATE sessions SET active_head_turn_id = ?, updated_at = ? WHERE id = ?')
        .run(modelTurn.id, modelTurn.createdAt, sessionId);

      return { userTurn, modelTurn };
    });
  }

  /**
   * Walks `parent_turn_id` pointers from `headTurnId` (defaulting to the session's
   * `activeHeadTurnId`) back to the root turn and returns turns in chronological order.
   */
  getBranchHistory(sessionId: string, headTurnId?: string | null): TurnRecord[] {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const startId = headTurnId === undefined ? session.activeHeadTurnId : headTurnId;
    if (!startId) {
      return [];
    }

    const selectStmt = this.db.prepare('SELECT * FROM turns WHERE id = ? AND session_id = ?');
    const chain: TurnRecord[] = [];
    const visited = new Set<string>();
    let currentId: string | null = startId;

    while (currentId !== null) {
      if (visited.has(currentId)) {
        throw new Error(`Cycle detected in turn tree at turn ${currentId}`);
      }
      visited.add(currentId);

      const row = selectStmt.get(currentId, sessionId) as RawTurnRow | undefined;
      if (!row) {
        throw new Error(`Turn ${currentId} not found in session ${sessionId}`);
      }

      const turn = this.mapTurnRow(row);
      chain.push(turn);
      currentId = turn.parentTurnId;
    }

    return chain.reverse();
  }

  /**
   * Creates a new independent session forked from `fromTurnId`, cloning the branch
   * history up to that turn with fresh turn IDs.
   */
  forkSession(sessionId: string, fromTurnId: string, newTitle?: string): SessionRecord {
    const sourceSession = this.getSession(sessionId);
    if (!sourceSession) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const branch = this.getBranchHistory(sessionId, fromTurnId);
    const now = Date.now();
    const forkedSessionId = randomUUID();
    const title =
      newTitle ??
      (sourceSession.title ? `${sourceSession.title} (fork)` : `Fork of ${sourceSession.id}`);

    return this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO sessions (
            id, title, default_model, system_instruction, generation_config_json,
            active_head_turn_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`
        )
        .run(
          forkedSessionId,
          title,
          sourceSession.defaultModel,
          sourceSession.systemInstruction,
          sourceSession.generationConfig ? JSON.stringify(sourceSession.generationConfig) : null,
          now,
          now
        );

      let prevClonedTurnId: string | null = null;
      for (const turn of branch) {
        const clonedId = randomUUID();
        this.insertTurnRow({
          id: clonedId,
          sessionId: forkedSessionId,
          parentTurnId: prevClonedTurnId,
          role: turn.role,
          parts: turn.parts,
          backendKind: turn.backendKind,
          modelUsed: turn.modelUsed,
          usage: turn.usage,
          createdAt: turn.createdAt,
        });
        prevClonedTurnId = clonedId;
      }

      if (prevClonedTurnId !== null) {
        this.db
          .prepare('UPDATE sessions SET active_head_turn_id = ? WHERE id = ?')
          .run(prevClonedTurnId, forkedSessionId);
      }

      return {
        id: forkedSessionId,
        title,
        defaultModel: sourceSession.defaultModel,
        systemInstruction: sourceSession.systemInstruction,
        generationConfig: sourceSession.generationConfig,
        activeHeadTurnId: prevClonedTurnId,
        createdAt: now,
        updatedAt: now,
      };
    });
  }

  /**
   * Imports a validated session and turn tree using freshly generated local IDs so
   * repeated imports never collide on primary keys.
   */
  importSessionGraph(
    sourceSession: SessionRecord,
    sourceTurns: TurnRecord[],
    titleOverride?: string
  ): { session: SessionRecord; importedTurnCount: number } {
    return this.runInTransaction(() => {
      const now = Date.now();
      const newSessionId = randomUUID();
      const idMap = new Map<string, string>();
      for (const turn of sourceTurns) {
        idMap.set(turn.id, randomUUID());
      }

      const orderedTurns = this.topologicalSortTurns(sourceTurns);
      const newHeadTurnId = sourceSession.activeHeadTurnId
        ? (idMap.get(sourceSession.activeHeadTurnId) ?? null)
        : null;
      const title = titleOverride !== undefined ? titleOverride : sourceSession.title;

      this.db
        .prepare(
          `INSERT INTO sessions (
            id, title, default_model, system_instruction, generation_config_json,
            active_head_turn_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`
        )
        .run(
          newSessionId,
          title,
          sourceSession.defaultModel,
          sourceSession.systemInstruction,
          sourceSession.generationConfig ? JSON.stringify(sourceSession.generationConfig) : null,
          sourceSession.createdAt,
          now
        );

      for (const turn of orderedTurns) {
        const mappedId = idMap.get(turn.id)!;
        const mappedParent = turn.parentTurnId ? (idMap.get(turn.parentTurnId) ?? null) : null;
        this.insertTurnRow({
          id: mappedId,
          sessionId: newSessionId,
          parentTurnId: mappedParent,
          role: turn.role,
          parts: turn.parts,
          backendKind: turn.backendKind,
          modelUsed: turn.modelUsed,
          usage: turn.usage,
          createdAt: turn.createdAt,
        });
      }

      if (newHeadTurnId) {
        this.db
          .prepare('UPDATE sessions SET active_head_turn_id = ? WHERE id = ?')
          .run(newHeadTurnId, newSessionId);
      }

      return {
        session: {
          id: newSessionId,
          title,
          defaultModel: sourceSession.defaultModel,
          systemInstruction: sourceSession.systemInstruction,
          generationConfig: sourceSession.generationConfig,
          activeHeadTurnId: newHeadTurnId,
          createdAt: sourceSession.createdAt,
          updatedAt: now,
        },
        importedTurnCount: orderedTurns.length,
      };
    });
  }

  toGenAIContents(turns: TurnRecord[]): Content[] {
    return turns.map((turn) => ({
      role: turn.role,
      parts: turn.parts as Part[],
    }));
  }

  close(): void {
    this.db.close();
  }

  private insertTurnRow(row: {
    id: string;
    sessionId: string;
    parentTurnId: string | null;
    role: TurnRole;
    parts: CanonicalPart[];
    backendKind: BackendKind | null;
    modelUsed: string | null;
    usage: CanonicalUsageMetadata | null;
    createdAt: number;
  }): TurnRecord {
    const validatedParts = row.parts.map((p) => PartSchema.parse(p));
    const validatedUsage = row.usage ? UsageMetadataSchema.parse(row.usage) : null;

    this.db
      .prepare(
        `INSERT INTO turns (
          id, session_id, parent_turn_id, role, parts_json,
          backend_kind, model_used, usage_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.sessionId,
        row.parentTurnId,
        row.role,
        JSON.stringify(validatedParts),
        row.backendKind,
        row.modelUsed,
        validatedUsage ? JSON.stringify(validatedUsage) : null,
        row.createdAt
      );

    return {
      id: row.id,
      sessionId: row.sessionId,
      parentTurnId: row.parentTurnId,
      role: row.role,
      parts: validatedParts,
      backendKind: row.backendKind,
      modelUsed: row.modelUsed,
      usage: validatedUsage,
      createdAt: row.createdAt,
    };
  }

  private mapSessionRow(row: RawSessionRow): SessionRecord {
    return {
      id: row.id,
      title: row.title,
      defaultModel: row.default_model,
      systemInstruction: row.system_instruction,
      generationConfig: row.generation_config_json
        ? GenerationConfigSchema.parse(JSON.parse(row.generation_config_json))
        : null,
      activeHeadTurnId: row.active_head_turn_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapTurnRow(row: RawTurnRow): TurnRecord {
    const rawParts = JSON.parse(row.parts_json) as unknown[];
    return {
      id: row.id,
      sessionId: row.session_id,
      parentTurnId: row.parent_turn_id,
      role: row.role as TurnRole,
      parts: rawParts.map((p) => PartSchema.parse(p)),
      backendKind: (row.backend_kind as BackendKind | null) ?? null,
      modelUsed: row.model_used,
      usage: row.usage_json ? UsageMetadataSchema.parse(JSON.parse(row.usage_json)) : null,
      createdAt: row.created_at,
    };
  }

  /**
   * Orders turns so every parent precedes its children (preserving FK insertion order).
   */
  private topologicalSortTurns(turns: TurnRecord[]): TurnRecord[] {
    const byId = new Map(turns.map((t) => [t.id, t]));
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const ordered: TurnRecord[] = [];

    const visit = (turn: TurnRecord) => {
      if (visited.has(turn.id)) return;
      if (visiting.has(turn.id)) {
        throw new Error(`Cycle detected in bundle turns at ${turn.id}`);
      }
      visiting.add(turn.id);
      if (turn.parentTurnId) {
        const parent = byId.get(turn.parentTurnId);
        if (parent) {
          visit(parent);
        }
      }
      visiting.delete(turn.id);
      visited.add(turn.id);
      ordered.push(turn);
    };

    const sortedInput = [...turns].sort((a, b) => a.createdAt - b.createdAt);
    for (const turn of sortedInput) {
      visit(turn);
    }
    return ordered;
  }
}
