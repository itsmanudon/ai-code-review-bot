/**
 * Extracts relative-import target paths from TypeScript/JavaScript source.
 * Resolves each target against the importing file's directory and tries a
 * handful of common extensions so we can fetch the real file from the repo.
 *
 * Intentionally minimal — not an AST parser. The regex catches the common
 * import shapes; package imports (no leading `.`) are ignored because we
 * can't fetch those from the repo anyway.
 */

const IMPORT_PATTERNS: RegExp[] = [
  // ES: import ... from './x'
  /^[ \t]*import\s+(?:[^'"]+from\s+)?["'](\.[^"']+)["']/gm,
  // CJS: require('./x')
  /\brequire\(\s*["'](\.[^"']+)["']\s*\)/g,
  // Dynamic: import('./x')
  /\bimport\(\s*["'](\.[^"']+)["']\s*\)/g,
  // Re-exports: export ... from './x'
  /^[ \t]*export\s+[^'"]+from\s+["'](\.[^"']+)["']/gm,
];

const TRY_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const TRY_INDEXES = TRY_EXTENSIONS.map((e) => `/index${e}`);

export function extractRelativeImports(source: string): string[] {
  const out = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    // RegExp with the /g flag is stateful — clone so the module-level patterns stay safe.
    const re = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = re.exec(source)) !== null) {
      out.add(match[1]);
    }
  }
  return [...out];
}

/**
 * Resolves a relative import target against the importing file's path,
 * producing candidate absolute paths (without leading slash, relative to repo root).
 * Returns multiple candidates because the import may omit the extension or
 * point at a directory (`./util` → `util.ts`, `util/index.ts`, etc.).
 */
export function resolveImportCandidates(importerPath: string, target: string): string[] {
  const importerDir = importerPath.includes('/')
    ? importerPath.slice(0, importerPath.lastIndexOf('/'))
    : '';

  const joined = joinPath(importerDir, target);
  const normalized = normalize(joined);

  const candidates = new Set<string>();
  // 1. If the import already has a recognized extension, try it as-is.
  if (TRY_EXTENSIONS.some((e) => normalized.endsWith(e))) {
    candidates.add(normalized);
  }
  // 2. Try adding each extension.
  for (const ext of TRY_EXTENSIONS) candidates.add(normalized + ext);
  // 3. Try as a directory with an index file.
  for (const idx of TRY_INDEXES) candidates.add(normalized + idx);

  return [...candidates];
}

function joinPath(dir: string, target: string): string {
  if (!dir) return target;
  if (target.startsWith('/')) return target;
  return `${dir}/${target}`;
}

/** Collapses `./` and `../` segments. Pure string op; no Node.js path dependency. */
function normalize(p: string): string {
  const parts: string[] = [];
  for (const segment of p.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.join('/');
}
