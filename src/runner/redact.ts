/**
 * Best-effort secret redaction applied before anything is persisted, exported or sent to an agent.
 * It cannot recognise every secret format; this limitation is documented in reports.
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED:private-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,255}\b/g, '[REDACTED:github-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,255}\b/g, '[REDACTED:github-token]'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g, '[REDACTED:api-key]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED:aws-key-id]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED:slack-token]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED:google-api-key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED:jwt]'],
  [/(\b(?:authorization|proxy-authorization)\s*[:=]\s*)(?:bearer|basic|token)?\s*[^\s'"]+/gi, '$1[REDACTED]'],
  [/(\b[A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_]*\s*[:=]\s*)(["']?)[^\s"',;]{4,}\2/gi, '$1$2[REDACTED]$2'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1[REDACTED]@'],
];

export interface RedactResult {
  text: string;
  redacted: boolean;
}

export function redact(text: string, extraSecrets: string[] = []): RedactResult {
  let out = text;
  for (const s of extraSecrets) {
    if (s.length >= 6) out = out.split(s).join('[REDACTED:env]');
  }
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return { text: out, redacted: out !== text };
}

/** Values of env vars whose *names* look secret; used to scrub child output. */
export function secretEnvValues(env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(env)) {
    if (v && /(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL)/i.test(k)) out.push(v);
  }
  return out;
}

/** Strip terminal control sequences so logs render safely as text. */
export function stripControl(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}
