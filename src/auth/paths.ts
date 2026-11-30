import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function expandHome(inputPath: string): string {
  if (inputPath === '~') {
    return homedir();
  }
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return join(homedir(), inputPath.slice(2));
  }
  return resolve(inputPath);
}

export function getDefaultConfigDir(): string {
  return join(homedir(), '.config', 'pgs');
}

export function getDefaultDbPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PGS_DB_PATH && env.PGS_DB_PATH.trim().length > 0) {
    return expandHome(env.PGS_DB_PATH.trim());
  }
  return join(getDefaultConfigDir(), 'sessions.db');
}

export function getDefaultProfilesPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PGS_PROFILES_PATH && env.PGS_PROFILES_PATH.trim().length > 0) {
    return expandHome(env.PGS_PROFILES_PATH.trim());
  }
  return join(getDefaultConfigDir(), 'profiles.json');
}
