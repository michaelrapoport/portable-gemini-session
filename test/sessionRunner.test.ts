import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthClientFactory, GenAIClientLike } from '../src/auth/resolver.js';
import { IncompatibleAttachmentError } from '../src/engine/attachmentGuard.js';
import { SessionRunner } from '../src/engine/sessionRunner.js';
import { exportBundle, importBundle, serializeBundle } from '../src/store/bundleCodec.js';
import { SqliteSessionStore } from '../src/store/sqliteStore.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pgs-runner-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeMockChunk(
  parts: Array<Record<string, unknown>>,
  usageMetadata?: Record<string, number>
): GenerateContentResponse {
  return {
    candidates: [{ content: { role: 'model', parts } }],
    usageMetadata,
  } as unknown as GenerateContentResponse;
}

describe('SessionRunner & attachmentGuard', () => {
  it('streams turn 1 on gemini-api, exports/imports, and continues turn 2 on vertexai oauth-user', async () => {
    const dir = createTempDir();
    const tokenFile = join(dir, 'oauth-token.json');
    writeFileSync(
      tokenFile,
      JSON.stringify({
        type: 'authorized_user',
        client_id: 'fake-client-id',
        refresh_token: 'FAKE-REFRESH-TOKEN',
      })
    );

    const store1 = new SqliteSessionStore(':memory:');
    const store2 = new SqliteSessionStore(':memory:');

    const capturedCalls: Array<{
      backend: string;
      params: GenerateContentParameters;
    }> = [];

    const mockFactory: AuthClientFactory = (_opts, _profile, backendKind): GenAIClientLike => ({
      models: {
        generateContent: (async (params: GenerateContentParameters) => {
          capturedCalls.push({ backend: backendKind, params });
          return makeMockChunk([{ text: 'Non-stream reply' }], { totalTokenCount: 15 });
        }) as GenAIClientLike['models']['generateContent'],
        generateContentStream: (async (params: GenerateContentParameters) => {
          capturedCalls.push({ backend: backendKind, params });
          async function* streamChunks() {
            if (backendKind === 'gemini-api') {
              yield makeMockChunk([{ text: 'Hello ' }]);
              yield makeMockChunk([{ text: 'from Gemini API!' }], {
                promptTokenCount: 12,
                candidatesTokenCount: 5,
                totalTokenCount: 17,
              });
            } else {
              yield makeMockChunk([{ text: 'Continued ' }]);
              yield makeMockChunk([{ text: 'on Vertex AI.' }], {
                promptTokenCount: 30,
                candidatesTokenCount: 6,
                totalTokenCount: 36,
              });
            }
          }
          return streamChunks();
        }) as GenAIClientLike['models']['generateContentStream'],
      },
    });

    try {
      const session = store1.createSession({
        title: 'Cross-Backend Session',
        defaultModel: 'gemini-2.5-flash',
        systemInstruction: 'You are a helpful assistant.',
        generationConfig: { temperature: 0.3 },
      });

      const runner1 = new SessionRunner(store1);
      const chunks1: string[] = [];

      const turn1Result = await runner1.sendMessage({
        sessionId: session.id,
        authProfile: { kind: 'gemini-api-key', apiKeyEnv: 'TEST_KEY' },
        env: { TEST_KEY: 'FAKE-KEY-VALUE' },
        prompt: 'Start here',
        onChunk: (c) => chunks1.push(c.text),
        clientFactory: mockFactory,
      });

      expect(chunks1).toEqual(['Hello ', 'from Gemini API!']);
      expect(turn1Result.text).toBe('Hello from Gemini API!');
      expect(turn1Result.backendKind).toBe('gemini-api');
      expect(turn1Result.usage?.totalTokenCount).toBe(17);
      expect(turn1Result.modelTurn.parts).toEqual([{ text: 'Hello from Gemini API!' }]);

      // Export & import into a fresh store
      const bundleJson = serializeBundle(exportBundle(store1, session.id));
      expect(bundleJson).not.toContain('FAKE-KEY-VALUE');
      expect(bundleJson).not.toContain('FAKE-REFRESH-TOKEN');

      const imported = importBundle(store2, bundleJson);
      const runner2 = new SessionRunner(store2);

      const turn2Result = await runner2.sendMessage({
        sessionId: imported.session.id,
        authProfile: {
          kind: 'oauth-user',
          project: 'my-gcp-project',
          location: 'us-central1',
          clientId: 'fake-client-id',
          tokenFile,
        },
        modelOverride: 'gemini-2.5-pro',
        prompt: 'Continue on Vertex',
        clientFactory: mockFactory,
      });

      expect(turn2Result.text).toBe('Continued on Vertex AI.');
      expect(turn2Result.backendKind).toBe('vertexai');
      expect(turn2Result.modelUsed).toBe('gemini-2.5-pro');

      // Verify full history was replayed to Vertex AI
      expect(capturedCalls).toHaveLength(2);
      const vertexCall = capturedCalls[1]!;
      expect(vertexCall.backend).toBe('vertexai');
      expect(vertexCall.params.model).toBe('gemini-2.5-pro');
      expect(vertexCall.params.config?.systemInstruction).toBe('You are a helpful assistant.');
      expect(vertexCall.params.contents).toEqual([
        { role: 'user', parts: [{ text: 'Start here' }] },
        { role: 'model', parts: [{ text: 'Hello from Gemini API!' }] },
        { role: 'user', parts: [{ text: 'Continue on Vertex' }] },
      ]);

      expect(store2.getBranchHistory(imported.session.id)).toHaveLength(4);
    } finally {
      store1.close();
      store2.close();
    }
  });

  it('raises IncompatibleAttachmentError before making API calls on cross-endpoint file URIs', async () => {
    const store = new SqliteSessionStore(':memory:');
    let apiInvoked = false;

    const mockFactory: AuthClientFactory = () => ({
      models: {
        generateContent: (async () => {
          apiInvoked = true;
          return makeMockChunk([{ text: 'should not happen' }]);
        }) as GenAIClientLike['models']['generateContent'],
        generateContentStream: (async () => {
          apiInvoked = true;
          async function* empty() {}
          return empty();
        }) as GenAIClientLike['models']['generateContentStream'],
      },
    });

    try {
      const s1 = store.createSession({ defaultModel: 'gemini-2.5-flash' });
      store.appendTurn({
        sessionId: s1.id,
        role: 'user',
        parts: [
          { text: 'Analyze this file' },
          {
            fileData: {
              fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/abc123',
              mimeType: 'application/pdf',
            },
          },
        ],
        backendKind: 'gemini-api',
      });

      const runner = new SessionRunner(store);
      const dir = createTempDir();
      const saPath = join(dir, 'sa.json');
      writeFileSync(
        saPath,
        JSON.stringify({
          type: 'service_account',
          project_id: 'proj-1',
          client_email: 'sa@proj-1.iam.gserviceaccount.com',
          private_key: 'FAKE-PEM',
        })
      );

      await expect(
        runner.sendMessage({
          sessionId: s1.id,
          authProfile: { kind: 'adc-file', credentialsFile: saPath },
          prompt: 'Continue on Vertex',
          clientFactory: mockFactory,
        })
      ).rejects.toThrow(IncompatibleAttachmentError);
      expect(apiInvoked).toBe(false);

      // Opposite direction: gs:// URI sent to gemini-api
      const s2 = store.createSession({ defaultModel: 'gemini-2.5-flash' });
      await expect(
        runner.sendMessage({
          sessionId: s2.id,
          authProfile: { kind: 'gemini-api-key', apiKeyEnv: 'K' },
          env: { K: 'FAKE-KEY' },
          prompt: [
            { text: 'Inspect GCS object' },
            { fileData: { fileUri: 'gs://my-bucket/diagram.png', mimeType: 'image/png' } },
          ],
          clientFactory: mockFactory,
        })
      ).rejects.toThrow(IncompatibleAttachmentError);
      expect(apiInvoked).toBe(false);
    } finally {
      store.close();
    }
  });

  it('supports non-streaming mode and non-destructive historyWindow slicing', async () => {
    const store = new SqliteSessionStore(':memory:');
    const sentLengths: number[] = [];

    const mockFactory: AuthClientFactory = () => ({
      models: {
        generateContent: (async (params: GenerateContentParameters) => {
          sentLengths.push((params.contents as unknown[]).length);
          return makeMockChunk([{ text: 'Buffered answer' }], { totalTokenCount: 11 });
        }) as GenAIClientLike['models']['generateContent'],
        generateContentStream: (async () => {
          throw new Error('Stream should not be called when stream=false');
        }) as GenAIClientLike['models']['generateContentStream'],
      },
    });

    try {
      const session = store.createSession({ defaultModel: 'gemini-2.5-flash' });
      store.appendTurnPair(
        session.id,
        { parts: [{ text: 'U1' }] },
        { parts: [{ text: 'M1' }] }
      );
      store.appendTurnPair(
        session.id,
        { parts: [{ text: 'U2' }] },
        { parts: [{ text: 'M2' }] }
      );

      const runner = new SessionRunner(store);
      const res = await runner.sendMessage({
        sessionId: session.id,
        authProfile: { kind: 'gemini-api-key', apiKeyEnv: 'K' },
        env: { K: 'FAKE-KEY' },
        prompt: 'U3',
        stream: false,
        historyWindow: { maxTurns: 2 },
        clientFactory: mockFactory,
      });

      expect(res.text).toBe('Buffered answer');
      // 2 windowed history turns + 1 new user turn = 3
      expect(sentLengths).toEqual([3]);
      // Full SQLite history remains intact (4 prior + 2 new = 6)
      expect(store.getBranchHistory(session.id)).toHaveLength(6);
    } finally {
      store.close();
    }
  });
});
