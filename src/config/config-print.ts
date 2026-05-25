/**
 * Masks secret values in the effective config so a printed snapshot is safe
 * to paste into a bug report. Conservatively matches any key containing the
 * common secret substrings; missed keys land in plaintext, which is the
 * lesser evil compared to false-positive masking that hides real config bugs.
 */
const SECRET_KEY_PATTERNS = [/KEY/i, /SECRET/i, /TOKEN/i, /PASSWORD/i, /PRIVATE/i, /CREDENTIAL/i];

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_PATTERNS.some((re) => re.test(key));
}

export function maskValue(value: unknown): string {
  if (value === undefined || value === null) return '<unset>';
  const s = String(value);
  if (s.length === 0) return '<empty>';
  if (s.length <= 4) return `<masked, ${s.length} chars>`;
  return `<masked, ${s.length} chars, starts "${s.slice(0, 2)}…">`;
}

export interface ConfigPrintRow {
  key: string;
  value: string;
  masked: boolean;
}

export function buildConfigPrintRows(env: Record<string, unknown>): ConfigPrintRow[] {
  const rows: ConfigPrintRow[] = [];
  for (const key of Object.keys(env).sort()) {
    const raw = env[key];
    const masked = isSecretKey(key);
    rows.push({
      key,
      value: masked ? maskValue(raw) : raw === undefined || raw === null ? '<unset>' : String(raw),
      masked,
    });
  }
  return rows;
}

export function formatConfigPrint(rows: ConfigPrintRow[]): string {
  const keyWidth = Math.max(...rows.map((r) => r.key.length), 12);
  const lines = rows.map((r) => `${r.key.padEnd(keyWidth)}  ${r.value}`);
  return lines.join('\n');
}
