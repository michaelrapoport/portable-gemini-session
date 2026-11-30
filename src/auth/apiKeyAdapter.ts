import type { GoogleGenAIOptions } from '@google/genai';
import { BackendKind, GeminiApiKeyProfile } from '../types.js';

export interface ResolvedClientOptions {
  options: GoogleGenAIOptions;
  backendKind: BackendKind;
}

export function createApiKeyClientOptions(
  profile: GeminiApiKeyProfile,
  env: NodeJS.ProcessEnv = process.env
): ResolvedClientOptions {
  const envVarName = profile.apiKeyEnv || 'GEMINI_API_KEY';
  const apiKey = env[envVarName]?.trim();

  if (!apiKey) {
    throw new Error(
      `Missing Gemini API key: environment variable "${envVarName}" is not set or empty.`
    );
  }

  const options: GoogleGenAIOptions = {
    vertexai: false,
    apiKey,
    ...(profile.apiVersion ? { apiVersion: profile.apiVersion } : {}),
    ...(profile.baseUrl ? { httpOptions: { baseUrl: profile.baseUrl } } : {}),
  };

  return {
    options,
    backendKind: 'gemini-api',
  };
}
