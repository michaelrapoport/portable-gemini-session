import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { AuthProfile, AuthProfileSchema, ProfilesConfig, ProfilesConfigSchema } from '../types.js';
import { expandHome, getDefaultProfilesPath } from './paths.js';

const FORBIDDEN_PROFILE_KEYS = new Set([
  'apiKey',
  'api_key',
  'clientSecret',
  'client_secret',
  'refreshToken',
  'refresh_token',
  'accessToken',
  'access_token',
  'privateKey',
  'private_key',
]);

function assertNoInlineSecretsInProfile(profile: unknown): void {
  if (!profile || typeof profile !== 'object') return;
  for (const key of Object.keys(profile as Record<string, unknown>)) {
    if (FORBIDDEN_PROFILE_KEYS.has(key)) {
      throw new Error(
        `Refusing to store secret field "${key}" in auth profile; reference an env var or token file instead.`
      );
    }
  }
}

export class ProfileStore {
  private readonly filePath: string;

  constructor(filePath: string = getDefaultProfilesPath()) {
    this.filePath = expandHome(filePath);
  }

  getPath(): string {
    return this.filePath;
  }

  load(): ProfilesConfig {
    if (!existsSync(this.filePath)) {
      return { profiles: {} };
    }
    const raw = readFileSync(this.filePath, 'utf8');
    if (raw.trim().length === 0) {
      return { profiles: {} };
    }
    return ProfilesConfigSchema.parse(JSON.parse(raw));
  }

  save(config: ProfilesConfig): void {
    const validated = ProfilesConfigSchema.parse(config);
    for (const profile of Object.values(validated.profiles)) {
      assertNoInlineSecretsInProfile(profile);
    }
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.filePath, `${JSON.stringify(validated, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      // chmod may be a no-op on some Windows filesystems
    }
  }

  getProfile(name: string): AuthProfile {
    const config = this.load();
    const profile = config.profiles[name];
    if (!profile) {
      throw new Error(
        `Auth profile "${name}" not found in ${this.filePath}. Run "pgs auth add-profile ${name} ..." first.`
      );
    }
    return profile;
  }

  setProfile(name: string, profileInput: unknown): AuthProfile {
    assertNoInlineSecretsInProfile(profileInput);
    const profile = AuthProfileSchema.parse(profileInput);
    const config = this.load();
    config.profiles[name] = profile;
    this.save(config);
    return profile;
  }

  removeProfile(name: string): boolean {
    const config = this.load();
    if (!(name in config.profiles)) {
      return false;
    }
    delete config.profiles[name];
    this.save(config);
    return true;
  }

  listProfiles(): Array<{ name: string; profile: AuthProfile }> {
    const config = this.load();
    return Object.entries(config.profiles)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, profile]) => ({ name, profile }));
  }
}
