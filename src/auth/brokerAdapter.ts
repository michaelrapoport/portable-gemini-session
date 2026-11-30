import type { GoogleGenAIOptions } from '@google/genai';
import { PassThroughClient } from 'google-auth-library';
import { BackendKind, BrokerProfile } from '../types.js';

export function createBrokerClientOptions(
  profile: BrokerProfile,
  env: NodeJS.ProcessEnv = process.env
): { options: GoogleGenAIOptions; backendKind: BackendKind } {
  const headers: Record<string, string> = { ...(profile.headers ?? {}) };

  if (profile.authHeaderEnv) {
    const authValue = env[profile.authHeaderEnv]?.trim();
    if (!authValue) {
      throw new Error(
        `Missing broker auth header: environment variable "${profile.authHeaderEnv}" is not set or empty.`
      );
    }
    headers.Authorization = authValue;
  }

  const backendKind: BackendKind = profile.backendKind ?? 'vertexai';
  const httpOptions = {
    baseUrl: profile.baseUrl,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };

  if (backendKind === 'gemini-api') {
    return {
      backendKind,
      options: {
        vertexai: false,
        apiKey: 'broker-managed',
        httpOptions,
        ...(profile.apiVersion ? { apiVersion: profile.apiVersion } : {}),
      },
    };
  }

  // PassThroughClient prevents @google/genai's NodeAuth from looking for ambient ADC/gcloud
  // credentials when a local credential broker owns request authentication.
  const passThrough = new PassThroughClient();

  return {
    backendKind: 'vertexai',
    options: {
      vertexai: true,
      project: profile.project ?? 'broker-managed',
      location: profile.location ?? 'us-central1',
      googleAuthOptions: {
        authClient: passThrough,
      },
      httpOptions,
      ...(profile.apiVersion ? { apiVersion: profile.apiVersion } : {}),
    },
  };
}
