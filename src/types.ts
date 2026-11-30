import { z } from 'zod';

export const BackendKindSchema = z.enum(['vertexai', 'gemini-api']);
export type BackendKind = z.infer<typeof BackendKindSchema>;

export const TurnRoleSchema = z.enum(['user', 'model']);
export type TurnRole = z.infer<typeof TurnRoleSchema>;

/**
 * Canonical @google/genai Part representation stored in SQLite and .gsession.json bundles.
 * Uses passthrough so newer SDK Part fields survive round-tripping without loss.
 */
export const PartSchema = z
  .object({
    text: z.string().optional(),
    thought: z.boolean().optional(),
    thoughtSignature: z.string().optional(),
    inlineData: z
      .object({
        mimeType: z.string().optional(),
        data: z.string().optional(),
        displayName: z.string().optional(),
      })
      .passthrough()
      .optional(),
    fileData: z
      .object({
        fileUri: z.string().optional(),
        mimeType: z.string().optional(),
        displayName: z.string().optional(),
      })
      .passthrough()
      .optional(),
    functionCall: z
      .object({
        id: z.string().optional(),
        name: z.string().optional(),
        args: z.record(z.unknown()).optional(),
      })
      .passthrough()
      .optional(),
    functionResponse: z
      .object({
        id: z.string().optional(),
        name: z.string().optional(),
        response: z.record(z.unknown()).optional(),
      })
      .passthrough()
      .optional(),
    executableCode: z
      .object({
        language: z.string().optional(),
        code: z.string().optional(),
      })
      .passthrough()
      .optional(),
    codeExecutionResult: z
      .object({
        outcome: z.string().optional(),
        output: z.string().optional(),
      })
      .passthrough()
      .optional(),
    partMetadata: z.record(z.unknown()).optional(),
  })
  .passthrough();

export type CanonicalPart = z.infer<typeof PartSchema>;

export const GenerationConfigSchema = z
  .object({
    temperature: z.number().optional(),
    topP: z.number().optional(),
    topK: z.number().optional(),
    candidateCount: z.number().int().positive().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
    stopSequences: z.array(z.string()).optional(),
    presencePenalty: z.number().optional(),
    frequencyPenalty: z.number().optional(),
    seed: z.number().int().optional(),
    responseMimeType: z.string().optional(),
    responseSchema: z.unknown().optional(),
    responseJsonSchema: z.unknown().optional(),
    thinkingConfig: z.record(z.unknown()).optional(),
    tools: z.array(z.unknown()).optional(),
    toolConfig: z.record(z.unknown()).optional(),
  })
  .passthrough();

export type CanonicalGenerationConfig = z.infer<typeof GenerationConfigSchema>;

export const UsageMetadataSchema = z
  .object({
    promptTokenCount: z.number().int().nonnegative().optional(),
    candidatesTokenCount: z.number().int().nonnegative().optional(),
    totalTokenCount: z.number().int().nonnegative().optional(),
    thoughtsTokenCount: z.number().int().nonnegative().optional(),
    cachedContentTokenCount: z.number().int().nonnegative().optional(),
    toolUsePromptTokenCount: z.number().int().nonnegative().optional(),
  })
  .passthrough();

export type CanonicalUsageMetadata = z.infer<typeof UsageMetadataSchema>;

export const SessionRecordSchema = z.object({
  id: z.string().min(1),
  title: z.string().nullable(),
  defaultModel: z.string().min(1),
  systemInstruction: z.string().nullable(),
  generationConfig: GenerationConfigSchema.nullable(),
  activeHeadTurnId: z.string().nullable(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type SessionRecord = z.infer<typeof SessionRecordSchema>;

export const TurnRecordSchema = z.object({
  id: z.string().min(1),
  sessionId: z.string().min(1),
  parentTurnId: z.string().nullable(),
  role: TurnRoleSchema,
  parts: z.array(PartSchema),
  backendKind: BackendKindSchema.nullable(),
  modelUsed: z.string().nullable(),
  usage: UsageMetadataSchema.nullable(),
  createdAt: z.number().int().nonnegative(),
});

export type TurnRecord = z.infer<typeof TurnRecordSchema>;

export const GeminiApiKeyProfileSchema = z.object({
  kind: z.literal('gemini-api-key'),
  apiKeyEnv: z.string().min(1).default('GEMINI_API_KEY'),
  apiVersion: z.string().min(1).optional(),
  baseUrl: z.string().url().optional(),
});

export type GeminiApiKeyProfile = z.infer<typeof GeminiApiKeyProfileSchema>;

export const AdcFileProfileSchema = z.object({
  kind: z.literal('adc-file'),
  credentialsFile: z.string().min(1),
  project: z.string().min(1).optional(),
  location: z.string().min(1).optional(),
  quotaProject: z.string().min(1).optional(),
  apiVersion: z.string().min(1).optional(),
  scopes: z.array(z.string().min(1)).optional(),
});

export type AdcFileProfile = z.infer<typeof AdcFileProfileSchema>;

export const OAuthUserProfileSchema = z.object({
  kind: z.literal('oauth-user'),
  project: z.string().min(1),
  location: z.string().min(1).default('us-central1'),
  clientId: z.string().min(1),
  clientSecretEnv: z.string().min(1).optional(),
  tokenFile: z.string().min(1),
  quotaProject: z.string().min(1).optional(),
  scopes: z.array(z.string().min(1)).optional(),
  apiVersion: z.string().min(1).optional(),
});

export type OAuthUserProfile = z.infer<typeof OAuthUserProfileSchema>;

export const BrokerProfileSchema = z.object({
  kind: z.literal('broker'),
  baseUrl: z.string().url(),
  backendKind: BackendKindSchema.default('vertexai'),
  project: z.string().min(1).optional(),
  location: z.string().min(1).optional(),
  authHeaderEnv: z.string().min(1).optional(),
  headers: z.record(z.string()).optional(),
  apiVersion: z.string().min(1).optional(),
});

export type BrokerProfile = z.infer<typeof BrokerProfileSchema>;

const RawAuthProfileUnion = z.discriminatedUnion('kind', [
  GeminiApiKeyProfileSchema,
  AdcFileProfileSchema,
  OAuthUserProfileSchema,
  BrokerProfileSchema,
]);

/**
 * Accepts canonical profile kinds (`gemini-api-key`, `adc-file`, `oauth-user`, `broker`)
 * and normalizes convenient aliases (`api-key` -> `gemini-api-key`, `broker-proxy` -> `broker`).
 */
export const AuthProfileSchema = z.preprocess((raw) => {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    if (record.kind === 'api-key') {
      return { ...record, kind: 'gemini-api-key' };
    }
    if (record.kind === 'broker-proxy') {
      return { ...record, kind: 'broker' };
    }
  }
  return raw;
}, RawAuthProfileUnion);

export type AuthProfile = z.infer<typeof RawAuthProfileUnion>;

export const ProfilesConfigSchema = z.object({
  profiles: z.record(z.string().min(1), AuthProfileSchema),
});

export type ProfilesConfig = z.infer<typeof ProfilesConfigSchema>;

export const PortableSessionBundleSchema = z.object({
  schemaVersion: z.literal(1),
  exportedAt: z.string().min(1),
  session: SessionRecordSchema,
  turns: z.array(TurnRecordSchema),
});

export type PortableSessionBundle = z.infer<typeof PortableSessionBundleSchema>;
