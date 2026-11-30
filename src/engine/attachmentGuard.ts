import { BackendKind, CanonicalPart, TurnRecord } from '../types.js';

export interface AttachmentViolation {
  turnId: string;
  partIndex: number;
  fileUri: string;
  sourceBackend: BackendKind;
  targetBackend: BackendKind;
  reason: string;
  remediation: string;
}

export class IncompatibleAttachmentError extends Error {
  readonly targetBackend: BackendKind;
  readonly violations: AttachmentViolation[];

  constructor(targetBackend: BackendKind, violations: AttachmentViolation[]) {
    const summary = violations
      .map(
        (v) =>
          `turn=${v.turnId} part=${v.partIndex} uri="${v.fileUri}" (${v.reason}; ${v.remediation})`
      )
      .join('; ');

    super(
      `Incompatible file attachment(s) for target backend "${targetBackend}": ${summary}`
    );
    this.name = 'IncompatibleAttachmentError';
    this.targetBackend = targetBackend;
    this.violations = violations;
  }
}

export function detectUriBackend(fileUri: string): BackendKind | 'unknown' {
  const trimmed = fileUri.trim();
  if (trimmed.startsWith('gs://')) {
    return 'vertexai';
  }
  if (
    /^https?:\/\/generativelanguage\.googleapis\.com\//i.test(trimmed) ||
    /^files\/[a-z0-9._-]+$/i.test(trimmed)
  ) {
    return 'gemini-api';
  }
  return 'unknown';
}

export function validatePartsForBackend(
  turnId: string,
  parts: CanonicalPart[],
  targetBackend: BackendKind
): AttachmentViolation[] {
  const violations: AttachmentViolation[] = [];

  parts.forEach((part, partIndex) => {
    const fileUri = part.fileData?.fileUri;
    if (!fileUri) {
      return;
    }

    const sourceBackend = detectUriBackend(fileUri);
    if (sourceBackend === 'unknown' || sourceBackend === targetBackend) {
      return;
    }

    if (targetBackend === 'vertexai' && sourceBackend === 'gemini-api') {
      violations.push({
        turnId,
        partIndex,
        fileUri,
        sourceBackend,
        targetBackend,
        reason: 'Gemini Developer API file URIs cannot be read by Vertex AI',
        remediation: 're-upload to gs:// Cloud Storage or replace small files with inlineData',
      });
    } else if (targetBackend === 'gemini-api' && sourceBackend === 'vertexai') {
      violations.push({
        turnId,
        partIndex,
        fileUri,
        sourceBackend,
        targetBackend,
        reason: 'Vertex AI gs:// Cloud Storage URIs cannot be read by Gemini Developer API',
        remediation:
          're-upload via Gemini Files API (ai.files.upload) or replace small files with inlineData',
      });
    }
  });

  return violations;
}

export function validateAttachmentsForBackend(
  turns: Array<Pick<TurnRecord, 'id' | 'parts'>>,
  targetBackend: BackendKind
): void {
  const allViolations: AttachmentViolation[] = [];
  for (const turn of turns) {
    allViolations.push(...validatePartsForBackend(turn.id, turn.parts, targetBackend));
  }

  if (allViolations.length > 0) {
    throw new IncompatibleAttachmentError(targetBackend, allViolations);
  }
}
