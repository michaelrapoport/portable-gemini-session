import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../src/cli.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pgs-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('pgs CLI', () => {
  it('supports auth profiles, new, fork, export, import, and list commands', async () => {
    const dir = createTempDir();
    const dbPath = join(dir, 'pgs.db');
    const profilesPath = join(dir, 'profiles.json');
    const bundlePath = join(dir, 'session.gsession.json');

    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });

    await createProgram().parseAsync([
      'node',
      'pgs',
      '--db',
      dbPath,
      '--profiles',
      profilesPath,
      'auth',
      'add-profile',
      'personal',
      '--kind',
      'gemini-api-key',
      '--api-key-env',
      'GEMINI_API_KEY',
    ]);

    await createProgram().parseAsync([
      'node',
      'pgs',
      '--db',
      dbPath,
      '--profiles',
      profilesPath,
      'auth',
      'list',
    ]);
    expect(logs.some((line) => line.includes('personal') && line.includes('gemini-api-key'))).toBe(
      true
    );

    logs.length = 0;
    await createProgram().parseAsync([
      'node',
      'pgs',
      '--db',
      dbPath,
      '--profiles',
      profilesPath,
      'new',
      '--model',
      'gemini-2.5-flash',
      '--title',
      'CLI Session',
      '--system',
      'Keep answers short.',
    ]);

    const sessionId = logs[0]!.trim();
    expect(sessionId).toBeTruthy();

    // Seed a turn directly so we can test fork + export + import
    const store = new SqliteSessionStore(dbPath);
    const turn = store.appendTurn({
      sessionId,
      role: 'user',
      parts: [{ text: 'Seeded prompt' }],
    });
    store.close();

    logs.length = 0;
    await createProgram().parseAsync([
      'node',
      'pgs',
      '--db',
      dbPath,
      '--profiles',
      profilesPath,
      'fork',
      sessionId,
      '--at-turn',
      turn.id,
      '--title',
      'CLI Fork',
    ]);
    const forkedId = logs[0]!.trim();
    expect(forkedId).not.toBe(sessionId);

    await createProgram().parseAsync([
      'node',
      'pgs',
      '--db',
      dbPath,
      '--profiles',
      profilesPath,
      'export',
      forkedId,
      '--out',
      bundlePath,
    ]);
    const exportedRaw = readFileSync(bundlePath, 'utf8');
    expect(exportedRaw).toContain('CLI Fork');
    expect(exportedRaw).toContain('Seeded prompt');

    logs.length = 0;
    await createProgram().parseAsync([
      'node',
      'pgs',
      '--db',
      dbPath,
      '--profiles',
      profilesPath,
      'import',
      bundlePath,
    ]);
    const importedId = logs[0]!.trim();
    expect(importedId).not.toBe(forkedId);

    logs.length = 0;
    await createProgram().parseAsync([
      'node',
      'pgs',
      '--db',
      dbPath,
      '--profiles',
      profilesPath,
      'list',
    ]);
    expect(logs.some((line) => line.includes(sessionId))).toBe(true);
    expect(logs.some((line) => line.includes(forkedId))).toBe(true);
    expect(logs.some((line) => line.includes(importedId))).toBe(true);
  });
});
