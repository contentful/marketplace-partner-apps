export const MAX_NOTE_LENGTH = 200;

const COMMAND = '/ready-for-review';

export interface ParsedCommand {
  note: string;
}

/**
 * Finds the first non-quoted line that starts with the command.
 * Quoted lines (starting with ">") are ignored so GitHub's "Quote reply" on the
 * welcome comment cannot trigger the command by accident.
 */
export function parseCommand(body: string): ParsedCommand | null {
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trimStart();
    if (line.startsWith('>') || !line.startsWith(COMMAND)) continue;

    const rest = line.slice(COMMAND.length);
    if (rest !== '' && !/^\s/.test(rest)) continue;

    return { note: rest.trim().slice(0, MAX_NOTE_LENGTH) };
  }
  return null;
}
