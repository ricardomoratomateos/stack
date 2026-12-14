import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** One request's usage, as Claude Code writes it into a conversation's transcript. */
export interface TranscriptUsage {
  /** The API message id: the same one is written several times while a reply streams. */
  id: string;
  /** Epoch ms of the line. */
  ts: number;
  input: number;
  output: number;
  cacheCreation: number;
  cacheRead: number;
}

/**
 * The transcript a statusline payload names, if it is one we may read: absolute, a `.jsonl`,
 * and inside `<home>/.claude/projects` (symlinks resolved), so a payload cannot make stackd read an arbitrary file.
 */
export function safeTranscriptPath(p: unknown, home: string = os.homedir()): string | undefined {
  if (typeof p !== 'string' || !path.isAbsolute(p) || !p.endsWith('.jsonl')) return undefined;
  try {
    const root = fs.realpathSync(path.join(home, '.claude', 'projects'));
    const real = fs.realpathSync(p);
    return real.startsWith(root + path.sep) && real.endsWith('.jsonl') ? real : undefined;
  } catch {
    return undefined;
  }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const CHUNK = 1024 * 1024;

/**
 * Reads `file` from byte `offset` to its last complete line.
 *
 * A half-written last line is left for the next call (the returned offset stops before it). A file
 * smaller than `offset` was truncated or replaced: it is read again from 0 and `restarted` says so.
 * Lines that are not an assistant message with usage are skipped.
 */
export async function readTranscript(file: string, offset: number): Promise<{ usages: TranscriptUsage[]; offset: number; restarted: boolean }> {
  const fh = await fs.promises.open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    const restarted = size < offset;
    let pos = restarted ? 0 : offset;
    let consumed = pos;
    let pending = Buffer.alloc(0);
    const usages: TranscriptUsage[] = [];
    const buf = Buffer.alloc(CHUNK);
    const flushLines = (data: Buffer): void => {
      for (const line of data.toString('utf8').split('\n')) {
        const u = parseLine(line);
        if (u) usages.push(u);
      }
    };
    while (pos < size) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, size - pos), pos);
      if (bytesRead === 0) break;
      pos += bytesRead;
      pending = Buffer.concat([pending, buf.subarray(0, bytesRead)]);
      const nl = pending.lastIndexOf(10);
      if (nl === -1) continue;
      flushLines(pending.subarray(0, nl));
      consumed += nl + 1;
      pending = pending.subarray(nl + 1);
    }
    return { usages, offset: consumed, restarted };
  } finally {
    await fh.close();
  }
}

function parseLine(line: string): TranscriptUsage | undefined {
  if (!line.includes('"usage"')) return undefined;
  try {
    const j = JSON.parse(line) as Record<string, any>;
    if (j?.type !== 'assistant') return undefined;
    const id = j.message?.id;
    const u = j.message?.usage;
    if (typeof id !== 'string' || !u || typeof u !== 'object') return undefined;
    const ts = Date.parse(j.timestamp);
    return {
      id, ts: Number.isNaN(ts) ? Date.now() : ts,
      input: num(u.input_tokens), output: num(u.output_tokens),
      cacheCreation: num(u.cache_creation_input_tokens), cacheRead: num(u.cache_read_input_tokens),
    };
  } catch {
    return undefined;
  }
}
