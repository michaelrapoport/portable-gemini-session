import { GoogleGenAI, GoogleGenAIOptions } from '@google/genai';
import { AuthProfile, AuthProfileSchema, BackendKind } from '../types.js';
import { createAdcFileClientOptions } from './adcFileAdapter.js';
import { createApiKeyClientOptions } from './apiKeyAdapter.js';
import { createBrokerClientOptions } from './brokerAdapter.js';
import { createOAuthUserClientOptions } from './oauthAdapter.js';
import { ProfileStore } from './profileStore.js';

export interface GenAIClientLike {
  models: {
    generateContent: GoogleGenAI['models']['generateContent'];
    generateContentStream: GoogleGenAI['models']['generateContentStream'];
  };
}

export interface ResolvedAuthClient {
  client: GenAIClientLike;
  backendKind: BackendKind;
  options: GoogleGenAIOptions;
}

export type AuthClientFactory = (
  options: GoogleGenAIOptions,
  profile: AuthProfile,
  backendKind: BackendKind
) => GenAIClientLike;

export interface ResolveAuthClientParams {
  profile: AuthProfile | string;
  profileStore?: ProfileStore;
  env?: NodeJS.ProcessEnv;
  clientFactory?: AuthClientFactory;
}

const defaultClientFactory: AuthClientFactory = (options) => new GoogleGenAI(options);

export function buildClientOptionsForProfile(
  profileInput: AuthProfile,
  env: NodeJS.ProcessEnv = process.env
): { options: GoogleGenAIOptions; backendKind: BackendKind; normalizedProfile: AuthProfile } {
  const profile = AuthProfileSchema.parse(profileInput);

  switch (profile.kind) {
    case 'gemini-api-key': {
      const resolved = createApiKeyClientOptions(profile, env);
      return { ...resolved, normalizedProfile: profile };
    }
    case 'adc-file': {
      const resolved = createAdcFileClientOptions(profile);
      return { options: resolved.options, backendKind: resolved.backendKind, normalizedProfile: profile };
    }
    case 'oauth-user': {
      const resolved = createOAuthUserClientOptions(profile, env);
      return { ...resolved, normalizedProfile: profile };
    }
    case 'broker': {
      const resolved = createBrokerClientOptions(profile, env);
      return { ...resolved, normalizedProfile: profile };
    }
  }
}

export function resolveAuthClient(params: ResolveAuthClientParams): ResolvedAuthClient {
  const env = params.env ?? process.env;
  const rawProfile =
    typeof params.profile === 'string'
      ? (params.profileStore ?? new ProfileStore()).getProfile(params.profile)
      : params.profile;

  const { options, backendKind, normalizedProfile } = buildClientOptionsForProfile(rawProfile, env);
  const factory = params.clientFactory ?? defaultClientFactory;
  const client = factory(options, normalizedProfile, backendKind);

  return {
    client,
    backendKind,
    options,
  };
}
