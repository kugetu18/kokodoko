import { describe, expect, it } from 'vitest';
import { DEFAULT_CHAT_DAILY_LIMIT, toChatControlView, type ChatControlView } from '@/lib/chatControl/policy';
import {
  READ_FAILED_MESSAGE,
  describeChatControl,
  enableDurationLabel,
  formatJstDateTime,
} from './chatControlDisplay';

// 日本時間 2026-12-11 12:00（協定世界時 03:00）。表示の「今」として使う。
const NOON = Date.parse('2026-12-11T03:00:00.000Z');
// 1 時間（ミリ秒）。
const HOUR = 60 * 60 * 1000;

/** 文書から状態を作り、表示の文言にする（本物の判定を通して、画面が受け取る形をそろえる）。 */
const displayOf = (record: Record<string, unknown> | null) => describeChatControl(toChatControlView(record, NOON));

// 時刻の書式。日本時間で、コンテナの TZ に左右されない。
describe('formatJstDateTime', () => {
  it('日本時間の年月日と時分で書き、無ければ記号', () => {
    expect(formatJstDateTime(NOON)).toBe('2026/12/11 12:00');
    // 協定世界時の 15:00 は日本時間の翌日 0 時。
    expect(formatJstDateTime(Date.parse('2026-12-11T15:00:00.000Z'))).toBe('2026/12/12 00:00');
    expect(formatJstDateTime(null)).toBe('—');
  });
});

// ボタンに書く長さは、期限の長さの定数から作る。
describe('enableDurationLabel', () => {
  it('期限の長さを時間で書く', () => {
    expect(enableDurationLabel()).toBe('3 時間');
  });
});

// 状態ごとの見出し・補足・受付数の出し分け。
describe('describeChatControl', () => {
  it('オン中は受付中として、自動でオフになる時刻と受付数を出す', () => {
    const display = displayOf({
      enabledUntil: NOON + 3 * HOUR,
      enabledAt: NOON,
      updatedAt: NOON,
      usageDate: '2026-12-11',
      usageCount: 5,
    });
    expect(display).toEqual({
      headline: 'オン（受付中）',
      tone: 'on',
      detail: '2026/12/11 15:00 に自動的にオフになります。',
      usage: `5 / ${DEFAULT_CHAT_DAILY_LIMIT} 問`,
      today: '2026-12-11',
      lastAction: '2026/12/11 12:00 にオンにしました',
    });
  });

  it('上限に達したオン中は、受付停止中として 0 時に戻ることと期限を出す', () => {
    const display = displayOf({ enabledUntil: NOON + HOUR, usageDate: '2026-12-11', usageCount: 3, dailyLimit: 3 });
    expect(display).toMatchObject({ tone: 'paused', usage: '3 / 3 問' });
    expect(display.headline).toContain('上限');
    expect(display.detail).toContain('0 時');
    expect(display.detail).toContain('2026/12/11 13:00');
  });

  // オフの理由ごとの説明。どれもオフとして見出しを出す。
  it.each<[string, Record<string, unknown> | null, string]>([
    ['文書なし', null, 'まだ一度もオンにしていません'],
    ['オフにした', { enabledUntil: 0 }, '管理画面でオフにしました'],
    ['期限切れ', { enabledUntil: NOON - 1 }, '期限が過ぎた'],
    ['形の異常', { enabledUntil: 'soon' }, '形が正しくない'],
  ])('オフ（%s）は理由を出す', (_label, record, reason) => {
    const display = displayOf(record);
    expect(display.headline).toBe('オフ');
    expect(display.tone).toBe('off');
    expect(display.detail).toContain(reason);
  });

  it('受付数の形がおかしいときは、読めないことを出し、最後の操作が無ければ記号', () => {
    const display = displayOf({ enabledUntil: NOON + HOUR, usageDate: '2026-12-11', usageCount: -1 });
    expect(display).toMatchObject({
      headline: 'オフ',
      usage: '読めません（値の形が正しくありません）',
      lastAction: '—',
    });
  });

  // 最後の操作の文言。オンは enabledAt と updatedAt が同じ、手動のオフは updatedAt だけが新しい、期限切れはどちらも変わらない。
  it.each<[string, Record<string, unknown> | null, string]>([
    ['オン中', { enabledUntil: NOON + HOUR, enabledAt: NOON, updatedAt: NOON }, '2026/12/11 12:00 にオンにしました'],
    [
      '手動でオフにした後',
      { enabledUntil: 0, enabledAt: NOON - 2 * HOUR, updatedAt: NOON - HOUR },
      '2026/12/11 11:00 にオフにしました',
    ],
    [
      '期限切れの後（自動オフでは時刻が変わらない）',
      { enabledUntil: NOON - 1, enabledAt: NOON - 4 * HOUR, updatedAt: NOON - 4 * HOUR },
      '2026/12/11 08:00 にオンにしました',
    ],
    ['両方 null', { enabledUntil: 0 }, '—'],
    ['enabledAt だけ null', { enabledUntil: 0, updatedAt: NOON }, '2026/12/11 12:00 にオフにしました'],
    ['updatedAt だけ null', { enabledUntil: 0, enabledAt: NOON }, '—'],
  ])('最後の操作（%s）', (_label, record, expected) => {
    expect(displayOf(record).lastAction).toBe(expected);
  });

  it('上限だけが読めないときも、読めないことを出す', () => {
    // 判定を通さずに作った状態（受付数はあるが上限が無い）でも、受付数を半端に出さない。
    const view: ChatControlView = {
      today: '2026-12-11',
      status: 'closed',
      closedReason: 'invalid',
      enabledUntil: null,
      enabledAt: null,
      updatedAt: null,
      usageCount: 1,
      dailyLimit: null,
    };
    expect(describeChatControl(view).usage).toBe('読めません（値の形が正しくありません）');
  });

  it('オフなのに理由が無い状態は、形の異常として説明する（閉じる側の説明にそろえる）', () => {
    const view = toChatControlView(null, NOON);
    expect(describeChatControl({ ...view, closedReason: null }).detail).toContain('形が正しくない');
  });
});

// 読めなかったときの文言は、オフとして扱われることを伝える。
describe('READ_FAILED_MESSAGE', () => {
  it('読めなかったこととオフ扱いであることを含む', () => {
    expect(READ_FAILED_MESSAGE).toContain('読めませんでした');
    expect(READ_FAILED_MESSAGE).toContain('オフとして扱われます');
  });
});
