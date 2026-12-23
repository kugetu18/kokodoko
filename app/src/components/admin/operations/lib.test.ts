import { describe, expect, it } from 'vitest';
import {
  decideNoHitMainMessage,
  decideNoHitView,
  formatDateTime,
  formatNoHitEntriesSummaryHidden,
  NO_HIT_EMPTY_MESSAGE,
  NO_HIT_UNREAD_MESSAGE,
  formatNoHitCount,
  formatNoHitEntriesRest,
  formatNoHitEntriesSummary,
  formatNoHitEntryMarks,
  formatNoHitGroupMarks,
  formatNoHitNonPlaceSummary,
  formatNoHitQuestion,
  formatNoHitRest,
  formatNoHitTruncatedNotice,
  NO_HIT_ENTRY_LIMIT,
  NO_HIT_NO_MESSAGE_LABEL,
  NO_HIT_NO_PLACE_MESSAGE,
  NO_HIT_NO_PLACE_UNREAD_MESSAGE,
  noHitAreaHref,
  resolveAreaName,
  truncateUserMessage,
} from '@/components/admin/operations/lib';

describe('formatDateTime', () => {
  it('UTC を JST（+9 時間）に変換して MM/DD HH:mm で返す', () => {
    expect(formatDateTime(new Date('2026-05-26T03:04:00Z'))).toBe('05/26 12:04');
  });

  it('UTC の日付またぎで JST では翌日になる', () => {
    expect(formatDateTime(new Date('2026-05-26T15:30:00Z'))).toBe('05/27 00:30');
  });

  it('月末の日付またぎで翌月 1 日になる', () => {
    expect(formatDateTime(new Date('2026-05-31T20:00:00Z'))).toBe('06/01 05:00');
  });

  it('年末の日付またぎで翌年 1 月 1 日になる', () => {
    expect(formatDateTime(new Date('2026-12-31T16:00:00Z'))).toBe('01/01 01:00');
  });

  it('月・日・時・分を 2 桁に 0 埋めする', () => {
    expect(formatDateTime(new Date('2026-01-02T00:05:00Z'))).toBe('01/02 09:05');
  });

  it('JST 0 時は「00」で表示され「24」にならない', () => {
    expect(formatDateTime(new Date('2026-05-26T15:00:00Z'))).toBe('05/27 00:00');
  });

  it('JST 23:59 はそのまま 23:59 を返す', () => {
    expect(formatDateTime(new Date('2026-05-26T14:59:00Z'))).toBe('05/26 23:59');
  });
});

describe('truncateUserMessage', () => {
  it('60 文字ちょうどの文字列はそのまま返す', () => {
    const text = 'あ'.repeat(60);
    expect(truncateUserMessage(text)).toBe(text);
  });

  it('61 文字の文字列は先頭 60 文字に「…」を付けて返す', () => {
    expect(truncateUserMessage('あ'.repeat(61))).toBe(`${'あ'.repeat(60)}…`);
  });

  it('絵文字（サロゲートペア）の途中で切らない。数えるのはコードポイント単位で 60', () => {
    const text = '😀'.repeat(61);
    expect(truncateUserMessage(text)).toBe(`${'😀'.repeat(60)}…`);
    expect(truncateUserMessage('😀'.repeat(60))).toBe('😀'.repeat(60));
    // 59 文字 + 絵文字 2 つ。UTF-16 の 60 文字目は絵文字の前半になる
    const mixed = `${'あ'.repeat(59)}😀😀`;
    expect(truncateUserMessage(mixed)).toBe(`${'あ'.repeat(59)}😀…`);
    // 切った結果に、対になっていないサロゲートが残らない
    expect(truncateUserMessage(mixed)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('UTF-16 では 60 を超えても、コードポイントで 60 以下ならそのまま返す', () => {
    const text = '😀'.repeat(40);
    expect(text.length).toBe(80);
    expect(truncateUserMessage(text)).toBe(text);
  });

  it('普通の文（BMP の文字だけ）は、これまでと同じ結果になる', () => {
    expect(truncateUserMessage('abc'.repeat(25))).toBe(`${'abc'.repeat(20)}…`);
  });

  it('undefined は空文字を返す', () => {
    expect(truncateUserMessage(undefined)).toBe('');
  });

  it('空文字は空文字を返す', () => {
    expect(truncateUserMessage('')).toBe('');
  });
});

describe('resolveAreaName', () => {
  const areaNameMap = new Map([['area_1', '本殿エリア']]);

  it('マップに存在する areaId はエリア名を返す', () => {
    expect(resolveAreaName('area_1', areaNameMap)).toBe('本殿エリア');
  });

  it('マップに存在しない areaId は「不明」を返す', () => {
    expect(resolveAreaName('area_x', areaNameMap)).toBe('不明');
  });

  it('areaId が undefined のとき「不明」を返す', () => {
    expect(resolveAreaName(undefined, areaNameMap)).toBe('不明');
  });
});

describe('noHitAreaHref', () => {
  const names = new Map([['area_1', '動物園']]);

  it('エリアの一覧にある areaId は、編集画面のスポットの節への URL', () => {
    expect(noHitAreaHref('area_1', names)).toBe('/admin/areas/area_1#spots');
  });

  it('エリアの一覧に無い areaId は null', () => {
    expect(noHitAreaHref('ghost', names)).toBeNull();
  });

  it('areaId が無い・空文字なら null', () => {
    expect(noHitAreaHref(undefined, names)).toBeNull();
    expect(noHitAreaHref('', names)).toBeNull();
  });

  it('リンクを付けない条件は、エリア名が「不明」になる条件と一致する', () => {
    for (const id of ['area_1', 'ghost', undefined, '']) {
      expect(noHitAreaHref(id, names) === null).toBe(resolveAreaName(id, names) === '不明');
    }
  });
});

describe('formatNoHitCount', () => {
  it('回数は「n 回」で、人数とは書かない', () => {
    expect(formatNoHitCount(12)).toBe('12 回');
    expect(formatNoHitCount(1)).toBe('1 回');
  });

  it('境界: 0 回もそのまま書く', () => {
    expect(formatNoHitCount(0)).toBe('0 回');
  });

  it('1,000 以上は 3 桁ごとにカンマを入れる', () => {
    expect(formatNoHitCount(999)).toBe('999 回');
    expect(formatNoHitCount(1000)).toBe('1,000 回');
    expect(formatNoHitCount(1234567)).toBe('1,234,567 回');
  });
});

describe('formatNoHitQuestion', () => {
  it('質問文はカギ括弧で囲む', () => {
    expect(formatNoHitQuestion('トイレはどこですか')).toBe('「トイレはどこですか」');
  });

  it('60 文字を超える質問文は切って「…」を付ける', () => {
    expect(formatNoHitQuestion('あ'.repeat(61))).toBe(`「${'あ'.repeat(60)}…」`);
    expect(formatNoHitQuestion('あ'.repeat(60))).toBe(`「${'あ'.repeat(60)}」`);
  });

  it('質問文が無い・空なら「（質問文なし）」', () => {
    expect(NO_HIT_NO_MESSAGE_LABEL).toBe('（質問文なし）');
    expect(formatNoHitQuestion(undefined)).toBe('（質問文なし）');
    expect(formatNoHitQuestion(null)).toBe('（質問文なし）');
    expect(formatNoHitQuestion('')).toBe('（質問文なし）');
  });
});

describe('formatNoHitGroupMarks', () => {
  it('ピンを立てた回数を回数つきで返す', () => {
    expect(formatNoHitGroupMarks({ fallbackPinCount: 3 })).toEqual(['案内所などのピン 3 回']);
  });

  it('境界: 0 回の印は出さない', () => {
    expect(formatNoHitGroupMarks({ fallbackPinCount: 0 })).toEqual([]);
  });

  it('境界: 1 回は出す', () => {
    expect(formatNoHitGroupMarks({ fallbackPinCount: 1 })).toEqual(['案内所などのピン 1 回']);
  });

  it('負の値は 0 回と同じに扱う', () => {
    expect(formatNoHitGroupMarks({ fallbackPinCount: -1 })).toEqual([]);
    expect(formatNoHitGroupMarks({ fallbackPinCount: 0, nonPlaceCount: -1 })).toEqual([]);
  });

  it('場所以外と判定された回数が 1 回以上なら、回数つきで返す', () => {
    expect(formatNoHitGroupMarks({ fallbackPinCount: 0, nonPlaceCount: 1 })).toEqual(['場所以外と判定 1 回']);
    expect(formatNoHitGroupMarks({ fallbackPinCount: 2, nonPlaceCount: 1234 })).toEqual([
      '案内所などのピン 2 回',
      '場所以外と判定 1,234 回',
    ]);
  });

  it('境界: 場所以外が 0 回の印は出さない', () => {
    expect(formatNoHitGroupMarks({ fallbackPinCount: 0, nonPlaceCount: 0 })).toEqual([]);
  });

  it('場所と判定された回数が 1 回以上なら、回数つきで返す', () => {
    expect(formatNoHitGroupMarks({ fallbackPinCount: 0, placeCount: 1 })).toEqual(['場所と判定 1 回']);
    expect(formatNoHitGroupMarks({ fallbackPinCount: 2, placeCount: 1234 })).toEqual([
      '案内所などのピン 2 回',
      '場所と判定 1,234 回',
    ]);
  });

  it('境界: 場所が 0 回（負の値を含む）の印は出さない', () => {
    expect(formatNoHitGroupMarks({ fallbackPinCount: 0, placeCount: 0 })).toEqual([]);
    expect(formatNoHitGroupMarks({ fallbackPinCount: 0, placeCount: -1 })).toEqual([]);
  });
});

describe('formatNoHitEntryMarks', () => {
  it('ピンを立てた記録には「案内所などのピン」を付ける', () => {
    expect(formatNoHitEntryMarks({ fallbackSpotIdUsed: 'spot_1' })).toEqual(['案内所などのピン']);
  });

  it('境界: null・空文字・記録なしは印を付けない', () => {
    expect(formatNoHitEntryMarks({})).toEqual([]);
    expect(formatNoHitEntryMarks({ fallbackSpotIdUsed: null })).toEqual([]);
    expect(formatNoHitEntryMarks({ fallbackSpotIdUsed: '' })).toEqual([]);
  });
});

describe('元の質問の一覧の文', () => {
  it('上限は 20 件', () => {
    expect(NO_HIT_ENTRY_LIMIT).toBe(20);
  });

  it('見出しは「元の質問を見る（n 件）」。1 件でも同じ書き方', () => {
    expect(formatNoHitEntriesSummary(1)).toBe('元の質問を見る（1 件）');
    expect(formatNoHitEntriesSummary(35)).toBe('元の質問を見る（35 件）');
  });

  it('残りは「ほか n 件」', () => {
    expect(formatNoHitEntriesRest(23, 20)).toBe('ほか 3 件');
    expect(formatNoHitEntriesRest(21, 20)).toBe('ほか 1 件');
  });

  it('境界: 残りが 0 件・負なら null', () => {
    expect(formatNoHitEntriesRest(20, 20)).toBeNull();
    expect(formatNoHitEntriesRest(1, 1)).toBeNull();
    expect(formatNoHitEntriesRest(5, 20)).toBeNull();
  });
});

describe('formatNoHitRest', () => {
  it('残りのまとまりの数と回数の合計を 1 行にする', () => {
    expect(formatNoHitRest(3, 8)).toBe('ほかに 3 個のまとまり（8 回）');
  });

  it('境界: 残りが 1 個だけでも同じ書き方', () => {
    expect(formatNoHitRest(1, 1)).toBe('ほかに 1 個のまとまり（1 回）');
  });

  it('境界: 残りが 0 個なら null', () => {
    expect(formatNoHitRest(0, 0)).toBeNull();
  });
});

describe('formatNoHitNonPlaceSummary', () => {
  it('閉じた枠の見出しに、まとまりの数を入れる', () => {
    expect(formatNoHitNonPlaceSummary(3)).toBe('場所を聞いていない質問（3 個のまとまり）');
    expect(formatNoHitNonPlaceSummary(1234)).toBe('場所を聞いていない質問（1,234 個のまとまり）');
  });
});

describe('decideNoHitMainMessage', () => {
  it('本体が 0 個で枠だけあり、読み切れていれば、多いまとまりが無いと出す', () => {
    expect(decideNoHitMainMessage(0, 1, false)).toBe(NO_HIT_NO_PLACE_MESSAGE);
    expect(NO_HIT_NO_PLACE_MESSAGE).toBe('場所を聞いたと判定された回数のほうが多いまとまりは、ありません。');
  });

  it('読み切れていなければ、「ありません」と言い切らない', () => {
    expect(decideNoHitMainMessage(0, 1, true)).toBe(NO_HIT_NO_PLACE_UNREAD_MESSAGE);
    expect(NO_HIT_NO_PLACE_UNREAD_MESSAGE).toContain('分かりません');
    expect(NO_HIT_NO_PLACE_UNREAD_MESSAGE).not.toContain('ありません');
  });

  it.each([false, true])('本体に行があれば null（truncated: %s）', (truncated) => {
    expect(decideNoHitMainMessage(1, 0, truncated)).toBeNull();
    expect(decideNoHitMainMessage(1, 3, truncated)).toBeNull();
  });

  it.each([false, true])('両方 0 個なら null（0 件などの文は別に出す。truncated: %s）', (truncated) => {
    expect(decideNoHitMainMessage(0, 0, truncated)).toBeNull();
  });
});

describe('formatNoHitTruncatedNotice', () => {
  it('上限に当たったときは、読んだ件数を入れた注意の文を返す', () => {
    expect(formatNoHitTruncatedNotice(true, 2000)).toBe(
      '新しい 2,000 件だけを数えました。回数は実際より少なく出ていることがあります。「場所を聞いていない質問」に分けるかどうかも、実際と変わることがあります。',
    );
  });

  it('数は引数の読んだ件数に合わせて変わる', () => {
    expect(formatNoHitTruncatedNotice(true, 500)).toContain('新しい 500 件だけ');
  });

  it('原因は断定しない（「質問が多いため」と書かない）', () => {
    expect(formatNoHitTruncatedNotice(true, 2000)).not.toContain('質問が多い');
  });

  it('上限に当たっていなければ null', () => {
    expect(formatNoHitTruncatedNotice(false, 2000)).toBeNull();
    expect(formatNoHitTruncatedNotice(false, 0)).toBeNull();
  });
});

describe('decideNoHitView', () => {
  const base = { entryCount: 3, truncated: false };

  it('件数があれば一覧', () => {
    expect(decideNoHitView(base)).toEqual({ kind: 'list' });
    expect(decideNoHitView({ entryCount: 1, truncated: true })).toEqual({ kind: 'list' });
  });

  it('0 件で読み切れていれば「ありません」', () => {
    expect(decideNoHitView({ entryCount: 0, truncated: false })).toEqual({
      kind: 'empty',
      message: NO_HIT_EMPTY_MESSAGE,
    });
    expect(NO_HIT_EMPTY_MESSAGE).toBe('過去 7 日に、場所が出なかった質問はありません。');
  });

  it('0 件でも続きがある（読み切れていない）なら、「ありません」と言わず読み込み直しを案内する', () => {
    const view = decideNoHitView({ entryCount: 0, truncated: true });
    expect(view).toEqual({ kind: 'unread', message: NO_HIT_UNREAD_MESSAGE });
    expect(NO_HIT_UNREAD_MESSAGE).toContain('分かりません');
    expect(NO_HIT_UNREAD_MESSAGE).toContain('読み込み直して');
    expect(NO_HIT_UNREAD_MESSAGE).not.toContain('ありません。');
  });

  it('障害は、件数があっても 0 件でも最優先', () => {
    expect(decideNoHitView({ ...base, errorMessage: '失敗' })).toEqual({ kind: 'error', message: '失敗' });
    expect(
      decideNoHitView({ entryCount: 0, truncated: true, errorMessage: '失敗', unavailableMessage: '未設定' }),
    ).toEqual({ kind: 'error', message: '失敗' });
  });

  it('未設定は、障害が無ければ一覧・0 件より先', () => {
    expect(decideNoHitView({ ...base, unavailableMessage: '未設定' })).toEqual({
      kind: 'unavailable',
      message: '未設定',
    });
    expect(decideNoHitView({ entryCount: 0, truncated: false, unavailableMessage: '未設定' }).kind).toBe(
      'unavailable',
    );
  });

  it('空文字・null の障害や未設定の文は「無し」と同じに扱う', () => {
    expect(decideNoHitView({ ...base, errorMessage: '', unavailableMessage: null })).toEqual({ kind: 'list' });
  });
});

describe('formatNoHitEntriesSummaryHidden', () => {
  it('代表の文（60 文字で切ったもの）を入れて、どのまとまりか分かるようにする', () => {
    expect(formatNoHitEntriesSummaryHidden('トイレは？')).toBe('：「トイレは？」のまとまり');
    expect(formatNoHitEntriesSummaryHidden('あ'.repeat(61))).toBe(`：「${'あ'.repeat(60)}…」のまとまり`);
  });

  it('代表の文が無いときは「（質問文なし）」', () => {
    expect(formatNoHitEntriesSummaryHidden(null)).toBe('：（質問文なし）のまとまり');
  });
});
