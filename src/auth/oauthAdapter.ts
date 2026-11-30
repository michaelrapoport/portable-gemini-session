import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import type { GoogleGenAIOptions } from '@google/genai';
import { CodeChallengeMethod, Credentials, OAuth2Client, UserRefreshClient } from 'google-auth-library';
import { BackendKind, OAuthUserProfile } from '../types.js';
import { ensureVertexScopes } from './adcFileAdapter.js';
import { expandHome } from './paths.js';

export interface OAuthTokenStoreRecord {
  type: 'authorized_user';
  client_id: string;
  refresh_token?: string | null;
  access_token?: string | null;
  expiry_date?: number | null;
  token_type?: string | null;
  scope?: string;
  updated_at: string;
}

export interface OAuthLoginOptions {
  port?: number;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  onAuthUrl?: (url: string) => void;
  openBrowser?: (url: string) => Promise<void> | void;
  /** Optional dependency injection for unit tests */
  oauthClientFactory?: (params: {
    clientId: string;
    clientSecret?: string;
    redirectUri: string;
  }) => OAuth2Client;
}

export interface OAuthLoginResult {
  tokenFile: string;
  scopes: string[];
  hasRefreshToken: boolean;
}

function readClientSecret(profile: OAuthUserProfile, env: NodeJS.ProcessEnv): string | undefined {
  if (!profile.clientSecretEnv) {
    return undefined;
  }
  const secret = env[profile.clientSecretEnv]?.trim();
  if (!secret) {
    throw new Error(
      `Missing OAuth client secret: environment variable "${profile.clientSecretEnv}" is not set or empty.`
    );
  }
  return secret;
}

export function loadOAuthTokenFile(tokenFilePath: string): Credentials {
  const resolved = expandHome(tokenFilePath);
  if (!existsSync(resolved)) {
    throw new Error(
      `OAuth token file not found at ${resolved}. Run "pgs auth login <profile>" first.`
    );
  }

  let parsed: OAuthTokenStoreRecord;
  try {
    parsed = JSON.parse(readFileSync(resolved, 'utf8')) as OAuthTokenStoreRecord;
  } catch (err) {
    throw new Error(`Failed to parse OAuth token file at ${resolved}: ${(err as Error).message}`);
  }

  if (!parsed || typeof parsed !== 'object' || (!parsed.refresh_token && !parsed.access_token)) {
    throw new Error(
      `Invalid OAuth token file at ${resolved}: missing "refresh_token" or "access_token".`
    );
  }

  return {
    refresh_token: parsed.refresh_token ?? undefined,
    access_token: parsed.access_token ?? undefined,
    expiry_date: parsed.expiry_date ?? undefined,
    token_type: parsed.token_type ?? undefined,
    scope: parsed.scope,
  };
}

export function saveOAuthTokenFile(
  tokenFilePath: string,
  clientId: string,
  credentials: Credentials
): string {
  const resolved = expandHome(tokenFilePath);
  mkdirSync(dirname(resolved), { recursive: true, mode: 0o700 });

  const payload: OAuthTokenStoreRecord = {
    type: 'authorized_user',
    client_id: clientId,
    refresh_token: credentials.refresh_token ?? null,
    access_token: credentials.access_token ?? null,
    expiry_date: credentials.expiry_date ?? null,
    token_type: credentials.token_type ?? null,
    scope: credentials.scope,
    updated_at: new Date().toISOString(),
  };

  writeFileSync(resolved, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  try {
    chmodSync(resolved, 0o600);
  } catch {
    // chmod may be a no-op on some Windows filesystems
  }

  return resolved;
}

export function createOAuthClientFromTokenFile(
  profile: OAuthUserProfile,
  env: NodeJS.ProcessEnv = process.env
): UserRefreshClient {
  const credentials = loadOAuthTokenFile(profile.tokenFile);
  const clientSecret = readClientSecret(profile, env);

  const client = new UserRefreshClient({
    clientId: profile.clientId,
    clientSecret,
    refreshToken: credentials.refresh_token ?? undefined,
    quotaProjectId: profile.quotaProject,
  });
  client.setCredentials(credentials);
  return client;
}

export function createOAuthUserClientOptions(
  profile: OAuthUserProfile,
  env: NodeJS.ProcessEnv = process.env
): { options: GoogleGenAIOptions; backendKind: BackendKind } {
  const authClient = createOAuthClientFromTokenFile(profile, env);
  const scopes = ensureVertexScopes(profile.scopes);

  const options: GoogleGenAIOptions = {
    vertexai: true,
    project: profile.project,
    location: profile.location,
    googleAuthOptions: {
      authClient,
      projectId: profile.project,
      scopes,
    },
    ...(profile.apiVersion ? { apiVersion: profile.apiVersion } : {}),
    ...(profile.quotaProject
      ? { httpOptions: { headers: { 'x-goog-user-project': profile.quotaProject } } }
      : {}),
  };

  return {
    options,
    backendKind: 'vertexai',
  };
}

/**
 * Runs an interactive OAuth 2.0 Authorization Code + PKCE (S256) login flow
 * using an ephemeral HTTP callback server strictly bound to 127.0.0.1.
 */
export async function loginWithOAuthPKCE(
  profile: OAuthUserProfile,
  loginOptions: OAuthLoginOptions = {}
): Promise<OAuthLoginResult> {
  const env = loginOptions.env ?? process.env;
  const clientSecret = readClientSecret(profile, env);
  const scopes = ensureVertexScopes(profile.scopes);
  const state = randomBytes(24).toString('hex');
  const timeoutMs = loginOptions.timeoutMs ?? 180_000;

  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== '/oauth2callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const returnedState = reqUrl.searchParams.get('state');
      if (returnedState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('State mismatch; aborting OAuth flow.');
        rejectCode(new Error('OAuth callback state mismatch'));
        return;
      }

      const oauthError = reqUrl.searchParams.get('error');
      if (oauthError) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Authorization failed: ${oauthError}`);
        rejectCode(new Error(`OAuth authorization denied: ${oauthError}`));
        return;
      }

      const code = reqUrl.searchParams.get('code');
      if (!code) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Missing authorization code.');
        rejectCode(new Error('OAuth callback did not include an authorization code'));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html><body><h2>Authentication complete</h2><p>You may close this window and return to pgs.</p></body></html>'
      );
      resolveCode(code);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal error handling OAuth callback');
      rejectCode(err as Error);
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(loginOptions.port ?? 0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const timer = setTimeout(() => {
    rejectCode(new Error(`OAuth login timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to obtain loopback port for OAuth callback server');
    }

    const redirectUri = `http://127.0.0.1:${address.port}/oauth2callback`;
    const oauth2Client = loginOptions.oauthClientFactory
      ? loginOptions.oauthClientFactory({
          clientId: profile.clientId,
          clientSecret,
          redirectUri,
        })
      : new OAuth2Client({
          clientId: profile.clientId,
          clientSecret,
          redirectUri,
        });

    const { codeVerifier, codeChallenge } = await oauth2Client.generateCodeVerifierAsync();
    const authUrl = oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: scopes,
      state,
      redirect_uri: redirectUri,
      code_challenge_method: CodeChallengeMethod.S256,
      code_challenge: codeChallenge,
    });

    loginOptions.onAuthUrl?.(authUrl);
    if (loginOptions.openBrowser) {
      await loginOptions.openBrowser(authUrl);
    }

    const code = await codePromise;
    const tokenResponse = await oauth2Client.getToken({
      code,
      codeVerifier,
      redirect_uri: redirectUri,
    });

    const savedPath = saveOAuthTokenFile(profile.tokenFile, profile.clientId, tokenResponse.tokens);
    return {
      tokenFile: savedPath,
      scopes,
      hasRefreshToken: Boolean(tokenResponse.tokens.refresh_token),
    };
  } finally {
    clearTimeout(timer);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
