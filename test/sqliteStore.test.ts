import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pgs-sqlite-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('SqliteSessionStore', () => {
  it('initializes file-backed DB in WAL mode and enforces foreign keys', () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'sessions.db');
    const store = new SqliteSessionStore(dbPath);

    try {
      expect(store.getJournalMode().toLowerCase()).toBe('wal');

      expect(() =>
        store.appendTurn({
          sessionId: 'non-existent-session',
          role: 'user',
          parts: [{ text: 'hello' }],
        })
      ).toThrow(/Session not found/);
    } finally {
      store.close();
    }
  });

  it('creates sessions, appends turns, and walks branch history chronologically', () => {
    const store = new SqliteSessionStore(':memory:');
    try {
      const session = store.createSession({
        title: 'Design Session',
        defaultModel: 'gemini-2.5-flash',
        systemInstruction: 'Be concise.',
        generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
      });

      const t1 = store.appendTurn({
        sessionId: session.id,
        role: 'user',
        parts: [{ text: 'First question' }],
        backendKind: 'gemini-api',
        modelUsed: 'gemini-2.5-flash',
      });

      const t2 = store.appendTurn({
        sessionId: session.id,
        role: 'model',
        parts: [{ text: 'First answer' }],
        backendKind: 'gemini-api',
        modelUsed: 'gemini-2.5-flash',
        usage: { promptTokenCount: 10, candidatesTokenCount: 12, totalTokenCount: 22 },
      });

      const t3 = store.appendTurn({
        sessionId: session.id,
        role: 'user',
        parts: [{ text: 'Follow-up' }],
        backendKind: 'vertexai',
        modelUsed: 'gemini-2.5-pro',
      });

      const history = store.getBranchHistory(session.id);
      expect(history.map((t) => t.id)).toEqual([t1.id, t2.id, t3.id]);
      expect(history.map((t) => t.parentTurnId)).toEqual([null, t1.id, t2.id]);
      expect(store.getSession(session.id)?.activeHeadTurnId).toBe(t3.id);

      const contents = store.toGenAIContents(history);
      expect(contents).toEqual([
        { role: 'user', parts: [{ text: 'First question' }] },
        { role: 'model', parts: [{ text: 'First answer' }] },
        { role: 'user', parts: [{ text: 'Follow-up' }] },
      ]);
    } finally {
      store.close();
    }
  });

  it('supports mid-conversation branching and independent forked sessions', () => {
    const store = new SqliteSessionStore(':memory:');
    try {
      const session = store.createSession({
        title: 'Root Session',
        defaultModel: 'gemini-2.5-flash',
        systemInstruction: 'System prompt A',
      });

      const u1 = store.appendTurn({
        sessionId: session.id,
        role: 'user',
        parts: [{ text: 'Step 1' }],
      });
      const m1 = store.appendTurn({
        sessionId: session.id,
        role: 'model',
        parts: [{ text: 'Reply 1' }],
      });
      const u2 = store.appendTurn({
        sessionId: session.id,
        role: 'user',
        parts: [{ text: 'Step 2 main' }],
      });
      const m2 = store.appendTurn({
        sessionId: session.id,
        role: 'model',
        parts: [{ text: 'Reply 2 main' }],
      });

      // In-session branch from m1
      const altU2 = store.appendTurn({
        sessionId: session.id,
        parentTurnId: m1.id,
        role: 'user',
        parts: [{ text: 'Step 2 alt' }],
        updateHead: false,
      });

      expect(store.getBranchHistory(session.id).map((t) => t.id)).toEqual([
        u1.id,
        m1.id,
        u2.id,
        m2.id,
      ]);
      expect(store.getBranchHistory(session.id, altU2.id).map((t) => t.id)).toEqual([
        u1.id,
        m1.id,
        altU2.id,
      ]);

      // Fork into a separate independent session at m1
      const forked = store.forkSession(session.id, m1.id, 'Forked Branch');
      expect(forked.id).not.toBe(session.id);
      expect(forked.title).toBe('Forked Branch');
      expect(forked.systemInstruction).toBe('System prompt A');

      const forkedHistory = store.getBranchHistory(forked.id);
      expect(forkedHistory).toHaveLength(2);
      expect(forkedHistory.map((t) => t.parts[0]?.text)).toEqual(['Step 1', 'Reply 1']);
      expect(forkedHistory.map((t) => t.id)).not.toContain(u1.id);
      expect(forkedHistory.map((t) => t.id)).not.toContain(m1.id);

      // Appending to forked session does not affect source session
      const forkedTurn = store.appendTurn({
        sessionId: forked.id,
        role: 'user',
        parts: [{ text: 'Divergent prompt' }],
      });
      expect(store.getBranchHistory(forked.id)).toHaveLength(3);
      expect(store.getSession(forked.id)?.activeHeadTurnId).toBe(forkedTurn.id);
      expect(store.getBranchHistory(session.id)).toHaveLength(4);
      expect(store.getSession(session.id)?.activeHeadTurnId).toBe(m2.id);
    } finally {
      store.close();
    }
  });

  it('persists turn pairs atomically and supports session listing/updating/deleting', () => {
    const store = new SqliteSessionStore(':memory:');
    try {
      const s1 = store.createSession({ title: 'S1', defaultModel: 'gemini-2.5-flash' });
      const s2 = store.createSession({ title: 'S2', defaultModel: 'gemini-2.5-pro' });

      const { userTurn, modelTurn } = store.appendTurnPair(
        s1.id,
        { parts: [{ text: 'Ping' }], backendKind: 'gemini-api', modelUsed: 'gemini-2.5-flash' },
        {
          parts: [{ text: 'Pong' }],
          backendKind: 'gemini-api',
          modelUsed: 'gemini-2.5-flash',
          usage: { promptTokenCount: 5, candidatesTokenCount: 4, totalTokenCount: 9 },
        }
      );

      expect(modelTurn.parentTurnId).toBe(userTurn.id);
      expect(store.getSession(s1.id)?.activeHeadTurnId).toBe(modelTurn.id);

      const updated = store.updateSession(s1.id, { title: 'S1 Updated' });
      expect(updated.title).toBe('S1 Updated');

      const listed = store.listSessions();
      expect(listed.map((s) => s.id)).toContain(s1.id);
      expect(listed.map((s) => s.id)).toContain(s2.id);

      expect(store.deleteSession(s1.id)).toBe(true);
      expect(store.getSession(s1.id)).toBeNull();
      expect(store.getTurn(userTurn.id)).toBeNull();
    } finally {
      store.close();
    }
  });
});
