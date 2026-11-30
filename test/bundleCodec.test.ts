import { describe, expect, it } from 'vitest';
import {
  assertNoSecrets,
  exportBundle,
  importBundle,
  scrubSecrets,
  serializeBundle,
} from '../src/store/bundleCodec.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

describe('bundleCodec', () => {
  it('round-trips a branched session across stores with fresh local IDs', () => {
    const sourceStore = new SqliteSessionStore(':memory:');
    const targetStore = new SqliteSessionStore(':memory:');

    try {
      const session = sourceStore.createSession({
        title: 'Proto Session',
        defaultModel: 'gemini-2.5-flash',
        systemInstruction: 'Respond in JSON.',
        generationConfig: { temperature: 0.1, maxOutputTokens: 512 },
      });

      const u1 = sourceStore.appendTurn({
        sessionId: session.id,
        role: 'user',
        parts: [{ text: 'Call lookup tool' }],
        backendKind: 'gemini-api',
        modelUsed: 'gemini-2.5-flash',
      });
      const m1 = sourceStore.appendTurn({
        sessionId: session.id,
        role: 'model',
        parts: [
          { thought: true, text: 'Need weather tool' },
          { functionCall: { name: 'getWeather', args: { city: 'Seattle' } } },
        ],
        backendKind: 'gemini-api',
        modelUsed: 'gemini-2.5-flash',
        usage: {
          promptTokenCount: 20,
          candidatesTokenCount: 15,
          thoughtsTokenCount: 6,
          totalTokenCount: 41,
        },
      });
      const u2 = sourceStore.appendTurn({
        sessionId: session.id,
        role: 'user',
        parts: [{ functionResponse: { name: 'getWeather', response: { tempF: 62 } } }],
        backendKind: 'vertexai',
        modelUsed: 'gemini-2.5-pro',
      });

      const bundle = exportBundle(sourceStore, session.id);
      const serialized = serializeBundle(bundle);

      const firstImport = importBundle(targetStore, serialized);
      const secondImport = importBundle(targetStore, serialized, { title: 'Imported Copy' });

      expect(firstImport.importedTurnCount).toBe(3);
      expect(firstImport.session.id).not.toBe(session.id);
      expect(secondImport.session.id).not.toBe(firstImport.session.id);
      expect(secondImport.session.title).toBe('Imported Copy');

      const importedHistory = targetStore.getBranchHistory(firstImport.session.id);
      expect(importedHistory).toHaveLength(3);
      expect(importedHistory.map((t) => t.id)).not.toContain(u1.id);
      expect(importedHistory.map((t) => t.id)).not.toContain(m1.id);
      expect(importedHistory.map((t) => t.id)).not.toContain(u2.id);
      expect(importedHistory[1]?.parts).toEqual(m1.parts);
      expect(importedHistory[1]?.usage).toEqual(m1.usage);
      expect(importedHistory[2]?.parts).toEqual(u2.parts);
    } finally {
      sourceStore.close();
      targetStore.close();
    }
  });

  it('scrubs any accidental credential/secret fields before writing .gsession.json', () => {
    const store = new SqliteSessionStore(':memory:');
    try {
      const session = store.createSession({
        title: 'Leaky Metadata Test',
        defaultModel: 'gemini-2.5-flash',
        generationConfig: {
          temperature: 0.4,
          // Deliberately inject fake credentials into passthrough metadata
          apiKey: 'FAKE-API-KEY-DO-NOT-EXPORT',
          httpOptions: {
            headers: {
              Authorization: 'Bearer FAKE-ACCESS-TOKEN',
              'x-goog-api-key': 'FAKE-HEADER-KEY',
              'x-custom-safe': 'ok',
            },
          },
        } as Record<string, unknown>,
      });

      store.appendTurn({
        sessionId: session.id,
        role: 'user',
        parts: [
          {
            text: 'hello',
            partMetadata: {
              refresh_token: 'FAKE-REFRESH-TOKEN',
              client_secret: 'FAKE-CLIENT-SECRET',
              private_key: 'FAKE-PRIVATE-KEY',
              safeTag: 'keep-me',
            },
          },
        ],
        usage: {
          promptTokenCount: 10,
          totalTokenCount: 10,
        },
      });

      const bundle = exportBundle(store, session.id);
      const json = serializeBundle(bundle);

      expect(json).not.toContain('FAKE-API-KEY-DO-NOT-EXPORT');
      expect(json).not.toContain('FAKE-ACCESS-TOKEN');
      expect(json).not.toContain('FAKE-HEADER-KEY');
      expect(json).not.toContain('FAKE-REFRESH-TOKEN');
      expect(json).not.toContain('FAKE-CLIENT-SECRET');
      expect(json).not.toContain('FAKE-PRIVATE-KEY');
      expect(json).toContain('keep-me');
      expect(json).toContain('promptTokenCount');

      expect(() => assertNoSecrets(JSON.parse(json))).not.toThrow();
      expect(() =>
        assertNoSecrets({ nested: { refresh_token: 'FAKE-REFRESH-TOKEN' } })
      ).toThrow(/Secret field detected/);

      const cleaned = scrubSecrets({
        api_key: 'FAKE',
        tokenCount: 42,
        nested: { clientSecret: 'FAKE', safe: true },
      });
      expect(cleaned).toEqual({ tokenCount: 42, nested: { safe: true } });
    } finally {
      store.close();
    }
  });
});
