import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BURST_LIMITED_MESSAGE,
  MAX_CHAT_BODY_BYTES,
  MAX_RATE_LIMIT_KEYS,
  __resetChatRequestGuardForTest,
  checkChatBodySize,
  checkChatBurstLimit,
} from './requestGuard';

// 断ったときの本文
const BURST_LIMITED_BODY = { success: false, error: BURST_LIMITED_MESSAGE };
const BODY_TOO_LARGE_BODY = { success: false, error: '送信された内容が大きすぎます' };

// 試験で使う来館者の番号（小文字の v4 UUID）
const VISITOR_A = '11111111-1111-4111-8111-111111111111';
const VISITOR_B = '22222222-2222-4222-8222-222222222222';

// チャットの要求を作る。既定は小さな本文の長さを付ける
function request(headers: Record<string, string> = {}) {
  return new NextRequest('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-length': '20', ...headers },
  });
}

// 同じ番号で n 回数え、各結果のステータス（通したら null）を返す
const statuses = (n: number, visitorId = VISITOR_A) =>
  Array.from({ length: n }, () => checkChatBurstLimit(visitorId)?.status ?? null);

let logs: Record<string, unknown>[] = [];

// ロガーの出力（stdout の JSON 1 行）を捕捉し、制限値は各テストで明示する
beforeEach(() => {
  logs = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    for (const line of String(chunk).split('\n')) {
      if (line) logs.push(JSON.parse(line) as Record<string, unknown>);
    }
    return true;
  });
  vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '');
  __resetChatRequestGuardForTest();
});

afterEach(() => {
  vi.useRealTimers();
});

// Content-Length による本文の大きさの検査
describe('checkChatBodySize', () => {
  it('上限ちょうどは通し、1 バイト超えると 413', async () => {
    expect(checkChatBodySize(request({ 'content-length': String(MAX_CHAT_BODY_BYTES) }))).toBeNull();
    const res = checkChatBodySize(request({ 'content-length': String(MAX_CHAT_BODY_BYTES + 1) }));
    expect(res?.status).toBe(413);
    expect(res?.headers.get('cache-control')).toBe('no-store');
    expect(await res?.json()).toEqual(BODY_TOO_LARGE_BODY);
  });

  it('Content-Length が無ければ 411', async () => {
    const res = checkChatBodySize(new NextRequest('http://localhost/api/chat', { method: 'POST' }));
    expect(res?.status).toBe(411);
    expect(res?.headers.get('cache-control')).toBe('no-store');
    expect(await res?.json()).toEqual(BODY_TOO_LARGE_BODY);
  });

  it.each(['abc', '', '1e3', '-1', '1.5', '10, 10'])('Content-Length が %j なら 411', (value) => {
    expect(checkChatBodySize(request({ 'content-length': value }))?.status).toBe(411);
  });

  it('本文の大きさの検査は env を読まない（制限値が不正でも 411）', () => {
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', 'abc');
    expect(checkChatBodySize(new NextRequest('http://localhost/api/chat', { method: 'POST' }))?.status).toBe(411);
  });
});

// 来館者の番号ごとの 1 分の連打止め
describe('checkChatBurstLimit', () => {
  it('既定値（1 分 5 回）で 6 回目を 429 にし、Retry-After と no-store、決まった本文を返す', async () => {
    expect(statuses(5)).toEqual([null, null, null, null, null]);
    const res = checkChatBurstLimit(VISITOR_A);
    expect(res?.status).toBe(429);
    expect(res?.headers.get('retry-after')).toBe('60');
    expect(res?.headers.get('cache-control')).toBe('no-store');
    expect(await res?.json()).toEqual(BURST_LIMITED_BODY);
  });

  it('429 のとき warn ログ chat.rate_limited を出し、項目は scope と retryAfterSec だけ（番号は書かない）', () => {
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '1');
    statuses(2);
    expect(logs).toEqual([
      {
        severity: 'WARNING',
        message: 'chat.rate_limited',
        event: 'chat.rate_limited',
        scope: 'minute',
        retryAfterSec: 60,
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain(VISITOR_A);
  });

  it('番号ごとに別々に数える', () => {
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '1');
    expect(statuses(1, VISITOR_A)).toEqual([null]);
    expect(statuses(1, VISITOR_B)).toEqual([null]);
    expect(statuses(1, VISITOR_A)).toEqual([429]);
  });

  it('1 分たてば戻る', () => {
    vi.useFakeTimers({ now: 0 });
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '1');
    expect(statuses(2)).toEqual([null, 429]);
    vi.setSystemTime(60_000);
    expect(statuses(1)).toEqual([null]);
  });

  it('0 なら制限しない', () => {
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '0');
    expect(statuses(50).every((s) => s === null)).toBe(true);
  });

  it('鍵の数の上限は 1 万', () => {
    expect(MAX_RATE_LIMIT_KEYS).toBe(10_000);
  });

  it('制限器はプロセスで 1 つで、作った後の env の変更は作り直すまで効かない', () => {
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '1');
    expect(statuses(1)).toEqual([null]);
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '5');
    expect(statuses(1)).toEqual([429]);
    __resetChatRequestGuardForTest();
    expect(statuses(2)).toEqual([null, null]);
  });

  it('env の値が不正なら throw し、正しく直せば次の要求で作り直す', () => {
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', 'abc');
    expect(() => checkChatBurstLimit(VISITOR_A)).toThrow(/CHAT_RATE_LIMIT_PER_MINUTE/);
    vi.stubEnv('CHAT_RATE_LIMIT_PER_MINUTE', '1');
    expect(statuses(2)).toEqual([null, 429]);
  });
});

// 試験専用の作り直しの口
describe('__resetChatRequestGuardForTest', () => {
  it('本番（NODE_ENV=production）では throw する', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => __resetChatRequestGuardForTest()).toThrow(/production/);
  });
});
