#!/usr/bin/env node
import { validateEnv } from '../src/config/env.validation';
import { buildConfigPrintRows, formatConfigPrint } from '../src/config/config-print';

// Run the same validation the app does at boot, so this script also catches
// missing/malformed config. Secrets are masked before printing — safe to
// paste into a bug report.
try {
  const validated = validateEnv(process.env);
  const rows = buildConfigPrintRows(validated as unknown as Record<string, unknown>);
  process.stdout.write(formatConfigPrint(rows) + '\n');
} catch (err) {
  process.stderr.write(`Configuration is invalid:\n${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
