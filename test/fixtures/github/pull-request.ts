/**
 * Sanitized GitHub fixtures, shaped to match the fields the bot actually reads
 * from the REST API (not full payloads). Installation ids and tokens are
 * synthetic — nothing here came from a real install.
 */

export const INSTALLATION_ID = 4242;
export const OWNER = 'acme';
export const REPO = 'widgets';
export const PR_NUMBER = 7;
export const HEAD_SHA = 'a'.repeat(40);
export const BASE_SHA = 'b'.repeat(40);

/** Diff hunk covers new-file lines 1..5, so a finding on line 3 lands inline. */
const CALCULATOR_PATCH = [
  '@@ -1,2 +1,5 @@',
  ' export function add(a: number, b: number) {',
  '-  return a + b',
  '+  return a + b;',
  '+}',
  '+export function div(a: number, b: number) {',
  '+  return a / b;',
  '+}',
].join('\n');

/** Response shape for `octokit.pulls.get`. */
export function prGetData() {
  return {
    number: PR_NUMBER,
    title: 'Add division helper',
    body: 'Adds a `div` helper to the calculator.',
    draft: false,
    changed_files: 1,
    user: { login: 'octocat' },
    base: { sha: BASE_SHA, ref: 'main' },
    head: { sha: HEAD_SHA, ref: 'feat/div' },
  };
}

/** Response shape for `octokit.pulls.listFiles` (one page). */
export function prFilesData() {
  return [
    {
      filename: 'src/calculator.ts',
      status: 'modified',
      additions: 4,
      deletions: 1,
      patch: CALCULATOR_PATCH,
    },
  ];
}

/**
 * Builds a `pull_request` webhook payload (the subset the controller validates).
 * Override `action` to drive opened / synchronize / reopened paths.
 */
export function pullRequestWebhook(overrides: Record<string, unknown> = {}) {
  return {
    action: 'opened',
    installation: { id: INSTALLATION_ID },
    repository: { name: REPO, owner: { login: OWNER } },
    pull_request: {
      number: PR_NUMBER,
      draft: false,
      head: { sha: HEAD_SHA },
      base: { sha: BASE_SHA },
    },
    ...overrides,
  };
}
