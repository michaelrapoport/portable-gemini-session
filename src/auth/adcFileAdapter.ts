import { existsSync, readFileSync } from 'node:fs';
import type { GoogleGenAIOptions } from '@google/genai';
import { AdcFileProfile, BackendKind } from '../types.js';
import { expandHome } from './paths.js';

export const VERTEX_CLOUD_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

interface RawAdcJson {
  type?: string;
  project_id?: string;
  quota_project_id?: string;
  client_email?: string;
  client_id?: string;
}

const SUPPORTED_ADC_TYPES = new Set([
  'authorized_user',
  'service_account',
  'external_account',
  'external_account_authorized_user',
  'impersonated_service_account',
]);

export interface AdcClientResolution {
  options: GoogleGenAIOptions;
  backendKind: BackendKind;
  credentialType: string;
}

export function ensureVertexScopes(scopes?: string[]): string[] {
  const result = new Set(scopes ?? []);
  result.add(VERTEX_CLOUD_SCOPE);
  return Array.from(result);
}

export function createAdcFileClientOptions(profile: AdcFileProfile): AdcClientResolution {
  const resolvedPath = expandHome(profile.credentialsFile);
  if (!existsSync(resolvedPath)) {
    throw new Error(`ADC credentials file does not exist: ${resolvedPath}`);
  }

  let parsed: RawAdcJson;
  try {
    parsed = JSON.parse(readFileSync(resolvedPath, 'utf8')) as RawAdcJson;
  } catch (err) {
    throw new Error(
      `Failed to parse ADC credentials JSON at ${resolvedPath}: ${(err as Error).message}`
    );
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.type) {
    throw new Error(`Invalid ADC credentials file at ${resolvedPath}: missing "type" field.`);
  }

  if (!SUPPORTED_ADC_TYPES.has(parsed.type)) {
    throw new Error(
      `Unsupported ADC credential type "${parsed.type}" in ${resolvedPath}. Expected one of: ${Array.from(SUPPORTED_ADC_TYPES).join(', ')}.`
    );
  }

  const project = profile.project ?? parsed.project_id ?? parsed.quota_project_id;
  if (!project) {
    throw new Error(
      `Unable to determine GCP project for adc-file profile (set "project" on profile or "project_id" in ${resolvedPath}).`
    );
  }

  const location = profile.location ?? 'us-central1';
  const quotaProject =
    profile.quotaProject ?? (parsed.type === 'authorized_user' ? parsed.quota_project_id : undefined);
  const scopes = ensureVertexScopes(profile.scopes);

  const options: GoogleGenAIOptions = {
    vertexai: true,
    project,
    location,
    googleAuthOptions: {
      keyFilename: resolvedPath,
      projectId: project,
      scopes,
    },
    ...(profile.apiVersion ? { apiVersion: profile.apiVersion } : {}),
    ...(quotaProject
      ? { httpOptions: { headers: { 'x-goog-user-project': quotaProject } } }
      : {}),
  };

  return {
    options,
    backendKind: 'vertexai',
    credentialType: parsed.type,
  };
}
