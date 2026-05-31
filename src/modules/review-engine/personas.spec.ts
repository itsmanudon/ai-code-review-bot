import { choosePersonas, PERSONAS } from './personas';
import { ChangedFile } from '../github/types';

function file(path: string): ChangedFile {
  return { path, status: 'modified', additions: 1, deletions: 0, patch: '@@\n+x' };
}

function ids(files: ChangedFile[]): string[] {
  return choosePersonas(files).map((p) => p.id);
}

describe('persona definitions', () => {
  it('each prompt declares its severity rubric and disallows style nits', () => {
    for (const persona of Object.values(PERSONAS)) {
      expect(persona.systemPrompt).toMatch(/blocker:/);
      expect(persona.systemPrompt).toMatch(/concern:/);
      expect(persona.systemPrompt).toMatch(/nit:/);
      expect(persona.systemPrompt).toMatch(/linter would catch/);
    }
  });

  it('focused personas declare their focus area', () => {
    expect(PERSONAS.security.systemPrompt).toMatch(/SQL injection|SSRF|deserialization/);
    expect(PERSONAS.performance.systemPrompt).toMatch(/N\+1|hot-path|blocking/);
    expect(PERSONAS.maintainability.systemPrompt).toMatch(/Naming|Dead code|test/i);
  });
});

describe('choosePersonas', () => {
  it('returns [] for an empty file list', () => {
    expect(ids([])).toEqual([]);
  });

  it('runs all three personas on a typical TypeScript PR', () => {
    expect(ids([file('src/auth.ts'), file('src/feed.ts')])).toEqual([
      'security',
      'performance',
      'maintainability',
    ]);
  });

  it('skips security and performance on a docs-only PR', () => {
    expect(ids([file('README.md'), file('docs/api.md')])).toEqual(['maintainability']);
  });

  it('skips security and performance on a CSS-only PR', () => {
    expect(ids([file('styles/app.css'), file('styles/dark.scss')])).toEqual(['maintainability']);
  });

  it('runs maintainability and security for a SQL migration', () => {
    expect(ids([file('migrations/0001_users.sql')])).toContain('security');
  });

  it('runs all three for a Python data-pipeline change', () => {
    expect(ids([file('etl/load.py')])).toEqual(['security', 'performance', 'maintainability']);
  });

  it('handles a mixed PR (code + docs) with all three personas', () => {
    expect(ids([file('src/x.ts'), file('README.md')])).toEqual([
      'security',
      'performance',
      'maintainability',
    ]);
  });
});
