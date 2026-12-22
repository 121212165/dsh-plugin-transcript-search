/**
 * Round-3 audit regressions for transcript-search. Each test pins one
 * confirmed defect and fails on the original snapshot before the fix.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

import { expandHome, readAllLines } from '../src/plugin.ts';
import { parseJsonl, parseRecordLine, toLine } from '../src/transcript/line.ts';
import { shortSessionId, snippetAround } from '../src/search.ts';

type Apply = (ctx: unknown, config: Record<string, unknown>) => void;

const plugin = await import('../src/plugin.ts');
const apply = plugin.apply as unknown as Apply;

interface CapturedCommand { name: string; handler: (args: { rawInput?: string }) => { kind: string; text: string } }
interface CapturedTool { name: string; execute: (args: Record<string, unknown>) => Promise<string> }

function mount(config: Record<string, unknown>): { commands: CapturedCommand[]; tools: CapturedTool[] } {
  const commands: CapturedCommand[] = [];
  const tools: CapturedTool[] = [];
  const ctx = {
    logger: () => ({ info() {}, warn() {}, debug() {} }),
    on() { assert.fail('transcript-search registers no listeners'); },
    commands: { register(definition: CapturedCommand) { commands.push(definition); } },
    tools: { register(definition: CapturedTool) { tools.push(definition); } },
  };
  apply(ctx, { enabled: true, sessionLimit: 20, snippetLimit: 3, snippetWidth: 160, ...config });
  return { commands, tools };
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function wellFormedText(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

test('TS-REG-01 expandHome only expands ~, ~/ and ~\\ prefixes', () => {
  assert.equal(expandHome('~foo'), '~foo');
  assert.equal(expandHome('~foo/bar'), '~foo/bar');
  assert.equal(expandHome('~'), homedir());
  assert.equal(expandHome('~/tb'), join(homedir(), 'tb'));
  assert.equal(expandHome('~\\tb'), join(homedir(), 'tb'));
});

test('TS-REG-02 blocked dataDir yields actionable errors in readAllLines, /find and the tool', async () => {
  const root = tempDir('ts-reg-blocked-');
  const blocked = join(root, 'not-a-dir');
  writeFileSync(blocked, 'file, not a directory\n', 'utf8');

  assert.throws(() => readAllLines(blocked), /dataDir 不是目录/);

  const { commands, tools } = mount({ dataDir: blocked });
  const result = commands[0]!.handler({ rawInput: '预算' });
  assert.equal(result.kind, 'error');
  assert.ok(result.text.includes('读取转录归档失败'), result.text);
  assert.ok(result.text.includes('dataDir 不是目录'), result.text);

  const text = await tools[0]!.execute({ query: '预算' });
  assert.ok(text.includes('读取转录归档失败'), text);
  assert.ok(text.includes('dataDir 不是目录'), text);
});

test('TS-REG-03 a valid-looking month directory is ignored, not counted as corruption', () => {
  const dir = tempDir('ts-reg-direntry-');
  const line = toLine({
    sessionId: 'session-alpha',
    at: '2026-01-10T08:00:00.000Z',
    kind: 'user',
    text: '预算 已归档',
  });
  writeFileSync(join(dir, 'transcript-2026-01.jsonl'), `${JSON.stringify(line)}\n`, 'utf8');
  mkdirSync(join(dir, 'transcript-2026-02.jsonl'));

  const all = readAllLines(dir);
  assert.equal(all.records.length, 1);
  assert.equal(all.skipped, 0);

  const { commands } = mount({ dataDir: dir });
  const result = commands[0]!.handler({ rawInput: '预算' });
  assert.equal(result.kind, 'success');
  assert.ok(!result.text.includes('损坏'), result.text);
});

test('TS-REG-04 /find on a corrupt-only archive reports the skipped lines alongside guidance', () => {
  const dir = tempDir('ts-reg-corrupt-');
  writeFileSync(join(dir, 'transcript-2026-01.jsonl'), 'torn-write\n', 'utf8');

  const { commands } = mount({ dataDir: dir });
  const result = commands[0]!.handler({ rawInput: '预算' });
  assert.equal(result.kind, 'error');
  assert.ok(result.text.includes('还没有归档转录'), result.text);
  assert.ok(result.text.includes('⚠ 1 条损坏行/不可读文件被跳过'), result.text);
});

test('TS-REG-05 parseRecordLine rejects malformed optional turn values', () => {
  const base = { v: 1, sessionId: 's1', at: '2026-01-01T00:00:00.000Z', kind: 'user', text: 'hi' };
  assert.equal(parseRecordLine(JSON.stringify({ ...base, turn: '2' })), null);
  assert.equal(parseRecordLine(JSON.stringify({ ...base, turn: null })), null);
  assert.notEqual(parseRecordLine(JSON.stringify({ ...base, turn: 2 })), null);

  const parsed = parseJsonl([
    JSON.stringify({ ...base, turn: '2' }),
    JSON.stringify({ ...base, turn: 2 }),
  ].join('\n'));
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.skipped, 1);
});

test('TS-REG-06 snippetAround never splits surrogate pairs at clip boundaries', () => {
  const text = `a${'😀'.repeat(30)}命中词${'😀'.repeat(30)}`;
  const clip = snippetAround(text, ['命中词'], 40);
  assert.ok(clip.includes('命中词'), clip);
  assert.ok(wellFormedText(clip), `unpaired surrogate in snippet: ${JSON.stringify(clip)}`);
});

test('TS-REG-07 shortSessionId distinguishes DSH sessions sharing long prefixes', () => {
  const first = shortSessionId('tr-r3-100-b01-20261221011250-k1x8');
  const second = shortSessionId('tr-r3-100-b02-20261221011340-rfpq');
  assert.notEqual(first, second);
  assert.ok(first.includes('k1x8'), first);
  assert.ok(second.includes('rfpq'), second);
  assert.equal(shortSessionId('session-alpha'), 'alpha');
  assert.equal(shortSessionId('novel'), 'novel');
});