import { HELP_MESSAGE, parseSlashCommand } from './command-parser';

describe('parseSlashCommand', () => {
  it('returns null for empty/missing input', () => {
    expect(parseSlashCommand('')).toBeNull();
    expect(parseSlashCommand(null)).toBeNull();
    expect(parseSlashCommand(undefined)).toBeNull();
  });

  it('returns null when first line is regular prose', () => {
    expect(parseSlashCommand('Looks good to me, but check the auth path')).toBeNull();
  });

  it('returns null on no-leading-slash commands', () => {
    expect(parseSlashCommand('review please')).toBeNull();
  });

  it('parses /review with no args', () => {
    expect(parseSlashCommand('/review')).toEqual({ name: 'review', args: '' });
  });

  it('parses /review with args (preserved verbatim)', () => {
    expect(parseSlashCommand('/review src/auth/')).toEqual({ name: 'review', args: 'src/auth/' });
  });

  it('parses /help', () => {
    expect(parseSlashCommand('/help')).toEqual({ name: 'help', args: '' });
  });

  it('is case-insensitive on the command name', () => {
    expect(parseSlashCommand('/Review')?.name).toBe('review');
    expect(parseSlashCommand('/HELP')?.name).toBe('help');
  });

  it('uses only the first line', () => {
    const body = `/review

Force a re-review — the prompt was tweaked.`;
    expect(parseSlashCommand(body)).toEqual({ name: 'review', args: '' });
  });

  it('rejects unknown commands', () => {
    expect(parseSlashCommand('/explain 123')).toBeNull();
    expect(parseSlashCommand('/foo')).toBeNull();
  });

  it('rejects /review embedded mid-line', () => {
    expect(parseSlashCommand('please /review this')).toBeNull();
  });
});

describe('HELP_MESSAGE', () => {
  it('mentions every public command', () => {
    expect(HELP_MESSAGE).toContain('/review');
    expect(HELP_MESSAGE).toContain('/help');
  });

  it('explains the write-access requirement', () => {
    expect(HELP_MESSAGE).toMatch(/write access/);
  });
});
