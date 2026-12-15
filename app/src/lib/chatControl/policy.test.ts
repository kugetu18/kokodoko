import { describe, expect, it } from 'vitest';
import type { RawChatControlRecord } from '@/lib/data/types';
import {
  CHAT_ENABLE_DURATION_MS,
  CHAT_TIME_ZONE,
  DEFAULT_CHAT_DAILY_LIMIT,
  admitChatChange,
  disableChatChange,
  enableChatChange,
  evaluateChatControl,
  isCalendarDate,
  needsVisitorUsage,
  nextJstMidnight,
  secondsUntilNextJstMidnight,
  toChatControlView,
  toJstDate,
} from './policy';

// 日本時間 2026-12-11 00:00:00.000 にあたる時刻（協定世界時では前の日の 15 時）。日付の境目の試験の基準にする。
const JST_MIDNIGHT = Date.parse('2026-12-10T15:00:00.000Z');
// 日本時間 2026-12-11 の昼。日付の境目から離れた「今」として使う。
const NOON = Date.parse('2026-12-11T03:00:00.000Z');
// NOON の日本時間の日付。
const TODAY = '2026-12-11';
// 1 時間（ミリ秒）。
const HOUR = 60 * 60 * 1000;

/** NOON の時点でオン（期限は 1 時間後）で、今日の数が count の文書。extra で項目を足す・上書きする。 */
const onRecord = (count: number, extra: RawChatControlRecord = {}): RawChatControlRecord => ({
  enabledUntil: NOON + HOUR,
  usageDate: TODAY,
  usageCount: count,
  ...extra,
});

// 決定済みの定数の値と、仮の値である上限の形。
describe('定数', () => {
  it('期限は 3 時間、日付はアジア/東京で区切る。上限の既定値は 1 以上の整数', () => {
    // 期限とタイムゾーンは決定済みの値に固定する。上限は仮の値なので、形だけを確かめる。
    expect(CHAT_ENABLE_DURATION_MS).toBe(3 * HOUR);
    expect(CHAT_TIME_ZONE).toBe('Asia/Tokyo');
    expect(Number.isInteger(DEFAULT_CHAT_DAILY_LIMIT)).toBe(true);
    expect(DEFAULT_CHAT_DAILY_LIMIT).toBeGreaterThan(0);
  });
});

// 形の異常として扱う usageDate（でたらめな文字列・形の崩れ・暦に無い日付）。
const MALFORMED_DATES = ['yesterday', '', '2026-12-1', '2026/12/11', '2026-12-11T00:00', ' 2026-12-11', '2026-02-30', '2026-13-01', '2026-00-10', '2026-12-00', '2027-02-29'];
// NOON（2026-12-11）から見て未来の日付。0 時をまたいだやり直しで読みうる「次の日」を含む。
const FUTURE_DATES = ['2026-12-12', '2027-01-01'];

// usageDate の形の検査（YYYY-MM-DD で暦にある日付だけ）。
describe('isCalendarDate', () => {
  it('YYYY-MM-DD で暦にある日付だけを受け付ける（うるう年の 2 月 29 日を含む）', () => {
    for (const ok of ['2026-12-11', '2027-01-01', '2028-02-29', '2026-02-28']) expect(isCalendarDate(ok)).toBe(true);
    for (const bad of MALFORMED_DATES) expect(isCalendarDate(bad)).toBe(false);
  });
});

// 日本時間の日付の作り方。0 時の境目と、年をまたぐ場合。
describe('toJstDate', () => {
  it('日本時間の 0 時の 1 ミリ秒前は前の日、0 時ちょうどは次の日', () => {
    // 協定世界時の 14:59:59.999 と 15:00:00.000 が境目になる。
    expect(toJstDate(JST_MIDNIGHT - 1)).toBe('2026-12-10');
    expect(toJstDate(JST_MIDNIGHT)).toBe('2026-12-11');
  });

  it('年をまたぐ境目と、1 桁の月日も 2 桁で書く', () => {
    // 日本時間 2027-01-01 00:00 は協定世界時 2026-12-31 15:00。
    const newYear = Date.parse('2026-12-31T15:00:00.000Z');
    expect(toJstDate(newYear - 1)).toBe('2026-12-31');
    expect(toJstDate(newYear)).toBe('2027-01-01');
    expect(toJstDate(Date.parse('2027-03-04T00:00:00.000Z'))).toBe('2027-03-04');
  });
});

// 来館者の文書の自動削除の時刻と Cookie の期限に使う、次の日本時間 0 時の時刻。
describe('nextJstMidnight', () => {
  it('次の日本時間 0 時の時刻を返す。0 時ちょうどならその 24 時間後', () => {
    // 0 時の 1 ミリ秒前は、その 0 時。
    expect(nextJstMidnight(JST_MIDNIGHT - 1)).toBe(JST_MIDNIGHT);
    // 0 時ちょうどと昼は、次の日の 0 時。
    expect(nextJstMidnight(JST_MIDNIGHT)).toBe(JST_MIDNIGHT + 24 * HOUR);
    expect(nextJstMidnight(NOON)).toBe(JST_MIDNIGHT + 24 * HOUR);
  });
});

// 上限に達したときに知らせる、次の日本時間 0 時までの秒数。
describe('secondsUntilNextJstMidnight', () => {
  it('次の日本時間 0 時までの秒数を切り上げで返す', () => {
    // 0 時ちょうどは丸 1 日、1 秒前は 1 秒、1 ミリ秒前も切り上げで 1 秒。
    expect(secondsUntilNextJstMidnight(JST_MIDNIGHT)).toBe(24 * 60 * 60);
    expect(secondsUntilNextJstMidnight(JST_MIDNIGHT - 1000)).toBe(1);
    expect(secondsUntilNextJstMidnight(JST_MIDNIGHT - 1)).toBe(1);
    // 1.5 秒前は 2 秒。昼の 12 時なら 12 時間。
    expect(secondsUntilNextJstMidnight(JST_MIDNIGHT - 1500)).toBe(2);
    expect(secondsUntilNextJstMidnight(NOON)).toBe(12 * 60 * 60);
  });
});

// 文書と時刻から、受け付けの可否と理由を決める判定。
describe('evaluateChatControl', () => {
  // 期限の見方。文書の有無・項目の形・オフ・期限の境目を、理由ごとに見分ける。
  describe('期限', () => {
    it('文書が無い・enabledUntil が無いときは missing', () => {
      expect(evaluateChatControl(null, NOON)).toEqual({ status: 'closed', today: TODAY, reason: 'missing' });
      expect(evaluateChatControl({ usageDate: TODAY, usageCount: 0 }, NOON)).toMatchObject({ reason: 'missing' });
    });

    it('enabledUntil が有限の数値でなければ invalid', () => {
      // 文字列・null・NaN・Infinity・入れ子のオブジェクト（時刻の型で書かれた場合など）はどれも閉じる。
      for (const bad of ['9999999999999', null, Number.NaN, Number.POSITIVE_INFINITY, { seconds: 1 }]) {
        expect(evaluateChatControl({ enabledUntil: bad }, NOON)).toMatchObject({ status: 'closed', reason: 'invalid' });
      }
    });

    it('enabledUntil が 0 ならオフにされた（disabled）', () => {
      expect(evaluateChatControl(onRecord(0, { enabledUntil: 0 }), NOON)).toMatchObject({ reason: 'disabled' });
    });

    it('期限ちょうどは期限切れ（expired）、1 ミリ秒前はオン', () => {
      const until = NOON + HOUR;
      expect(evaluateChatControl(onRecord(0), until)).toMatchObject({ status: 'closed', reason: 'expired' });
      expect(evaluateChatControl(onRecord(0), until - 1)).toMatchObject({ status: 'open', enabledUntil: until });
      // 過去の時刻や負の値も期限切れ。
      expect(evaluateChatControl(onRecord(0, { enabledUntil: -5 }), NOON)).toMatchObject({ reason: 'expired' });
    });

    it('期限切れのときは、数の形がおかしくても期限切れを理由にする（期限を先に見る）', () => {
      const record = onRecord(0, { enabledUntil: NOON - 1, usageCount: 'x' });
      expect(evaluateChatControl(record, NOON)).toMatchObject({ reason: 'expired' });
    });
  });

  // 上限との比較。既定値・文書の値・0・ちょうどの境目を確かめる。
  describe('上限', () => {
    it('上限の 1 つ手前は受け付け、上限ちょうどは daily_limit（既定値）', () => {
      expect(evaluateChatControl(onRecord(DEFAULT_CHAT_DAILY_LIMIT - 1), NOON)).toEqual({
        status: 'open',
        today: TODAY,
        enabledUntil: NOON + HOUR,
        usageCount: DEFAULT_CHAT_DAILY_LIMIT - 1,
        dailyLimit: DEFAULT_CHAT_DAILY_LIMIT,
      });
      expect(evaluateChatControl(onRecord(DEFAULT_CHAT_DAILY_LIMIT), NOON)).toMatchObject({
        status: 'daily_limit',
        usageCount: DEFAULT_CHAT_DAILY_LIMIT,
      });
      // 何かの理由で上限を超えた数が入っていても受け付けない。
      expect(evaluateChatControl(onRecord(DEFAULT_CHAT_DAILY_LIMIT + 1), NOON)).toMatchObject({ status: 'daily_limit' });
    });

    it('文書の dailyLimit があればそれを使う。0 なら常に受け付けない', () => {
      expect(evaluateChatControl(onRecord(2, { dailyLimit: 3 }), NOON)).toMatchObject({ status: 'open', dailyLimit: 3 });
      expect(evaluateChatControl(onRecord(3, { dailyLimit: 3 }), NOON)).toMatchObject({ status: 'daily_limit' });
      expect(evaluateChatControl(onRecord(0, { dailyLimit: 0 }), NOON)).toMatchObject({ status: 'daily_limit' });
    });

    it('dailyLimit が 0 以上の整数でなければ invalid', () => {
      for (const bad of [-1, 1.5, Number.NaN, '100', null]) {
        expect(evaluateChatControl(onRecord(0, { dailyLimit: bad }), NOON)).toMatchObject({ reason: 'invalid' });
      }
    });
  });

  // 今日の数の読み方。日付の切り替わりと、形のおかしい値。
  describe('今日の数', () => {
    it('usageDate が無い（初めてオンにした直後）なら 0', () => {
      expect(evaluateChatControl({ enabledUntil: NOON + HOUR }, NOON)).toMatchObject({ status: 'open', usageCount: 0 });
    });

    it('usageDate が前の日なら、usageCount が上限以上でも形がおかしくても見ずに 0', () => {
      const yesterday = { usageDate: '2026-12-10' };
      expect(evaluateChatControl(onRecord(DEFAULT_CHAT_DAILY_LIMIT, yesterday), NOON)).toMatchObject({
        status: 'open',
        usageCount: 0,
      });
      expect(evaluateChatControl(onRecord(0, { ...yesterday, usageCount: 'x' }), NOON)).toMatchObject({
        status: 'open',
        usageCount: 0,
      });
    });

    it('日本時間の 0 時をまたぐと、前の日の数は数えない', () => {
      // 前の日の 23:59:59.999 に上限ちょうどまで使った文書。
      const record = { enabledUntil: JST_MIDNIGHT + HOUR, usageDate: '2026-12-10', usageCount: 3, dailyLimit: 3 };
      expect(evaluateChatControl(record, JST_MIDNIGHT - 1)).toMatchObject({ status: 'daily_limit' });
      expect(evaluateChatControl(record, JST_MIDNIGHT)).toMatchObject({ status: 'open', usageCount: 0, today: TODAY });
    });

    it('今日の usageCount が 0 以上の整数でない・無いときは invalid', () => {
      for (const bad of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, '3', null, undefined]) {
        expect(evaluateChatControl(onRecord(0, { usageCount: bad }), NOON)).toMatchObject({ reason: 'invalid' });
      }
    });

    it('usageDate が文字列でなければ invalid', () => {
      for (const bad of [20261211, null, { y: 2026 }]) {
        expect(evaluateChatControl(onRecord(0, { usageDate: bad }), NOON)).toMatchObject({ reason: 'invalid' });
      }
    });

    it('usageDate がでたらめな文字列・暦に無い日付なら、前の日とはみなさず invalid', () => {
      for (const bad of MALFORMED_DATES) {
        expect(evaluateChatControl(onRecord(0, { usageDate: bad }), NOON)).toMatchObject({
          status: 'closed',
          reason: 'invalid',
        });
      }
    });

    it('usageDate が今日より新しい（未来）なら invalid', () => {
      for (const future of FUTURE_DATES) {
        expect(evaluateChatControl(onRecord(0, { usageDate: future }), NOON)).toMatchObject({
          status: 'closed',
          reason: 'invalid',
        });
      }
    });
  });
});

// 受け付けを試みる change。書く項目と、断るときに書かないこと。
describe('admitChatChange', () => {
  it('受け付けるときは usageDate と usageCount だけを書き、数は 1 増える', () => {
    const { write, result } = admitChatChange(NOON)(onRecord(4, { dailyLimit: 10, enabledAt: 1, updatedAt: 2 }));
    expect(write).toEqual({ usageDate: TODAY, usageCount: 5 });
    expect(result).toEqual({
      admitted: true,
      usageDate: TODAY,
      usageCount: 5,
      dailyLimit: 10,
      enabledUntil: NOON + HOUR,
      visitorUsageCount: null,
    });
  });

  it('上限の 1 つ手前で受け付けると上限になり、上限ちょうどでは書かずに断る', () => {
    // 1 つ手前：受け付けて、数がちょうど上限になる。
    const last = admitChatChange(NOON)(onRecord(DEFAULT_CHAT_DAILY_LIMIT - 1));
    expect(last.write).toEqual({ usageDate: TODAY, usageCount: DEFAULT_CHAT_DAILY_LIMIT });
    expect(last.result.admitted).toBe(true);
    // 上限ちょうど：書かずに、次の日本時間 0 時までの秒数を添えて断る。
    const over = admitChatChange(NOON)(onRecord(DEFAULT_CHAT_DAILY_LIMIT));
    expect(over.write).toBeUndefined();
    expect(over.result).toEqual({
      admitted: false,
      reason: 'daily_limit',
      usageCount: DEFAULT_CHAT_DAILY_LIMIT,
      dailyLimit: DEFAULT_CHAT_DAILY_LIMIT,
      retryAfterSeconds: 12 * 60 * 60,
    });
  });

  it('日が変わった最初の受け付けは、今日の日付で 1 から数える', () => {
    const record = { enabledUntil: JST_MIDNIGHT + HOUR, usageDate: '2026-12-10', usageCount: 50 };
    expect(admitChatChange(JST_MIDNIGHT)(record).write).toEqual({ usageDate: TODAY, usageCount: 1 });
  });

  it('0 時の直前の now で判定している最中に、保存済みが新しい日（0 時過ぎに書かれた数）なら、書かずに断る', () => {
    // 0 時をまたいでトランザクションがやり直され、次の日の 0 時過ぎに書かれた文書を読んだ場合。
    const record = { enabledUntil: JST_MIDNIGHT + HOUR, usageDate: TODAY, usageCount: 1 };
    expect(admitChatChange(JST_MIDNIGHT - 1000)(record)).toEqual({ result: { admitted: false, reason: 'invalid' } });
  });

  it('でたらめな文字列・暦に無い日付・未来の日付の usageDate では、書かずに断る', () => {
    for (const usageDate of [...MALFORMED_DATES, ...FUTURE_DATES]) {
      expect(admitChatChange(NOON)(onRecord(0, { usageDate }))).toEqual({ result: { admitted: false, reason: 'invalid' } });
    }
  });

  it('オフ・期限切れ・文書なし・形の異常では、書かずに理由を返す', () => {
    const cases: Array<[RawChatControlRecord | null, string]> = [
      [null, 'missing'],
      [onRecord(0, { enabledUntil: 0 }), 'disabled'],
      [onRecord(0, { enabledUntil: NOON }), 'expired'],
      [onRecord(0, { usageCount: 'x' }), 'invalid'],
    ];
    // どの場合も write は無く、result は理由だけ。
    for (const [record, reason] of cases) {
      expect(admitChatChange(NOON)(record)).toEqual({ result: { admitted: false, reason } });
    }
  });
});

// 来館者の文書が要るかの判定（全体がオフなら来館者の文書は読まない）。
describe('needsVisitorUsage', () => {
  it('全体がオン（上限に達していても）なら読む。オフ・期限切れ・文書なし・形の異常なら読まない', () => {
    const needs = needsVisitorUsage(NOON);
    // 全体の上限より先に来館者の上限を見るので、全体の上限に達していても読む。
    expect(needs(onRecord(0))).toBe(true);
    expect(needs(onRecord(DEFAULT_CHAT_DAILY_LIMIT))).toBe(true);
    expect(needs(null)).toBe(false);
    expect(needs(onRecord(0, { enabledUntil: 0 }))).toBe(false);
    expect(needs(onRecord(0, { enabledUntil: NOON }))).toBe(false);
    expect(needs(onRecord(0, { usageCount: 'x' }))).toBe(false);
  });
});

// 来館者ごとの 1 日の上限を一緒に見る受け付けの change。
describe('admitChatChange（来館者の上限あり）', () => {
  // 来館者 1 人の 1 日の上限（試験用の値）。
  const VISITOR_LIMIT = 30;
  // 来館者の文書の自動削除の時刻（NOON の次の日本時間 0 時）。
  const EXPIRE_AT = new Date(JST_MIDNIGHT + 24 * HOUR);
  // NOON の日付で、今日の数が count の来館者の文書。
  const visitorDoc = (count: number, extra: Record<string, unknown> = {}) => ({
    usageDate: TODAY,
    usageCount: count,
    ...extra,
  });

  it('受け付けるときは全体と来館者の両方の数を 1 増やし、来館者の文書には自動削除の時刻も書く', () => {
    const change = admitChatChange(NOON, VISITOR_LIMIT)(onRecord(4), visitorDoc(9));
    expect(change.write).toEqual({ usageDate: TODAY, usageCount: 5 });
    expect(change.visitorWrite).toEqual({ usageDate: TODAY, usageCount: 10, expireAt: EXPIRE_AT });
    expect(change.result).toMatchObject({ admitted: true, usageCount: 5, visitorUsageCount: 10 });
  });

  it('来館者の文書が無い（null）なら 1 から数える', () => {
    const change = admitChatChange(NOON, VISITOR_LIMIT)(onRecord(0), null);
    expect(change.visitorWrite).toEqual({ usageDate: TODAY, usageCount: 1, expireAt: EXPIRE_AT });
  });

  it('前の日の文書が残っていても 0 から数える（usageCount は見ない）', () => {
    const change = admitChatChange(NOON, VISITOR_LIMIT)(
      onRecord(0),
      visitorDoc(VISITOR_LIMIT, { usageDate: '2026-12-10', expireAt: new Date(JST_MIDNIGHT) }),
    );
    expect(change.result).toMatchObject({ admitted: true, visitorUsageCount: 1 });
    expect(change.visitorWrite).toEqual({ usageDate: TODAY, usageCount: 1, expireAt: EXPIRE_AT });
  });

  it('30 回目までは受け付け、31 回目は visitor_daily_limit で何も書かずに断る', () => {
    // 29 回使った後の 30 回目は受け付ける。
    const last = admitChatChange(NOON, VISITOR_LIMIT)(onRecord(0), visitorDoc(VISITOR_LIMIT - 1));
    expect(last.result).toMatchObject({ admitted: true, visitorUsageCount: VISITOR_LIMIT });
    // 30 回使った後は断り、全体の文書にも来館者の文書にも書かない。
    const over = admitChatChange(NOON, VISITOR_LIMIT)(onRecord(0), visitorDoc(VISITOR_LIMIT));
    expect(over).toEqual({
      result: {
        admitted: false,
        reason: 'visitor_daily_limit',
        usageCount: VISITOR_LIMIT,
        dailyLimit: VISITOR_LIMIT,
        retryAfterSeconds: 12 * 60 * 60,
      },
    });
  });

  it('来館者の上限と全体の上限の両方に達していれば、来館者の上限を理由にする', () => {
    const both = admitChatChange(NOON, VISITOR_LIMIT)(onRecord(DEFAULT_CHAT_DAILY_LIMIT), visitorDoc(VISITOR_LIMIT));
    expect(both.result).toMatchObject({ admitted: false, reason: 'visitor_daily_limit' });
  });

  it('全体の上限で断るときは、来館者の文書にも書かない', () => {
    const change = admitChatChange(NOON, VISITOR_LIMIT)(onRecord(DEFAULT_CHAT_DAILY_LIMIT), visitorDoc(3));
    expect(change).toEqual({
      result: {
        admitted: false,
        reason: 'daily_limit',
        usageCount: DEFAULT_CHAT_DAILY_LIMIT,
        dailyLimit: DEFAULT_CHAT_DAILY_LIMIT,
        retryAfterSeconds: 12 * 60 * 60,
      },
    });
  });

  it('全体がオフなら、来館者の文書を見ずに（渡されなくても）理由だけを返す', () => {
    expect(admitChatChange(NOON, VISITOR_LIMIT)(onRecord(0, { enabledUntil: 0 }), undefined)).toEqual({
      result: { admitted: false, reason: 'disabled' },
    });
  });

  it.each([
    ['日付が文字列でない', { usageDate: 20261211, usageCount: 1 }],
    ['今日の数が負', { usageDate: TODAY, usageCount: -1 }],
    ['今日の数が無い', { usageDate: TODAY }],
  ])('来館者の文書の形がおかしい（%s）なら invalid で断り、何も書かない', (_label, doc) => {
    expect(admitChatChange(NOON, VISITOR_LIMIT)(onRecord(0), doc)).toEqual({
      result: { admitted: false, reason: 'invalid' },
    });
  });

  it('0 時の直前の now で判定している最中に、来館者の文書が新しい日（0 時過ぎに書かれた数）なら、どちらも書かずに断る', () => {
    // 全体の文書は前の日のまま（古い日付）、来館者の文書だけが次の日に書かれている。
    const control = { enabledUntil: JST_MIDNIGHT + HOUR, usageDate: '2026-12-10', usageCount: 5 };
    expect(admitChatChange(JST_MIDNIGHT - 1000, VISITOR_LIMIT)(control, visitorDoc(1))).toEqual({
      result: { admitted: false, reason: 'invalid' },
    });
  });

  it('来館者の文書の usageDate がでたらめな文字列・暦に無い日付・未来の日付なら、どちらも書かずに断る', () => {
    for (const usageDate of [...MALFORMED_DATES, ...FUTURE_DATES]) {
      expect(admitChatChange(NOON, VISITOR_LIMIT)(onRecord(0), visitorDoc(0, { usageDate }))).toEqual({
        result: { admitted: false, reason: 'invalid' },
      });
    }
  });

  it('来館者の上限を使うのに文書が渡されない（undefined）のは呼び出しの誤りなので例外にする', () => {
    expect(() => admitChatChange(NOON, VISITOR_LIMIT)(onRecord(0), undefined)).toThrow(/来館者の文書/);
  });

  it('来館者の上限が 0 なら来館者の文書を見ず、書かない', () => {
    const change = admitChatChange(NOON, 0)(onRecord(0), visitorDoc(999));
    expect(change.visitorWrite).toBeUndefined();
    expect(change.result).toMatchObject({ admitted: true, visitorUsageCount: null });
  });
});

// 管理画面のオン・オフの change。書く項目と、切り替え後の状態。
describe('enableChatChange / disableChatChange', () => {
  it('オンにすると期限は今から 3 時間後。文書が無くても使え、切り替え後の状態を返す', () => {
    const { write, result } = enableChatChange(NOON)(null);
    expect(write).toEqual({ enabledUntil: NOON + CHAT_ENABLE_DURATION_MS, enabledAt: NOON, updatedAt: NOON });
    expect(result).toEqual({
      today: TODAY,
      status: 'open',
      closedReason: null,
      enabledUntil: NOON + CHAT_ENABLE_DURATION_MS,
      enabledAt: NOON,
      updatedAt: NOON,
      usageCount: 0,
      dailyLimit: DEFAULT_CHAT_DAILY_LIMIT,
    });
  });

  it('オン中にもう一度オンにすると、期限は今から置き直され、今日の数は書かない', () => {
    const later = NOON + 30 * 60 * 1000;
    const { write, result } = enableChatChange(later)(onRecord(7));
    expect(write).toEqual({ enabledUntil: later + CHAT_ENABLE_DURATION_MS, enabledAt: later, updatedAt: later });
    expect(result).toMatchObject({ enabledUntil: later + CHAT_ENABLE_DURATION_MS, usageCount: 7 });
  });

  it('オフにすると enabledUntil に 0 を書き、今日の数は残る', () => {
    const { write, result } = disableChatChange(NOON)(onRecord(7, { enabledAt: NOON - HOUR }));
    expect(write).toEqual({ enabledUntil: 0, updatedAt: NOON });
    expect(result).toEqual({
      today: TODAY,
      status: 'closed',
      closedReason: 'disabled',
      enabledUntil: null,
      enabledAt: NOON - HOUR,
      updatedAt: NOON,
      usageCount: 7,
      dailyLimit: DEFAULT_CHAT_DAILY_LIMIT,
    });
  });
});

// 管理画面に出す状態。オフや形の異常でも出せるものを出す。
describe('toChatControlView', () => {
  it('上限に達したオン中は daily_limit で、期限と数を出す', () => {
    expect(toChatControlView(onRecord(3, { dailyLimit: 3 }), NOON)).toMatchObject({
      status: 'daily_limit',
      closedReason: null,
      enabledUntil: NOON + HOUR,
      usageCount: 3,
      dailyLimit: 3,
    });
  });

  it('形のおかしい数・表示用の時刻は null にする', () => {
    const view = toChatControlView(onRecord(0, { usageCount: 'x', enabledAt: 'x', updatedAt: Number.NaN }), NOON);
    expect(view).toMatchObject({
      status: 'closed',
      closedReason: 'invalid',
      enabledUntil: null,
      enabledAt: null,
      updatedAt: null,
      usageCount: null,
      dailyLimit: null,
    });
  });

  it('オン中に usageDate がでたらめ・暦に無い・未来の日付なら、オフ（形がおかしい）として出し、数は出さない', () => {
    for (const usageDate of [...MALFORMED_DATES, ...FUTURE_DATES]) {
      expect(toChatControlView(onRecord(3, { usageDate }), NOON)).toMatchObject({
        status: 'closed',
        closedReason: 'invalid',
        enabledUntil: null,
        usageCount: null,
        dailyLimit: null,
      });
    }
  });

  it('前の日の usageDate なら、オン中で今日の数は 0 として出す', () => {
    expect(toChatControlView(onRecord(7, { usageDate: '2026-12-10' }), NOON)).toMatchObject({
      status: 'open',
      closedReason: null,
      usageCount: 0,
    });
  });

  it('期限切れでも、今日の数の形が正しければ数を出す', () => {
    expect(toChatControlView(onRecord(5, { enabledUntil: NOON - 1 }), NOON)).toMatchObject({
      status: 'closed',
      closedReason: 'expired',
      enabledUntil: null,
      usageCount: 5,
    });
  });
});
