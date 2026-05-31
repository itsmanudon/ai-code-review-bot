/**
 * Parses the first line of a PR comment for a slash command.
 * Only the first line counts so users can include rationale below
 * (`/review\nForce a re-review because the prompt was tweaked`).
 */

export type SlashCommandName = 'review' | 'help';

export interface SlashCommand {
  name: SlashCommandName;
  /** Anything after the command name on the same line, trimmed. */
  args: string;
}

const COMMAND_PATTERN = /^\/(review|help)\b\s*(.*)$/i;

export function parseSlashCommand(body: string | null | undefined): SlashCommand | null {
  if (!body) return null;
  const firstLine = body.split('\n', 1)[0].trim();
  if (!firstLine.startsWith('/')) return null;
  const match = COMMAND_PATTERN.exec(firstLine);
  if (!match) return null;
  return {
    name: match[1].toLowerCase() as SlashCommandName,
    args: match[2].trim(),
  };
}

export const HELP_MESSAGE = `**ai-code-review-bot commands**

- \`/review\` — re-run a full review on the current HEAD commit. Bypasses dedupe; useful when the prior review is stale.
- \`/help\` — show this help.

Commands are only honored from users with write access to the repository. Add a command on its own line, then push the comment.`;
