import * as crypto from 'crypto';

const PREFIX = 'sha256=';

export function verifyGithubSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith(PREFIX)) return false;

  const providedHex = signatureHeader.slice(PREFIX.length);
  if (providedHex.length !== 64 || !/^[0-9a-f]+$/i.test(providedHex)) return false;

  const provided = Buffer.from(providedHex, 'hex');
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();

  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}
