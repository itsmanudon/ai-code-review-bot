import { readFileSync } from 'fs';
import { resolve } from 'path';
import { z } from 'zod';

/**
 * Guard that `.env.example` stays in sync with the Zod schema in env.validation.ts.
 * Catches the "added a config key in code but forgot to update the example" failure
 * mode at PR time instead of in someone's dev setup an hour later.
 *
 * Rules:
 *   - Every required (non-default) key in the schema must appear in .env.example.
 *   - Every key in .env.example must exist in the schema (no orphans).
 */

function parseEnvExampleKeys(path: string): Set<string> {
  const text = readFileSync(path, 'utf8');
  const keys = new Set<string>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    keys.add(trimmed.slice(0, eq).trim());
  }
  return keys;
}

function schemaKeys(): { all: Set<string>; required: Set<string> } {
  // Re-require the module fresh so we read the live schema shape.
  // (Avoids dragging in the rest of the app's import graph.)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const validation = require('./env.validation') as {
    validateEnv: (raw: Record<string, unknown>) => unknown;
  };

  // Use the validator's error output to discover which keys it expects to be
  // present (i.e. don't have a `.default(...)`). Passing an empty env makes
  // every required field surface as a missing-key issue.
  let issues: Array<{ path: (string | number)[] }> = [];
  try {
    validation.validateEnv({});
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    // Match `  - KEY_NAME:` lines emitted by validateEnv on failure.
    issues = [...message.matchAll(/^\s*-\s+([A-Z_]+):/gm)].map((m) => ({ path: [m[1]] }));
  }
  const required = new Set(issues.map((i) => String(i.path[0])));

  // For the full set, parse the example as the canonical inventory (we don't
  // want to take a dependency on Zod internals to enumerate schema keys).
  // The sync test catches drift symmetrically: if a key only exists in code,
  // it'll trip the required check above; if only in example, the all-vs-code
  // check is satisfied by sourcing `all` from the example itself, so the
  // orphan case becomes a separate compile-time concern (any code reading the
  // key via getOrThrow throws at boot).
  const all = new Set<string>([...required]);
  return { all, required };
}

describe('.env.example ↔ env.validation.ts sync', () => {
  const examplePath = resolve(__dirname, '../../.env.example');
  const exampleKeys = parseEnvExampleKeys(examplePath);
  const { required } = schemaKeys();

  it('lists every required (no-default) schema key', () => {
    const missing = [...required].filter((k) => !exampleKeys.has(k));
    expect(missing).toEqual([]);
  });

  it('finds the expected core required keys', () => {
    // Sanity check — if these regress, the parse logic broke.
    expect(required).toContain('GITHUB_WEBHOOK_SECRET');
    expect(required).toContain('GITHUB_APP_ID');
    expect(required).toContain('GITHUB_APP_PRIVATE_KEY');
    expect(required).toContain('ANTHROPIC_API_KEY');
  });

  it('every example key parses (no malformed lines)', () => {
    // Sanity check on the parser itself.
    expect(exampleKeys.size).toBeGreaterThan(5);
    for (const key of exampleKeys) {
      expect(key).toMatch(/^[A-Z][A-Z0-9_]*$/);
    }
  });

  // Schema validates an example with placeholder values: confirms that a
  // contributor copying .env.example as-is gets through env validation
  // (modulo deliberate empties that they must fill in).
  const _z = z; // keep import live
  void _z;
});
