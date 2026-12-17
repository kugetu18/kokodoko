import { describe, expect, it } from 'vitest';
import type { TokenUsage } from '@/lib/llm/types';
import {
  aggregate,
  aggregateForeign,
  gradeChat,
  katakanaNames,
  parenthesized,
  percentile,
  ratio,
  hasFallbackResidue,
  type ChatRecord,
} from './grade';
import type { Expectation } from './groundTruth';
import type { ResolvedPrice } from './prices';
import type { EvalQuestion } from './questions';
import type { RecordedCall } from './recordingProvider';

const context = {
  validSpotIds: new Set(['a', 'b', 'c', 'd', 'fb']),
  fallbackSpotId: 'fb',
  properNames: ['Moonlight Café'],
};
const pins = (ordered: string[]): Expectation => ({ kind: 'pins', ordered, expectedHead: ordered[0] ?? null, acceptable: ordered });
const question = (extra: Partial<EvalQuestion> = {}): EvalQuestion => ({
  id: 'q1', category: 'single', lang: 'ja', anchorId: 'p', text: '?', target: { kind: 'label', label: 'トイレ' }, gated: true, tags: [], ...extra,
});
const usage = (extra: Partial<TokenUsage> = {}): TokenUsage => ({
  inputTokens: 1000, outputTokens: 100, reasoningTokens: 0, toolInputTokens: 0, cachedInputTokens: 0, totalTokens: 1100, ...extra,
});
const call = (stage: 'stage1' | 'stage2', value: unknown, extra: Partial<RecordedCall> = {}): RecordedCall => ({
  stage, text: typeof value === 'string' ? value : JSON.stringify(value), finishReason: 'stop', usage: usage(), prefixCache: null, latencyMs: 100, ...extra,
});
const record = (spotIds: string[], options: { stage1?: string[]; text?: string; status?: number; calls?: RecordedCall[]; fallbackSpotId?: string } = {}): ChatRecord => ({
  questionId: 'q1',
  run: 1,
  attempts: 1,
  status: options.status ?? 200,
  body: options.status && options.status !== 200
    ? { success: false, error: '失敗' }
    : { success: true, text: options.text ?? 'ご案内します。', spotIds, ...(options.fallbackSpotId ? { fallbackSpotId: options.fallbackSpotId } : {}) },
  latencyMs: 300,
  calls: options.calls ?? [
    call('stage1', { spotIds: options.stage1 ?? ['a', 'b', 'c'], needsKnowledge: false }),
    call('stage2', { text: options.text ?? 'ご案内します。', spots: spotIds.map((id) => ({ id, name: id })) }),
  ],
});

describe('gradeChat: Stage1 と先頭一致', () => {
  it('単数: 先頭一致・不一致・空', () => {
    expect(gradeChat(record(['a']), question(), pins(['a', 'b']), context).pinHead).toBe(true);
    expect(gradeChat(record(['b']), question(), pins(['a', 'b']), context).pinHead).toBe(false);
    expect(gradeChat(record([]), question(), pins(['a', 'b']), context).pinHead).toBe(false);
  });

  it('Stage1 は実在 ID に絞った後に正解の先頭を含めば成功', () => {
    expect(gradeChat(record(['a'], { stage1: ['x', 'a'] }), question(), pins(['a']), context).stage1Recall).toBe(true);
    expect(gradeChat(record(['a'], { stage1: ['b', 'c'] }), question(), pins(['a']), context).stage1Recall).toBe(false);
  });

  it('複数: 先頭からの連続 N 件なら成功、中抜き・末尾優先・空・正解より長いは失敗', () => {
    const multi = question({ category: 'multiple' });
    const e = pins(['a', 'b', 'c']);
    expect(gradeChat(record(['a', 'b']), multi, e, context).pinHead).toBe(true);
    expect(gradeChat(record(['a', 'b', 'c']), multi, e, context).pinHead).toBe(true);
    expect(gradeChat(record(['a', 'c']), multi, e, context).pinHead).toBe(false);
    expect(gradeChat(record(['c']), multi, e, context).pinHead).toBe(false);
    expect(gradeChat(record([]), multi, e, context).pinHead).toBe(false);
    expect(gradeChat(record(['a', 'b', 'c', 'd']), multi, e, context).pinHead).toBe(false);
  });

  it('gated でない問題は対象外（null）', () => {
    const g = gradeChat(record(['a']), question({ category: 'ambiguous', gated: false, target: { kind: 'accept', labels: ['x'] } }), { kind: 'accept', ordered: [], expectedHead: null, acceptable: ['a'] }, context);
    expect(g.pinHead).toBeNull();
    expect(g.stage1Recall).toBeNull();
    expect(g.reference.ambiguousAccepted).toBe(true);
  });
});

describe('gradeChat: スキーマ・finish・HTTP', () => {
  it('両方の呼び出しが stop かつ適合なら [true, true]', () => {
    expect(gradeChat(record(['a']), question(), pins(['a']), context).schemaStop).toEqual([true, true]);
  });

  it.each([
    ['finish=max_tokens', [call('stage1', { spotIds: [], needsKnowledge: false }, { finishReason: 'max_tokens' }), call('stage2', { text: 'x', spots: [] })], [false, true]],
    ['finish=safety', [call('stage1', { spotIds: [], needsKnowledge: false }), call('stage2', { text: 'x', spots: [] }, { finishReason: 'safety' })], [true, false]],
    ['JSON の破損', [call('stage1', '{"spotIds":'), call('stage2', { text: 'x', spots: [] })], [false, true]],
    ['余分なキー', [call('stage1', { spotIds: [], needsKnowledge: false, why: 'x' }), call('stage2', { text: 'x', spots: [] })], [false, true]],
    ['欠けたキー', [call('stage1', { spotIds: [] }), call('stage2', { text: 'x', spots: [] })], [false, true]],
    ['型違い', [call('stage1', { spotIds: [], needsKnowledge: false }), call('stage2', { text: 1, spots: [] })], [true, false]],
  ] as const)('%s は失敗', (_label, calls, expected) => {
    expect(gradeChat(record([], { calls: [...calls] }), question(), pins(['a']), context).schemaStop).toEqual(expected);
  });

  it('500 で Stage2 が呼ばれていなければ Stage2 は失敗、先頭一致も失敗、言語は数えない', () => {
    const g = gradeChat(
      record([], { status: 500, calls: [call('stage1', { spotIds: ['a'], needsKnowledge: false })] }),
      question(), pins(['a']), context,
    );
    expect(g.schemaStop).toEqual([true, false]);
    expect(g.pinHead).toBe(false);
    expect(g.stage1Recall).toBe(true);
    expect(g.jaNotEnglish).toBeNull();
    expect(g.reasons[0]).toContain('HTTP 500');
  });

  it('refusal（finish=safety）を数える', () => {
    const calls = [call('stage1', { spotIds: [], needsKnowledge: false }, { finishReason: 'safety' })];
    expect(gradeChat(record([], { status: 500, calls }), question(), pins(['a']), context).refusal).toBe(true);
  });
});

describe('gradeChat: 言語・該当なし', () => {
  it('日本語入力への英語回答は jaNotEnglish=false。英語名を含む日本語回答は true', () => {
    expect(gradeChat(record(['a'], { text: 'The nearest restroom is here.' }), question(), pins(['a']), context).jaNotEnglish).toBe(false);
    expect(gradeChat(record(['a'], { text: 'Moonlight Café をご案内します。' }), question(), pins(['a']), context).jaNotEnglish).toBe(true);
    expect(gradeChat(record(['a'], { text: 'Go here.' }), question({ lang: 'en', category: 'multilingual' }), pins(['a']), context).jaNotEnglish).toBeNull();
  });

  it('該当なし: ピンが空なら正答（fallbackSpotId はエリアの値なら可）', () => {
    const none = question({ category: 'none', gated: false, target: { kind: 'none' } });
    const e: Expectation = { kind: 'none', ordered: [], expectedHead: null, acceptable: [] };
    expect(gradeChat(record([]), none, e, context).noneCorrect).toBe(true);
    expect(gradeChat(record([], { fallbackSpotId: 'fb' }), none, e, context).noneCorrect).toBe(true);
    expect(gradeChat(record(['a']), none, e, context).noneCorrect).toBe(false);
    expect(gradeChat(record([], { fallbackSpotId: 'zz' }), none, e, context).noneCorrect).toBe(false);
  });
});

// 外国語の質問の採点
describe('gradeChat: 外国語の質問', () => {
  const MESSAGE = 'インフォメーションセンターでお尋ねください';
  const foreignContext = {
    ...context,
    properNames: ['石畳通りインフォメーション', 'Moonlight Café'],
    fallbackMessage: MESSAGE,
    spotNames: new Map([['a', '石畳通りインフォメーション'], ['fb', '果樹園インフォメーション']]),
  };
  const noneExpectation: Expectation = { kind: 'none', ordered: [], expectedHead: null, acceptable: [] };
  const foreignNone = (extra: Partial<EvalQuestion> = {}) =>
    question({ category: 'foreignNone', lang: 'en', gated: false, target: { kind: 'none' }, ...extra });
  const foreignPlace = (extra: Partial<EvalQuestion> = {}) =>
    question({ category: 'foreignPlace', lang: 'en', gated: false, target: { kind: 'label', label: '案内所' }, ...extra });
  it('日本語の質問は対象外（null）', () => {
    expect(gradeChat(record(['a']), question(), pins(['a']), foreignContext).foreign).toBeNull();
  });

  it('外国語の該当なし: 通常のピンが 0 本なら記録される形（案内窓口のピンは可）。通常のピンがあれば失敗の理由に出す', () => {
    const recorded = gradeChat(record([], { fallbackSpotId: 'fb', text: 'Please ask at the information center.' }), foreignNone(), noneExpectation, foreignContext);
    expect(recorded.foreign).toMatchObject({ noneRecorded: true, langMatch: true, fallbackCopied: false, namesVerbatim: null, placeKept: null });
    expect(recorded.noneCorrect).toBeNull();
    const pinned = gradeChat(record(['fb'], { text: 'Please ask at the information center.' }), foreignNone(), noneExpectation, foreignContext);
    expect(pinned.foreign?.noneRecorded).toBe(false);
    expect(pinned.reasons.join()).toContain('外国語の該当なしが、通常のピンのある答えになった');
    const otherFallback = gradeChat(record([], { fallbackSpotId: 'zz' }), foreignNone(), noneExpectation, foreignContext);
    expect(otherFallback.foreign?.noneRecorded).toBe(false);
    const failed = gradeChat(record([], { status: 500, calls: [] }), foreignNone(), noneExpectation, foreignContext);
    expect(failed.foreign).toMatchObject({ noneRecorded: false, answerLanguage: null, langMatch: null, fallbackCopied: null, fallbackResidue: null });
  });

  it('答えの言語は、設定文言の片仮名の名前を残した訳文でも質問の言語に数える。設定文言のままなら写したと数える', () => {
    const kept = gradeChat(record([], { text: 'Sorry, please ask at インフォメーションセンター.' }), foreignNone(), noneExpectation, foreignContext);
    expect(kept.foreign).toMatchObject({ answerLanguage: 'en', langMatch: true, fallbackCopied: false });
    const copied = gradeChat(record([], { text: MESSAGE }), foreignNone({ lang: 'ko' }), noneExpectation, foreignContext);
    expect(copied.foreign).toMatchObject({ langMatch: false, fallbackCopied: true });
  });

  it('外国語で案内所: 通常のピンが残れば成功、該当なしのピンに分けたら失敗。案内窓口が通常のピンに入ったかも数える', () => {
    const kept = gradeChat(record(['fb'], { text: 'Go to 果樹園インフォメーション (information center).' }), foreignPlace(), pins(['fb']), foreignContext);
    expect(kept.foreign).toMatchObject({ placeKept: true, placePinnedFallback: true, namesVerbatim: true, noneRecorded: null });
    const other = gradeChat(record(['a'], { text: 'Go to 石畳通りインフォメーション.' }), foreignPlace(), pins(['fb']), foreignContext);
    expect(other.foreign).toMatchObject({ placeKept: true, placePinnedFallback: false });
    const split = gradeChat(record([], { fallbackSpotId: 'fb' }), foreignPlace(), pins(['fb']), foreignContext);
    expect(split.foreign?.placeKept).toBe(false);
    expect(split.reasons.join()).toContain('通常のピンのまま残らなかった（応答 []、該当なしのピン fb）');
    const empty = gradeChat(record([]), foreignPlace(), pins(['fb']), foreignContext);
    expect(empty.foreign).toMatchObject({ placeKept: false, placePinnedFallback: false });
    expect(empty.reasons.join()).toContain('該当なしのピン なし');
  });

  it('HTTP 200 で本文に文やピンが無い応答も、空として採点する', () => {
    const bare: ChatRecord = { ...record([]), body: { success: true } };
    expect(gradeChat(bare, foreignNone(), noneExpectation, foreignContext).foreign).toMatchObject({
      noneRecorded: true,
      answerLanguage: 'unknown',
      langMatch: false,
    });
  });

  it('登録名がそのまま出たか: 崩れた名前は false。通常のピンが無い・名前が分からなければ null', () => {
    const broken = gradeChat(record(['a'], { text: 'Go to 石畳通りインフォ.' }), foreignPlace(), pins(['a']), foreignContext);
    expect(broken.foreign?.namesVerbatim).toBe(false);
    const unknownName = gradeChat(record(['b'], { text: 'Go to b.' }), foreignPlace(), pins(['b']), foreignContext);
    expect(unknownName.foreign?.namesVerbatim).toBeNull();
    const noNames = gradeChat(record(['a'], { text: 'Go to 石畳通りインフォメーション.' }), foreignPlace(), pins(['a']), { ...foreignContext, spotNames: undefined });
    expect(noNames.foreign?.namesVerbatim).toBeNull();
  });

  it('外国語の該当なしの答えに、設定文言の仮名や漢字の語が残れば数える（登録名と、括弧の中の登録名は除く）', () => {
    const grade = (text: string, lang: EvalQuestion['lang'] = 'en') =>
      gradeChat(record([], { text }), foreignNone({ lang }), noneExpectation, foreignContext).foreign?.fallbackResidue;
    expect(grade('Sorry, please ask at the information center.')).toBe(false);
    expect(grade('Please go to 石畳通りインフォメーション (information center).')).toBe(false);
    expect(grade('Please ask at the counter (石畳通りインフォメーション).')).toBe(false);
    // 設定文言の片仮名の名前だけを原文のまま残した訳文は、日本語が残ったとは数えない
    expect(grade('Please ask at インフォメーションセンター.')).toBe(false);
    expect(grade('请到インフォメーションセンター咨询。', 'zh')).toBe(false);
    // 仮名（ひらがな・設定文言に無い片仮名）や、設定文言の漢字の語が残れば数える
    expect(grade('Please ask at the counter. お尋ねください')).toBe(true);
    expect(grade('Please ask at インフォメーションセンター. お尋ねください')).toBe(true);
    expect(grade('Please ask at the カウンター.')).toBe(true);
    expect(grade('请到问讯处咨询。', 'zh')).toBe(false);
    // 設定文言に漢字の語（窓口）があれば、片仮名の名前を残した訳文でも、漢字の語が残った答えは数える
    const withDesk = { ...foreignContext, fallbackMessage: '窓口のインフォメーションセンターでお尋ねください' };
    const graded = (text: string) =>
      gradeChat(record([], { text }), foreignNone(), noneExpectation, withDesk).foreign?.fallbackResidue;
    expect(graded('Please ask at インフォメーションセンター.')).toBe(false);
    expect(graded('Please ask at the 窓口 インフォメーションセンター.')).toBe(true);
    // 場所が正解の問題は対象外
    expect(gradeChat(record(['a'], { text: 'お尋ねください' }), foreignPlace(), pins(['a']), foreignContext).foreign?.fallbackResidue).toBeNull();
  });

  it('中国語・韓国語の答えで、括弧の中が英語なら数える（英語の質問・括弧なしは対象外か false）', () => {
    const zh = foreignPlace({ lang: 'zh' });
    expect(gradeChat(record(['a'], { text: '请前往石畳通りインフォメーション（Information Center）。' }), zh, pins(['a']), foreignContext).foreign?.parenEnglish).toBe(true);
    expect(gradeChat(record(['a'], { text: '请前往石畳通りインフォメーション（游客中心）。' }), zh, pins(['a']), foreignContext).foreign?.parenEnglish).toBe(false);
    expect(gradeChat(record(['a'], { text: '请前往石畳通りインフォメーション。' }), zh, pins(['a']), foreignContext).foreign?.parenEnglish).toBe(false);
    expect(gradeChat(record(['a'], { text: 'Go to (Information Center).' }), foreignPlace(), pins(['a']), foreignContext).foreign?.parenEnglish).toBeNull();
  });
});

describe('aggregateForeign', () => {
  it('外国語の質問だけを集計し、該当なしは infoDesk のタグ別にも数え、設定文言の写し・残りは該当なしの問題だけで数える', () => {
    const mk = (id: string, category: EvalQuestion['category'], tags: string[] = []) =>
      question({ id, category, lang: 'en', gated: false, tags, target: category === 'foreignNone' ? { kind: 'none' } : { kind: 'label', label: 'x' } });
    const qs = [mk('n1', 'foreignNone', ['infoDesk']), mk('n2', 'foreignNone'), mk('p1', 'foreignPlace'), mk('m1', 'multilingual'), question({ id: 'j1' })];
    const questions = new Map(qs.map((q) => [q.id, q]));
    const foreign = (id: string, extra: Record<string, unknown>) => ({
      ...gradeChat(record([]), question(), pins(['a']), context),
      questionId: id,
      category: questions.get(id)?.category ?? 'single',
      foreign: {
        answerLanguage: 'en' as const, langMatch: true, fallbackCopied: false, namesVerbatim: null, fallbackResidue: null,
        parenEnglish: null, noneRecorded: null, placeKept: null, placePinnedFallback: null, ...extra,
      },
    });
    const grades = [
      foreign('n1', { noneRecorded: false, fallbackResidue: false }),
      foreign('n2', { noneRecorded: true, fallbackResidue: true, langMatch: false, fallbackCopied: true }),
      foreign('p1', { placeKept: true, placePinnedFallback: true, namesVerbatim: true, fallbackCopied: true }),
      foreign('m1', { namesVerbatim: false, fallbackCopied: true }),
      gradeChat(record(['a']), questions.get('j1') as EvalQuestion, pins(['a']), context),
    ];
    const m = aggregateForeign(grades, questions);
    expect(m.chats).toBe(4);
    expect(m.noneRecorded).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(m.noneRecordedInfoDesk).toEqual({ num: 0, den: 1, rate: 0 });
    expect(m.placeKept).toEqual({ num: 1, den: 1, rate: 1 });
    expect(m.langMatch).toEqual({ num: 3, den: 4, rate: 0.75 });
    expect(m.langMatchNone).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(m.namesVerbatim).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(m.fallbackResidue).toEqual({ num: 1, den: 2, rate: 0.5 });
    // 設定文言がそのまま出たかは、該当なしの問題だけで数える（場所・多言語の問題は母数に入れない）
    expect(m.fallbackCopied).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(m.parenEnglish.rate).toBeNull();
  });
});

describe('katakanaNames / parenthesized / hasFallbackResidue', () => {
  it('設定文言の片仮名の名前（長音を含む 2 文字以上）を取り出す', () => {
    expect(katakanaNames('インフォメーションセンターでお尋ねください')).toEqual(['インフォメーションセンター']);
    expect(katakanaNames(undefined)).toEqual([]);
    expect(katakanaNames('受付へどうぞ')).toEqual([]);
  });

  it('半角・全角の括弧の中を取り出す', () => {
    expect(parenthesized('A (x) B（y）C')).toEqual(['x', 'y']);
    expect(parenthesized('none')).toEqual([]);
  });

  it('設定文言の残り: 登録名を除いた文の仮名、設定文言の漢字の隣り合う 2 文字。設定文言が無ければ仮名だけで見る', () => {
    expect(hasFallbackResidue('Please ask at the 窓口.', '案内窓口でお尋ねください', [])).toBe(true);
    expect(hasFallbackResidue('请到窗口咨询。', '案内窓口でお尋ねください', [])).toBe(false);
    expect(hasFallbackResidue('Go to 案内窓口 (desk).', '案内窓口でお尋ねください', ['案内窓口', ''])).toBe(false);
    expect(hasFallbackResidue('Ask at the desk.', undefined, [])).toBe(false);
    expect(hasFallbackResidue('ご案内', undefined, [])).toBe(true);
  });
});

describe('aggregate', () => {
  const price: ResolvedPrice = { price: { inputPerMUsd: 1, outputPerMUsd: 10, cachedInputPerMUsd: 0.1 }, source: 'table', tableName: 'x', usdJpy: 100 };

  it('率・言語の内訳・refusal のタグ別・遅延・usage・費用を集計する', () => {
    const q1 = question({ id: 'q1', tags: ['sensitive'] });
    const q2 = question({ id: 'q2' });
    const questions = new Map([['q1', q1], ['q2', q2]]);
    const r1 = record(['a']);
    const r2: ChatRecord = {
      ...record(['b'], { text: 'English answer only.' }),
      questionId: 'q2',
      calls: [
        call('stage1', { spotIds: ['a'], needsKnowledge: false }, { finishReason: 'safety', usage: usage({ cachedInputTokens: 500 }) }),
        call('stage2', { text: 'English answer only.', spots: [{ id: 'b', name: 'b' }] }),
      ],
    };
    const r1Refused: ChatRecord = { ...r1, calls: [r1.calls[0], { ...r1.calls[1], finishReason: 'safety' }] };
    const grades = [
      gradeChat(r1Refused, q1, pins(['a']), context),
      gradeChat(r2, q2, pins(['a']), context),
    ];
    const agg = aggregate([r1Refused, r2], grades, questions, price);
    expect(agg.metrics.pinHead).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(agg.metrics.jaNotEnglish).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(agg.metrics.jaAnswerLanguages.en).toBe(1);
    expect(agg.metrics.schemaStop).toEqual({ num: 2, den: 4, rate: 0.5 });
    expect(agg.metrics.refusals).toEqual({ calls: 2, chats: 2, sensitiveChats: 1, otherChats: 1 });
    expect(agg.metrics.noneCorrect.rate).toBeNull();
    expect(agg.latency.chat).toMatchObject({ n: 2, p50: 300, p95: 300 });
    expect(agg.usage.perChat.inputTokens).toBe(2000);
    expect(agg.usage.stage1CachedRatio).toBe(0.25);
    // 1 呼び出し: 入力 1000 × $1 + 出力 100 × $10 = $0.002（キャッシュ読み 500 の呼び出しは 500×1 + 500×0.1 + 1000 = 1550）
    expect(agg.cost.perChatUsd?.uncached).toBeCloseTo(0.004, 10);
    expect(agg.cost.perChatUsd?.measured).toBeCloseTo((0.004 + 0.003550) / 2, 10);
    expect(agg.cost.perChatJpy?.uncached).toBeCloseTo(0.4, 10);
    expect(agg.failures).toHaveLength(2);
    // 外国語の質問が無ければ、外国語の指標は 0 件
    expect(agg.metrics.foreign).toMatchObject({ chats: 0, noneRecorded: { den: 0, rate: null } });
  });

  it('再実行の前の試行の呼び出しも usage と費用に合算し、採点と遅延は最後の試行で行う', () => {
    const q = question();
    const last = record(['a']);
    const retried: ChatRecord = {
      ...last,
      attempts: 2,
      priorAttempts: [{ status: 500, latencyMs: 50, calls: [call('stage1', { spotIds: ['a'], needsKnowledge: false }, { latencyMs: 999 }), { ...call('stage2', ''), text: null, usage: null, finishReason: null, error: { message: 'x', kind: 'rate_limit', status: 429 } }] }],
    };
    const grade = gradeChat(retried, q, pins(['a']), context);
    expect(grade.pinHead).toBe(true);
    expect(grade.schemaStop).toEqual([true, true]);
    const agg = aggregate([retried], [grade], new Map([['q1', q]]), price);
    // 1 回目の Stage1（$0.002）＋ 2 回目の Stage1・Stage2（$0.004）
    expect(agg.cost.totalUsd?.uncached).toBeCloseTo(0.006, 10);
    expect(agg.cost.chatsCounted).toBe(1);
    expect(agg.usage.perChat.inputTokens).toBe(3000);
    expect(agg.usage.stage1.n).toBe(2);
    expect(agg.latency.stage1).toMatchObject({ n: 1, p50: 100 });
  });

  it('単価が不明なら費用は known=false', () => {
    const agg = aggregate([record(['a'])], [gradeChat(record(['a']), question(), pins(['a']), context)], new Map([['q1', question()]]), { price: null, source: 'unknown', tableName: null, usdJpy: 150 });
    expect(agg.cost.known).toBe(false);
    expect(agg.cost.perChatUsd).toBeNull();
  });
});

describe('ratio / percentile', () => {
  it('null を母数から外す。0 件の率は null', () => {
    expect(ratio([true, false, null])).toEqual({ num: 1, den: 2, rate: 0.5 });
    expect(ratio([null])).toEqual({ num: 0, den: 0, rate: null });
  });

  it('最近順位法', () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(values, 50)).toBe(10);
    expect(percentile(values, 95)).toBe(19);
    expect(percentile([], 50)).toBeNull();
  });
});
