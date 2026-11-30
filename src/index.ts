export * from './types.js';
export {
  SqliteSessionStore,
  type AppendTurnInput,
  type CreateSessionInput,
  type TurnPairItemInput,
  type UpdateSessionPatch,
} from './store/sqliteStore.js';
export {
  assertNoSecrets,
  exportBundle,
  importBundle,
  isSensitiveKey,
  scrubSecrets,
  serializeBundle,
  type ExportBundleOptions,
  type ImportBundleOptions,
} from './store/bundleCodec.js';
export {
  expandHome,
  getDefaultConfigDir,
  getDefaultDbPath,
  getDefaultProfilesPath,
} from './auth/paths.js';
export { ProfileStore } from './auth/profileStore.js';
export { createApiKeyClientOptions } from './auth/apiKeyAdapter.js';
export {
  createAdcFileClientOptions,
  ensureVertexScopes,
  VERTEX_CLOUD_SCOPE,
} from './auth/adcFileAdapter.js';
export {
  createOAuthClientFromTokenFile,
  createOAuthUserClientOptions,
  loadOAuthTokenFile,
  loginWithOAuthPKCE,
  saveOAuthTokenFile,
  type OAuthLoginOptions,
  type OAuthLoginResult,
  type OAuthTokenStoreRecord,
} from './auth/oauthAdapter.js';
export { createBrokerClientOptions } from './auth/brokerAdapter.js';
export {
  buildClientOptionsForProfile,
  resolveAuthClient,
  type AuthClientFactory,
  type GenAIClientLike,
  type ResolveAuthClientParams,
  type ResolvedAuthClient,
} from './auth/resolver.js';
export {
  detectUriBackend,
  IncompatibleAttachmentError,
  validateAttachmentsForBackend,
  validatePartsForBackend,
  type AttachmentViolation,
} from './engine/attachmentGuard.js';
export {
  SessionRunner,
  type HistoryWindowOptions,
  type SendMessageOptions,
  type SendMessageResult,
  type StreamChunkEvent,
} from './engine/sessionRunner.js';
export { createProgram } from './cli.js';
