import type {
  Content,
  GenerateContentConfig,
  GenerateContentResponse,
  Part,
} from '@google/genai';
import { ProfileStore } from '../auth/profileStore.js';
import { AuthClientFactory, resolveAuthClient } from '../auth/resolver.js';
import { SqliteSessionStore } from '../store/sqliteStore.js';
import {
  AuthProfile,
  BackendKind,
  CanonicalPart,
  CanonicalUsageMetadata,
  SessionRecord,
  TurnRecord,
} from '../types.js';
import { validateAttachmentsForBackend } from './attachmentGuard.js';

export interface HistoryWindowOptions {
  maxTurns?: number;
}

export interface StreamChunkEvent {
  text: string;
  parts: CanonicalPart[];
  raw: GenerateContentResponse;
}

export interface SendMessageOptions {
  sessionId: string;
  authProfile: AuthProfile | string;
  prompt: string | CanonicalPart[];
  modelOverride?: string;
  systemInstructionOverride?: string;
  generationConfigOverride?: Partial<GenerateContentConfig>;
  stream?: boolean;
  historyWindow?: HistoryWindowOptions;
  onChunk?: (event: StreamChunkEvent) => void;
  clientFactory?: AuthClientFactory;
  profileStore?: ProfileStore;
  env?: NodeJS.ProcessEnv;
}

export interface SendMessageResult {
  session: SessionRecord;
  userTurn: TurnRecord;
  modelTurn: TurnRecord;
  text: string;
  parts: CanonicalPart[];
  usage: CanonicalUsageMetadata | null;
  backendKind: BackendKind;
  modelUsed: string;
}

function isPlainCoalesceableTextPart(part: CanonicalPart): boolean {
  if (typeof part.text !== 'string') return false;
  for (const [key, value] of Object.entries(part)) {
    if (value === undefined) continue;
    if (key !== 'text' && key !== 'thought') {
      return false;
    }
  }
  return true;
}

function appendPartCoalesced(target: CanonicalPart[], incoming: CanonicalPart): void {
  const prev = target.at(-1);
  if (
    prev &&
    isPlainCoalesceableTextPart(prev) &&
    isPlainCoalesceableTextPart(incoming) &&
    Boolean(prev.thought) === Boolean(incoming.thought)
  ) {
    prev.text = `${prev.text ?? ''}${incoming.text ?? ''}`;
    return;
  }
  target.push({ ...incoming });
}

function extractChunkParts(chunk: GenerateContentResponse): CanonicalPart[] {
  const candidateParts = chunk.candidates?.[0]?.content?.parts;
  if (candidateParts && candidateParts.length > 0) {
    return candidateParts.map((part) => ({ ...(part as CanonicalPart) }));
  }
  if (typeof chunk.text === 'string' && chunk.text.length > 0) {
    return [{ text: chunk.text }];
  }
  return [];
}

function extractTextFromParts(parts: CanonicalPart[]): string {
  return parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text ?? '')
    .join('');
}

function normalizeUsage(
  usage?: GenerateContentResponse['usageMetadata']
): CanonicalUsageMetadata | null {
  if (!usage) return null;
  return { ...usage } as CanonicalUsageMetadata;
}

export class SessionRunner {
  constructor(private readonly store: SqliteSessionStore) {}

  async sendMessage(options: SendMessageOptions): Promise<SendMessageResult> {
    const session = this.store.getSession(options.sessionId);
    if (!session) {
      throw new Error(`Session not found: ${options.sessionId}`);
    }

    const fullHistory = this.store.getBranchHistory(session.id);
    const maxTurns = options.historyWindow?.maxTurns;
    const effectiveHistory =
      maxTurns !== undefined && maxTurns >= 0 && fullHistory.length > maxTurns
        ? fullHistory.slice(fullHistory.length - maxTurns)
        : fullHistory;

    const userParts: CanonicalPart[] =
      typeof options.prompt === 'string' ? [{ text: options.prompt }] : options.prompt;

    if (userParts.length === 0) {
      throw new Error('Cannot send an empty prompt (at least one Part is required).');
    }

    const { client, backendKind } = resolveAuthClient({
      profile: options.authProfile,
      profileStore: options.profileStore,
      env: options.env,
      clientFactory: options.clientFactory,
    });

    // Validate all attachment URIs before calling the remote backend.
    validateAttachmentsForBackend(
      [...effectiveHistory, { id: 'pending-user-turn', parts: userParts }],
      backendKind
    );

    const model = options.modelOverride ?? session.defaultModel;
    const contents: Content[] = [
      ...this.store.toGenAIContents(effectiveHistory),
      { role: 'user', parts: userParts as Part[] },
    ];

    const systemInstruction = options.systemInstructionOverride ?? session.systemInstruction;
    const config: GenerateContentConfig = {
      ...(session.generationConfig as GenerateContentConfig | null),
      ...options.generationConfigOverride,
      ...(systemInstruction ? { systemInstruction } : {}),
    };

    const useStream = options.stream !== false && typeof client.models.generateContentStream === 'function';
    const collectedParts: CanonicalPart[] = [];
    let latestUsage: CanonicalUsageMetadata | null = null;

    // Never hold a SQLite transaction open while awaiting network streaming.
    if (useStream) {
      const stream = await client.models.generateContentStream({
        model,
        contents,
        config: Object.keys(config).length > 0 ? config : undefined,
      });

      for await (const chunk of stream) {
        const chunkParts = extractChunkParts(chunk);
        for (const part of chunkParts) {
          appendPartCoalesced(collectedParts, part);
        }
        if (chunk.usageMetadata) {
          latestUsage = normalizeUsage(chunk.usageMetadata);
        }
        const chunkText = extractTextFromParts(chunkParts);
        if (options.onChunk && (chunkText.length > 0 || chunkParts.length > 0)) {
          options.onChunk({
            text: chunkText,
            parts: chunkParts,
            raw: chunk,
          });
        }
      }
    } else {
      const response = await client.models.generateContent({
        model,
        contents,
        config: Object.keys(config).length > 0 ? config : undefined,
      });
      const responseParts = extractChunkParts(response);
      for (const part of responseParts) {
        appendPartCoalesced(collectedParts, part);
      }
      latestUsage = normalizeUsage(response.usageMetadata);
      const responseText = extractTextFromParts(responseParts);
      if (options.onChunk && (responseText.length > 0 || responseParts.length > 0)) {
        options.onChunk({
          text: responseText,
          parts: responseParts,
          raw: response,
        });
      }
    }

    if (collectedParts.length === 0) {
      throw new Error('Model returned an empty response with no content parts.');
    }

    const { userTurn, modelTurn } = this.store.appendTurnPair(
      session.id,
      {
        parts: userParts,
        backendKind,
        modelUsed: model,
      },
      {
        parts: collectedParts,
        backendKind,
        modelUsed: model,
        usage: latestUsage,
      }
    );

    const updatedSession = this.store.getSession(session.id)!;

    return {
      session: updatedSession,
      userTurn,
      modelTurn,
      text: extractTextFromParts(collectedParts),
      parts: collectedParts,
      usage: latestUsage,
      backendKind,
      modelUsed: model,
    };
  }
}
