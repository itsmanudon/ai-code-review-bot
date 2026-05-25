import { buildConfigPrintRows, formatConfigPrint, isSecretKey, maskValue } from './config-print';

describe('isSecretKey', () => {
  it('flags common secret patterns case-insensitively', () => {
    expect(isSecretKey('ANTHROPIC_API_KEY')).toBe(true);
    expect(isSecretKey('GITHUB_WEBHOOK_SECRET')).toBe(true);
    expect(isSecretKey('GITHUB_APP_PRIVATE_KEY')).toBe(true);
    expect(isSecretKey('SOME_TOKEN')).toBe(true);
    expect(isSecretKey('db_password')).toBe(true);
    expect(isSecretKey('CREDENTIAL_X')).toBe(true);
  });

  it('does not flag innocent keys', () => {
    expect(isSecretKey('PORT')).toBe(false);
    expect(isSecretKey('NODE_ENV')).toBe(false);
    expect(isSecretKey('REDIS_URL')).toBe(false);
    expect(isSecretKey('BULL_CONCURRENCY')).toBe(false);
  });
});

describe('maskValue', () => {
  it('reports unset and empty', () => {
    expect(maskValue(undefined)).toBe('<unset>');
    expect(maskValue('')).toBe('<empty>');
  });

  it('hides short values without revealing them', () => {
    expect(maskValue('abcd')).toBe('<masked, 4 chars>');
  });

  it('shows length + a 2-char preview for longer values', () => {
    expect(maskValue('sk-ant-real-1234')).toMatch(/^<masked, 16 chars, starts "sk…">$/);
  });
});

describe('buildConfigPrintRows', () => {
  it('masks secret keys and passes the rest through', () => {
    const rows = buildConfigPrintRows({
      ANTHROPIC_API_KEY: 'sk-ant-real-1234',
      GITHUB_APP_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----',
      PORT: 3000,
      NODE_ENV: 'production',
      MISSING: undefined,
    });

    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey.ANTHROPIC_API_KEY.masked).toBe(true);
    expect(byKey.ANTHROPIC_API_KEY.value).not.toContain('real');
    expect(byKey.GITHUB_APP_PRIVATE_KEY.masked).toBe(true);
    expect(byKey.GITHUB_APP_PRIVATE_KEY.value).not.toContain('BEGIN');
    expect(byKey.PORT.masked).toBe(false);
    expect(byKey.PORT.value).toBe('3000');
    expect(byKey.NODE_ENV.value).toBe('production');
    expect(byKey.MISSING.value).toBe('<unset>');
  });

  it('sorts rows alphabetically by key for stable output', () => {
    const rows = buildConfigPrintRows({ B: 1, A: 2, C: 3 });
    expect(rows.map((r) => r.key)).toEqual(['A', 'B', 'C']);
  });
});

describe('formatConfigPrint', () => {
  it('aligns keys in a column', () => {
    const out = formatConfigPrint([
      { key: 'A', value: '1', masked: false },
      { key: 'LONGER_KEY', value: '2', masked: false },
    ]);
    const [line1, line2] = out.split('\n');
    expect(line1).toMatch(/^A\s+1$/);
    expect(line2).toMatch(/^LONGER_KEY\s+2$/);
    // Both values land at the same column index.
    expect(line1.indexOf('1')).toBe(line2.indexOf('2'));
  });
});
