import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OAuth2Client, PassThroughClient, UserRefreshClient } from 'google-auth-library';
import { afterEach, describe, expect, it } from 'vitest';
import { loginWithOAuthPKCE } from '../src/auth/oauthAdapter.js';
import { ProfileStore } from '../src/auth/profileStore.js';
import { buildClientOptionsForProfile, resolveAuthClient } from '../src/auth/resolver.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pgs-auth-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('authResolver & adapters', () => {
  it('resolves gemini-api-key (and api-key alias) using env var without storing secret', () => {
    const fakeEnv = { MY_TEST_GEMINI_KEY: 'FAKE-GEMINI-API-KEY-123' };

    const resolved = resolveAuthClient({
      profile: {
        kind: 'api-key',
        apiKeyEnv: 'MY_TEST_GEMINI_KEY',
      } as unknown as Parameters<typeof resolveAuthClient>[0]['profile'],
      env: fakeEnv,
    });

    expect(resolved.backendKind).toBe('gemini-api');
    expect(resolved.options.vertexai).toBe(false);
    expect(resolved.options.apiKey).toBe('FAKE-GEMINI-API-KEY-123');
    expect(resolved.client.models).toBeDefined();

    expect(() =>
      buildClientOptionsForProfile(
        { kind: 'gemini-api-key', apiKeyEnv: 'MISSING_ENV_VAR' },
        {}
      )
    ).toThrow(/MISSING_ENV_VAR/);
  });

  it('resolves adc-file for both authorized_user and service_account JSON files', () => {
    const dir = createTempDir();

    const authUserPath = join(dir, 'adc-user.json');
    writeFileSync(
      authUserPath,
      JSON.stringify({
        type: 'authorized_user',
        client_id: 'fake-client-id.apps.googleusercontent.com',
        client_secret: 'FAKE-CLIENT-SECRET',
        refresh_token: 'FAKE-REFRESH-TOKEN',
        quota_project_id: 'quota-proj-123',
      })
    );

    const resolvedUser = resolveAuthClient({
      profile: {
        kind: 'adc-file',
        credentialsFile: authUserPath,
        project: 'vertex-proj-1',
        location: 'us-east4',
      },
    });

    expect(resolvedUser.backendKind).toBe('vertexai');
    expect(resolvedUser.options.vertexai).toBe(true);
    expect(resolvedUser.options.project).toBe('vertex-proj-1');
    expect(resolvedUser.options.location).toBe('us-east4');
    expect(resolvedUser.options.googleAuthOptions?.keyFilename).toBe(authUserPath);
    expect(resolvedUser.options.httpOptions?.headers?.['x-goog-user-project']).toBe(
      'quota-proj-123'
    );

    const saPath = join(dir, 'sa.json');
    writeFileSync(
      saPath,
      JSON.stringify({
        type: 'service_account',
        project_id: 'sa-proj-999',
        client_email: 'runner@sa-proj-999.iam.gserviceaccount.com',
        private_key: 'FAKE-PEM-KEY',
      })
    );

    const resolvedSa = resolveAuthClient({
      profile: {
        kind: 'adc-file',
        credentialsFile: saPath,
      },
    });

    expect(resolvedSa.backendKind).toBe('vertexai');
    expect(resolvedSa.options.project).toBe('sa-proj-999');
    expect(resolvedSa.options.location).toBe('us-central1');
    expect(resolvedSa.options.googleAuthOptions?.keyFilename).toBe(saPath);
  });

  it('resolves oauth-user using tokenFile and UserRefreshClient', () => {
    const dir = createTempDir();
    const tokenFile = join(dir, 'oauth-token.json');
    writeFileSync(
      tokenFile,
      JSON.stringify({
        type: 'authorized_user',
        client_id: 'fake-oauth-client.apps.googleusercontent.com',
        refresh_token: 'FAKE-OAUTH-REFRESH-TOKEN',
        access_token: 'FAKE-OAUTH-ACCESS-TOKEN',
        expiry_date: Date.now() + 3600_000,
      })
    );

    const resolved = resolveAuthClient({
      profile: {
        kind: 'oauth-user',
        project: 'oauth-vertex-proj',
        location: 'europe-west4',
        clientId: 'fake-oauth-client.apps.googleusercontent.com',
        clientSecretEnv: 'TEST_OAUTH_SECRET',
        tokenFile,
        quotaProject: 'billing-proj-7',
      },
      env: { TEST_OAUTH_SECRET: 'FAKE-OAUTH-CLIENT-SECRET' },
    });

    expect(resolved.backendKind).toBe('vertexai');
    expect(resolved.options.vertexai).toBe(true);
    expect(resolved.options.project).toBe('oauth-vertex-proj');
    expect(resolved.options.location).toBe('europe-west4');
    expect(resolved.options.googleAuthOptions?.authClient).toBeInstanceOf(UserRefreshClient);
    expect(resolved.options.httpOptions?.headers?.['x-goog-user-project']).toBe('billing-proj-7');
  });

  it('resolves broker profiles for both vertexai and gemini-api modes', () => {
    const vertexBroker = resolveAuthClient({
      profile: {
        kind: 'broker',
        baseUrl: 'http://127.0.0.1:8787',
        backendKind: 'vertexai',
        project: 'broker-proj',
        location: 'us-central1',
        authHeaderEnv: 'BROKER_AUTH_HEADER',
      },
      env: { BROKER_AUTH_HEADER: 'Bearer FAKE-BROKER-TOKEN' },
    });

    expect(vertexBroker.backendKind).toBe('vertexai');
    expect(vertexBroker.options.httpOptions?.baseUrl).toBe('http://127.0.0.1:8787');
    expect(vertexBroker.options.httpOptions?.headers?.Authorization).toBe(
      'Bearer FAKE-BROKER-TOKEN'
    );
    expect(vertexBroker.options.googleAuthOptions?.authClient).toBeInstanceOf(PassThroughClient);

    const apiBroker = resolveAuthClient({
      profile: {
        kind: 'broker-proxy',
        baseUrl: 'http://127.0.0.1:8788',
        backendKind: 'gemini-api',
      } as unknown as Parameters<typeof resolveAuthClient>[0]['profile'],
    });

    expect(apiBroker.backendKind).toBe('gemini-api');
    expect(apiBroker.options.vertexai).toBe(false);
    expect(apiBroker.options.httpOptions?.baseUrl).toBe('http://127.0.0.1:8788');
  });

  it('refuses to persist raw secrets inside ProfileStore', () => {
    const dir = createTempDir();
    const store = new ProfileStore(join(dir, 'profiles.json'));

    expect(() =>
      store.setProfile('bad', {
        kind: 'gemini-api-key',
        apiKey: 'FAKE-INLINE-SECRET',
      })
    ).toThrow(/Refusing to store secret field/);

    store.setProfile('good', {
      kind: 'gemini-api-key',
      apiKeyEnv: 'GEMINI_API_KEY',
    });

    expect(store.getProfile('good')).toEqual({
      kind: 'gemini-api-key',
      apiKeyEnv: 'GEMINI_API_KEY',
    });
  });

  it('completes OAuth PKCE loopback flow bound to 127.0.0.1 and persists tokenFile', async () => {
    const dir = createTempDir();
    const tokenFile = join(dir, 'tokens', 'user.json');
    let capturedAuthUrl = '';

    const result = await loginWithOAuthPKCE(
      {
        kind: 'oauth-user',
        project: 'pkce-proj',
        location: 'us-central1',
        clientId: 'fake-pkce-client',
        clientSecretEnv: 'FAKE_PKCE_SECRET_ENV',
        tokenFile,
      },
      {
        env: { FAKE_PKCE_SECRET_ENV: 'FAKE-PKCE-SECRET' },
        timeoutMs: 5000,
        oauthClientFactory: ({ clientId, clientSecret, redirectUri }) => {
          const client = new OAuth2Client({ clientId, clientSecret, redirectUri });
          client.getToken = (async () => ({
            tokens: {
              refresh_token: 'FAKE-REFRESH-FROM-PKCE',
              access_token: 'FAKE-ACCESS-FROM-PKCE',
              expiry_date: Date.now() + 3600_000,
              token_type: 'Bearer',
            },
            res: null,
          })) as unknown as OAuth2Client['getToken'];
          return client;
        },
        openBrowser: async (authUrl) => {
          capturedAuthUrl = authUrl;
          const parsed = new URL(authUrl);
          const redirectUri = parsed.searchParams.get('redirect_uri')!;
          const state = parsed.searchParams.get('state')!;
          expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
          expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
          expect(parsed.searchParams.get('code_challenge')).toBeTruthy();

          const cbUrl = `${redirectUri}?code=FAKE_AUTH_CODE&state=${encodeURIComponent(state)}`;
          const res = await fetch(cbUrl);
          expect(res.status).toBe(200);
        },
      }
    );

    expect(capturedAuthUrl).toContain('accounts.google.com');
    expect(result.hasRefreshToken).toBe(true);
    expect(result.tokenFile).toBe(tokenFile);

    const stored = JSON.parse(readFileSync(tokenFile, 'utf8')) as {
      refresh_token: string;
      client_id: string;
    };
    expect(stored.refresh_token).toBe('FAKE-REFRESH-FROM-PKCE');
    expect(stored.client_id).toBe('fake-pkce-client');
  });
});
