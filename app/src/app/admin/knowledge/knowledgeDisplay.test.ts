import { beforeEach, describe, expect, it, vi } from 'vitest';

// 実行環境のタイムゾーンと、その設定が効いたことを確かめるための UTC との差（分。2026 年 1 月の値）。
const ENVIRONMENTS = [
  { tz: 'UTC', offset: 0 },
  { tz: 'Asia/Tokyo', offset: -540 },
  { tz: 'America/New_York', offset: 300 },
];

// 登録日時の整形。サーバーとブラウザーで同じ文字になるよう、実行環境のタイムゾーンを切り替えて確かめる。
describe.each(ENVIRONMENTS)('formatCreatedAt（実行環境の TZ=$tz）', ({ tz, offset }) => {
  let formatCreatedAt: (ts: number) => string;

  // 書式はモジュールの読み込み時に作られるので、TZ を切り替えてから読み込み直す。
  beforeEach(async () => {
    vi.stubEnv('TZ', tz);
    vi.resetModules();
    ({ formatCreatedAt } = await import('./knowledgeDisplay'));
    // 切り替えが効いていないと、以降の試験は何も確かめないまま通ってしまうので、ここで失敗させる。
    const actual = new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset();
    if (actual !== offset) throw new Error(`TZ=${tz} への切り替えが効いていない（差 ${actual} 分）`);
  });

  it('日本時間の「YYYY-MM-DD HH:mm」にし、1 桁の値は 0 で埋める', () => {
    // 協定世界時 00:05 は、日本時間の同じ日の 09:05。
    expect(formatCreatedAt(Date.parse('2026-01-02T00:05:00Z'))).toBe('2026-01-02 09:05');
  });

  it('協定世界時の 15:00 以降は翌日の日付になり、0 時は「00」と書く', () => {
    // 日付が変わる直前と直後、および年をまたぐ時刻。
    expect(formatCreatedAt(Date.parse('2026-05-26T14:59:00Z'))).toBe('2026-05-26 23:59');
    expect(formatCreatedAt(Date.parse('2026-05-26T15:00:00Z'))).toBe('2026-05-27 00:00');
    expect(formatCreatedAt(Date.parse('2026-12-31T16:00:00Z'))).toBe('2027-01-01 01:00');
  });

  it('日時として扱えない値は、例外にせず NaN を並べた文字にする', () => {
    // 数値でない値、日時の範囲外の値、日時でない文字列（型の外から来た場合）。
    expect(formatCreatedAt(Number.NaN)).toBe('NaN-NaN-NaN NaN:NaN');
    expect(formatCreatedAt(8.64e15 + 1)).toBe('NaN-NaN-NaN NaN:NaN');
    expect(formatCreatedAt('not-a-date' as unknown as number)).toBe('NaN-NaN-NaN NaN:NaN');
  });
});
