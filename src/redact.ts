// Credential patterns are cut out of any text the index stores: message text,
// replies, question prompts and error details. A message can quote a token or
// a key by accident; the full message stays in BB, and the index keeps only a
// redacted copy.

const REDACTED = "[redacted]";

const PATTERNS: readonly RegExp[] = [
  // PEM private keys, whole block.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // Provider and service tokens with a known prefix.
  /\b(?:sk|rk|pk)-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bAIza[A-Za-z0-9_-]{35}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\b(?:sbp|sbs)_[A-Za-z0-9]{20,}/g,
  // JSON web tokens.
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // Credentials inside a URL: scheme://user:password@host.
  /(?<=[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/gi,
];

/** `Bearer <token>` and `password=...`, `api_key: ...` and the like keep their label. */
const LABELLED = /\b(bearer\s+|(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|auth)\s*[:=]\s*["']?)([^\s"',;]{8,})/gi;

export function redact(text: string): string {
  let out = text;
  for (const pattern of PATTERNS) out = out.replace(pattern, REDACTED);
  return out.replace(LABELLED, (_match, label: string) => `${label}${REDACTED}`);
}
