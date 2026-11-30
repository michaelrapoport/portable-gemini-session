#!/usr/bin/env node
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { Command } from 'commander';
import { getDefaultDbPath, getDefaultProfilesPath } from './auth/paths.js';
import { loginWithOAuthPKCE } from './auth/oauthAdapter.js';
import { ProfileStore } from './auth/profileStore.js';
import { SessionRunner } from './engine/sessionRunner.js';
import { exportBundle, importBundle, serializeBundle } from './store/bundleCodec.js';
import { SqliteSessionStore } from './store/sqliteStore.js';
import { AuthProfile, AuthProfileSchema, CanonicalGenerationConfig } from './types.js';

function openStore(program: Command): SqliteSessionStore {
  const opts = program.opts<{ db?: string }>();
  return new SqliteSessionStore(opts.db ?? getDefaultDbPath());
}

function openProfiles(program: Command): ProfileStore {
  const opts = program.opts<{ profiles?: string }>();
  return new ProfileStore(opts.profiles ?? getDefaultProfilesPath());
}

function summarizeProfile(profile: AuthProfile): Record<string, unknown> {
  switch (profile.kind) {
    case 'gemini-api-key':
      return {
        kind: profile.kind,
        apiKeyEnv: profile.apiKeyEnv,
        ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
      };
    case 'adc-file':
      return {
        kind: profile.kind,
        credentialsFile: profile.credentialsFile,
        ...(profile.project ? { project: profile.project } : {}),
        ...(profile.location ? { location: profile.location } : {}),
        ...(profile.quotaProject ? { quotaProject: profile.quotaProject } : {}),
      };
    case 'oauth-user':
      return {
        kind: profile.kind,
        project: profile.project,
        location: profile.location,
        clientId: profile.clientId,
        ...(profile.clientSecretEnv ? { clientSecretEnv: profile.clientSecretEnv } : {}),
        tokenFile: profile.tokenFile,
        ...(profile.quotaProject ? { quotaProject: profile.quotaProject } : {}),
      };
    case 'broker':
      return {
        kind: profile.kind,
        baseUrl: profile.baseUrl,
        backendKind: profile.backendKind,
        ...(profile.project ? { project: profile.project } : {}),
        ...(profile.location ? { location: profile.location } : {}),
        ...(profile.authHeaderEnv ? { authHeaderEnv: profile.authHeaderEnv } : {}),
      };
  }
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name('pgs')
    .description('Portable Gemini Session CLI (auth-agnostic SQLite + .gsession.json engine)')
    .version('0.1.0')
    .option('--db <path>', 'Path to SQLite session database')
    .option('--profiles <path>', 'Path to auth profiles JSON file');

  // Auth commands
  const authCmd = program.command('auth').description('Manage auth profiles and OAuth logins');

  authCmd
    .command('add-profile <name>')
    .description('Add or update a named auth profile (stores references only, never raw secrets)')
    .requiredOption(
      '--kind <kind>',
      'Profile kind: gemini-api-key | adc-file | oauth-user | broker'
    )
    .option('--api-key-env <var>', 'Environment variable holding GEMINI_API_KEY')
    .option('--credentials-file <path>', 'Path to ADC authorized_user or service_account JSON')
    .option('--project <id>', 'Google Cloud project ID (Vertex AI)')
    .option('--location <region>', 'Google Cloud location (default: us-central1)')
    .option('--quota-project <id>', 'Quota/billing project header (x-goog-user-project)')
    .option('--client-id <id>', 'OAuth 2.0 client ID')
    .option('--client-secret-env <var>', 'Environment variable holding OAuth client secret')
    .option('--token-file <path>', 'Path to local OAuth token JSON file')
    .option('--base-url <url>', 'Custom base URL (used by broker or custom endpoint)')
    .option('--backend-kind <backend>', 'Broker target backend: vertexai | gemini-api')
    .option('--auth-header-env <var>', 'Environment variable holding broker Authorization header')
    .action((name: string, cmdOpts: Record<string, string | undefined>) => {
      const profileStore = openProfiles(program);
      const raw: Record<string, unknown> = { kind: cmdOpts.kind };

      if (cmdOpts.kind === 'gemini-api-key' || cmdOpts.kind === 'api-key') {
        if (cmdOpts.apiKeyEnv) raw.apiKeyEnv = cmdOpts.apiKeyEnv;
        if (cmdOpts.baseUrl) raw.baseUrl = cmdOpts.baseUrl;
      } else if (cmdOpts.kind === 'adc-file') {
        raw.credentialsFile = cmdOpts.credentialsFile;
        if (cmdOpts.project) raw.project = cmdOpts.project;
        if (cmdOpts.location) raw.location = cmdOpts.location;
        if (cmdOpts.quotaProject) raw.quotaProject = cmdOpts.quotaProject;
      } else if (cmdOpts.kind === 'oauth-user') {
        raw.project = cmdOpts.project;
        if (cmdOpts.location) raw.location = cmdOpts.location;
        raw.clientId = cmdOpts.clientId;
        if (cmdOpts.clientSecretEnv) raw.clientSecretEnv = cmdOpts.clientSecretEnv;
        raw.tokenFile = cmdOpts.tokenFile;
        if (cmdOpts.quotaProject) raw.quotaProject = cmdOpts.quotaProject;
      } else if (cmdOpts.kind === 'broker' || cmdOpts.kind === 'broker-proxy') {
        raw.baseUrl = cmdOpts.baseUrl;
        if (cmdOpts.backendKind) raw.backendKind = cmdOpts.backendKind;
        if (cmdOpts.project) raw.project = cmdOpts.project;
        if (cmdOpts.location) raw.location = cmdOpts.location;
        if (cmdOpts.authHeaderEnv) raw.authHeaderEnv = cmdOpts.authHeaderEnv;
      }

      const parsed = AuthProfileSchema.parse(raw);
      profileStore.setProfile(name, parsed);
      console.log(`Saved auth profile "${name}" (${parsed.kind}) to ${profileStore.getPath()}`);
    });

  authCmd
    .command('list')
    .description('List configured auth profiles')
    .action(() => {
      const profileStore = openProfiles(program);
      const entries = profileStore.listProfiles();
      if (entries.length === 0) {
        console.log('No auth profiles configured.');
        return;
      }
      for (const { name, profile } of entries) {
        console.log(`${name}: ${JSON.stringify(summarizeProfile(profile))}`);
      }
    });

  authCmd
    .command('remove <name>')
    .description('Remove a named auth profile')
    .action((name: string) => {
      const profileStore = openProfiles(program);
      const removed = profileStore.removeProfile(name);
      if (!removed) {
        console.error(`Auth profile "${name}" not found.`);
        process.exitCode = 1;
        return;
      }
      console.log(`Removed auth profile "${name}".`);
    });

  authCmd
    .command('login <profile>')
    .description('Run interactive PKCE OAuth login (127.0.0.1 loopback) for an oauth-user profile')
    .option('--port <number>', 'Optional fixed localhost loopback port')
    .action(async (profileName: string, cmdOpts: { port?: string }) => {
      const profileStore = openProfiles(program);
      const profile = profileStore.getProfile(profileName);
      if (profile.kind !== 'oauth-user') {
        throw new Error(
          `Profile "${profileName}" is of kind "${profile.kind}". Only "oauth-user" supports interactive login.`
        );
      }

      const result = await loginWithOAuthPKCE(profile, {
        port: cmdOpts.port ? Number.parseInt(cmdOpts.port, 10) : undefined,
        onAuthUrl: (url) => {
          console.log('Open this URL in your browser to authenticate:');
          console.log(url);
        },
      });

      console.log(`OAuth credentials saved to ${result.tokenFile} (refreshToken=${result.hasRefreshToken}).`);
    });

  // Session commands
  program
    .command('new')
    .description('Create a new persistent Gemini session')
    .option('--model <model>', 'Default Gemini model ID', 'gemini-2.5-flash')
    .option('--system <instruction>', 'System instruction')
    .option('--title <title>', 'Human-readable session title')
    .option('--temperature <n>', 'Sampling temperature')
    .option('--max-tokens <n>', 'Max output tokens')
    .action((cmdOpts: Record<string, string | undefined>) => {
      const store = openStore(program);
      try {
        const generationConfig: CanonicalGenerationConfig = {};
        if (cmdOpts.temperature !== undefined) {
          generationConfig.temperature = Number.parseFloat(cmdOpts.temperature);
        }
        if (cmdOpts.maxTokens !== undefined) {
          generationConfig.maxOutputTokens = Number.parseInt(cmdOpts.maxTokens, 10);
        }

        const session = store.createSession({
          defaultModel: cmdOpts.model ?? 'gemini-2.5-flash',
          systemInstruction: cmdOpts.system ?? null,
          title: cmdOpts.title ?? null,
          generationConfig:
            Object.keys(generationConfig).length > 0 ? generationConfig : null,
        });

        console.log(session.id);
      } finally {
        store.close();
      }
    });

  program
    .command('list')
    .description('List stored local sessions')
    .action(() => {
      const store = openStore(program);
      try {
        const sessions = store.listSessions();
        if (sessions.length === 0) {
          console.log('No sessions found.');
          return;
        }
        for (const s of sessions) {
          const updated = new Date(s.updatedAt).toISOString();
          console.log(
            `${s.id}\tmodel=${s.defaultModel}\ttitle=${JSON.stringify(s.title ?? '')}\thead=${s.activeHeadTurnId ?? 'none'}\tupdated=${updated}`
          );
        }
      } finally {
        store.close();
      }
    });

  program
    .command('history <sessionId>')
    .description('Display conversation branch history for a session')
    .option('--at-turn <turnId>', 'Inspect branch ending at a specific turn ID')
    .action((sessionId: string, cmdOpts: { atTurn?: string }) => {
      const store = openStore(program);
      try {
        const turns = store.getBranchHistory(sessionId, cmdOpts.atTurn);
        if (turns.length === 0) {
          console.log('No turns recorded.');
          return;
        }
        for (const turn of turns) {
          const text = turn.parts
            .map((p) => p.text ?? (p.fileData ? `[file:${p.fileData.fileUri}]` : '[part]'))
            .join('');
          console.log(`[${turn.id}] (${turn.role}${turn.backendKind ? ` @ ${turn.backendKind}` : ''}): ${text}`);
        }
      } finally {
        store.close();
      }
    });

  program
    .command('chat <sessionId>')
    .description('Send a message or start an interactive chat REPL on an existing session')
    .requiredOption('--profile <authProfile>', 'Auth profile name to use for this invocation')
    .option('--model <model>', 'Override session default model for this chat')
    .option('--prompt <text>', 'Single-shot prompt (skips interactive REPL)')
    .option('--no-stream', 'Use non-streaming generateContent instead of streaming')
    .action(
      async (
        sessionId: string,
        cmdOpts: { profile: string; model?: string; prompt?: string; stream: boolean }
      ) => {
        const store = openStore(program);
        const profileStore = openProfiles(program);
        const runner = new SessionRunner(store);

        try {
          if (cmdOpts.prompt !== undefined) {
            let printedAny = false;
            const result = await runner.sendMessage({
              sessionId,
              authProfile: cmdOpts.profile,
              profileStore,
              modelOverride: cmdOpts.model,
              prompt: cmdOpts.prompt,
              stream: cmdOpts.stream,
              onChunk: (chunk) => {
                if (chunk.text) {
                  process.stdout.write(chunk.text);
                  printedAny = true;
                }
              },
            });
            if (!printedAny && result.text) {
              process.stdout.write(result.text);
            }
            process.stdout.write('\n');
            return;
          }

          const rl = createInterface({
            input: process.stdin,
            output: process.stdout,
          });
          let activeProfile = cmdOpts.profile;
          let activeModel = cmdOpts.model;

          console.log(
            `Interactive session ${sessionId} (profile=${activeProfile}). Type /exit to quit, /history to inspect turns.`
          );

          try {
            while (true) {
              const line = await rl.question('you> ');
              const trimmed = line.trim();
              if (!trimmed) continue;
              if (trimmed === '/exit' || trimmed === '/quit') {
                break;
              }
              if (trimmed === '/history') {
                const turns = store.getBranchHistory(sessionId);
                for (const t of turns) {
                  const text = t.parts.map((p) => p.text ?? '[part]').join('');
                  console.log(`[${t.id}] ${t.role}: ${text}`);
                }
                continue;
              }
              if (trimmed.startsWith('/profile ')) {
                activeProfile = trimmed.slice('/profile '.length).trim();
                console.log(`Switched auth profile to "${activeProfile}".`);
                continue;
              }
              if (trimmed.startsWith('/model ')) {
                activeModel = trimmed.slice('/model '.length).trim();
                console.log(`Switched model override to "${activeModel}".`);
                continue;
              }

              process.stdout.write('gemini> ');
              let printedAny = false;
              const result = await runner.sendMessage({
                sessionId,
                authProfile: activeProfile,
                profileStore,
                modelOverride: activeModel,
                prompt: line,
                stream: cmdOpts.stream,
                onChunk: (chunk) => {
                  if (chunk.text) {
                    process.stdout.write(chunk.text);
                    printedAny = true;
                  }
                },
              });
              if (!printedAny && result.text) {
                process.stdout.write(result.text);
              }
              process.stdout.write('\n');
            }
          } finally {
            rl.close();
          }
        } finally {
          store.close();
        }
      }
    );

  program
    .command('fork <sessionId>')
    .description('Fork a session at a specific turn ID into a new independent session')
    .requiredOption('--at-turn <turnId>', 'Turn ID to branch from')
    .option('--title <title>', 'Title for the forked session')
    .action((sessionId: string, cmdOpts: { atTurn: string; title?: string }) => {
      const store = openStore(program);
      try {
        const forked = store.forkSession(sessionId, cmdOpts.atTurn, cmdOpts.title);
        console.log(forked.id);
      } finally {
        store.close();
      }
    });

  program
    .command('export <sessionId>')
    .description('Export a session to a secret-free .gsession.json bundle')
    .option('--out <file>', 'Destination file path (defaults to stdout)')
    .option('--at-turn <turnId>', 'Export only the branch ending at this turn ID')
    .action((sessionId: string, cmdOpts: { out?: string; atTurn?: string }) => {
      const store = openStore(program);
      try {
        const bundle = exportBundle(store, sessionId, { headTurnId: cmdOpts.atTurn });
        const json = serializeBundle(bundle);
        if (cmdOpts.out) {
          writeFileSync(cmdOpts.out, json, 'utf8');
          console.log(`Exported session ${sessionId} to ${cmdOpts.out}`);
        } else {
          process.stdout.write(json);
        }
      } finally {
        store.close();
      }
    });

  program
    .command('import <file>')
    .description('Import a .gsession.json bundle as a new local session')
    .option('--title <title>', 'Override title for the imported session')
    .action((file: string, cmdOpts: { title?: string }) => {
      const store = openStore(program);
      try {
        const raw = readFileSync(file, 'utf8');
        const result = importBundle(store, raw, { title: cmdOpts.title });
        console.log(result.session.id);
      } finally {
        store.close();
      }
    });

  return program;
}

function isExecutedAsEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isExecutedAsEntrypoint()) {
  const program = createProgram();
  program.parseAsync(process.argv).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    process.exit(1);
  });
}
