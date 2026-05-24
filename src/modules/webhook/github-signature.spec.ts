import * as crypto from 'crypto';
import { verifyGithubSignature } from './github-signature';

const SECRET = 'unit-test-secret-min-16-chars';

function sign(body: Buffer | string, secret = SECRET): string {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return 'sha256=' + crypto.createHmac('sha256', secret).update(buf).digest('hex');
}

describe('verifyGithubSignature', () => {
  const body = Buffer.from(JSON.stringify({ action: 'opened' }));

  it('accepts a valid signature', () => {
    expect(verifyGithubSignature(body, sign(body), SECRET)).toBe(true);
  });

  it('rejects a signature with the wrong secret', () => {
    expect(verifyGithubSignature(body, sign(body, 'wrong-secret-1234'), SECRET)).toBe(false);
  });

  it('rejects a tampered body', () => {
    const sig = sign(body);
    const tampered = Buffer.from(JSON.stringify({ action: 'closed' }));
    expect(verifyGithubSignature(tampered, sig, SECRET)).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verifyGithubSignature(body, undefined, SECRET)).toBe(false);
  });

  it('rejects an unprefixed header', () => {
    expect(verifyGithubSignature(body, sign(body).slice('sha256='.length), SECRET)).toBe(false);
  });

  it('rejects a non-hex payload', () => {
    expect(verifyGithubSignature(body, 'sha256=zzzz', SECRET)).toBe(false);
  });

  it('rejects a wrong-length payload', () => {
    expect(verifyGithubSignature(body, 'sha256=abcd', SECRET)).toBe(false);
  });
});
