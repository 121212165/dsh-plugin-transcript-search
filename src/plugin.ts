/**
 * dsh wiring for transcript-search: /find searches the transcript sidecars
 * (same JSONL schema and default dataDir as dsh-plugin-transcript — the two
 * plugins interop by contract, not by import).
 */
import type { Context } from '@deepseek-ai/cordis';
import Schema from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-commands';
import type {} from '@deepseek-ai/dsh-tools';
import { mkdirSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { parseJsonl, type TranscriptLine } from './transcript/line.ts';
import { search, renderResult, snippetAround } from './search.ts';

/** Per-month parsed-sidecar cache. Month files are parsed at most once per
 * (mtime,size) key: /find on hundreds of MB of sidecar only pays the read on
 * the first call after each format change; callers spread the arrays and must
 * not mutate the cached ones. Entries live for the process lifetime of the
 * mounted plugin — month files only ever shrink under family rotation. */
interface MonthCache {
  mtimeMs: number;
  size: number;
  records: TranscriptLine[];
  skipped: number;
}

export const name = 'transcript-search';
export const inject = ['commands', 'tools'];

export interface Config {
  enabled: boolean;
  dataDir?: string;
  sessionLimit: number;
  snippetLimit: number;
  snippetWidth: number;
}

export const Config = Schema.object({
  enabled: Schema.boolean().default(true),
  dataDir: Schema.string().default(''),
  sessionLimit: Schema.natural().default(20),
  snippetLimit: Schema.natural().default(3),
  snippetWidth: Schema.natural().default(160),
});

export function expandHome(dir: string): string {
  if (dir === '~') return homedir();
  if (dir.startsWith('~/') || dir.startsWith('~\\')) return join(homedir(), dir.slice(2));
  return dir;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function skippedNote(skipped: number): string {
  return skipped > 0 ? `\n⚠ ${skipped} 条损坏行/不可读文件被跳过` : '';
}

export function readAllLines(dataDir: string, cache?: Map<string, MonthCache>): { records: TranscriptLine[]; skipped: number } {
  const records: TranscriptLine[] = [];
  let skipped = 0;
  if (!existsSync(dataDir)) return { records, skipped };
  if (!statSync(dataDir).isDirectory()) throw new Error(`dataDir 不是目录: ${dataDir}`);
  for (const name of readdirSync(dataDir).filter(validName).sort()) {
    const file = join(dataDir, name);
    try {
      let month: MonthCache;
      let stat: { mtimeMs: number; size: number; isFile(): boolean } | null = null;
      try {
        stat = statSync(file);
      } catch {
        // unreadable stats (permissions): parse deaf below
      }
      if (stat && !stat.isFile()) continue; // month-named directories are not sidecar files
      const cached = cache?.get(file);
      if (cache && stat && cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        month = cached;
      } else {
        const result = parseJsonl(readFileSync(file, 'utf8'));
        month = { mtimeMs: stat?.mtimeMs ?? -1, size: stat?.size ?? -1, records: result.records, skipped: result.skipped };
        if (cache && stat) cache.set(file, month);
      }
      records.push(...month.records);
      skipped += month.skipped;
    } catch {
      // unreadable month file (permissions, torn write): search the rest
      skipped++;
    }
  }
  return { records, skipped };
}

function validName(name: string): boolean {
  const match = /^transcript-(\d{4})-(\d{2})\.jsonl$/.exec(name);
  if (!match) return false;
  const month = Number(match[2]);
  return month >= 1 && month <= 12;
}

export function apply(ctx: Context, config: Config): void {
  const log = ctx.logger('transcript-search');
  if (!config.enabled) return void log.info('disabled by config');

  const dataDir = config.dataDir ? expandHome(config.dataDir) : join(homedir(), '.dsh', 'transcripts');
  const options = { sessionLimit: config.sessionLimit, snippetLimit: config.snippetLimit, snippetWidth: config.snippetWidth };
  const monthCache = new Map<string, MonthCache>();

  ctx.commands.register({
    name: 'find',
    description: '跨会话全文搜索归档转录：/find 关键词1 关键词2（多词 AND）',
    input: { hint: '<关键词...>' },
    handler: ({ rawInput }) => {
      const query = String(rawInput ?? '').trim();
      if (!query) return { kind: 'error', text: '给点关键词，例如 /find 台账 预算' };
      let all: { records: TranscriptLine[]; skipped: number };
      try {
        all = readAllLines(dataDir, monthCache);
      } catch (error) {
        return { kind: 'error', text: `读取转录归档失败（dataDir: ${dataDir}）：${errorMessage(error)}` };
      }
      if (!all.records.length) {
        return { kind: 'error', text: `还没有归档转录（${dataDir}）。先装 dsh-plugin-transcript 积累数据。${skippedNote(all.skipped)}` };
      }
      return { kind: 'success', text: renderResult(search(all.records, query, options)) + skippedNote(all.skipped) };
    },
  });

  ctx.tools.register(
    defineTool({
      name: 'transcript_search',
      description: '在历史会话归档里全文搜索。用户问"之前那次对话说过什么"时用。多关键词是与关系。',
      parameters: {
        query: { type: 'string', required: true, description: '空格分隔的多个关键词' },
      },
      output: {
        schema: { type: 'string' } as const,
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      presentCall: () => ({ card: 'generic' as const, title: '搜索会话', kind: 'search' as const }),
      presentResult: (_args, value) => ({
        card: 'generic' as const,
        title: String(value).split('\n')[0]!.slice(0, 60),
        kind: 'search' as const,
        rawInput: value,
      }),
      async execute(args) {
        let all: { records: TranscriptLine[]; skipped: number };
        try {
          all = readAllLines(dataDir, monthCache);
        } catch (error) {
          return `读取转录归档失败（dataDir: ${dataDir}）：${errorMessage(error)}`;
        }
        const result = search(all.records, args.query, options);
        return renderResult(result);
      },
    }),
  );

  void mkdirSync; // dataDir is owned by the transcript plugin; we only read
  void snippetAround;
  log.info(`mounted · dataDir=${dataDir}`);
}
