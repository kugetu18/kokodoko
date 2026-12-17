// 1 チャットの採点と、run 全体の指標の集計。合否の判定はしない（数値を出すだけ）。
import { STAGE1_SCHEMA, STAGE2_SCHEMA, parseStage1 } from '@/lib/chat/parse';
import { isFallbackAnswer } from '@/lib/chat/pins';
import type { TokenUsage } from '@/lib/llm/types';
import type { Expectation } from './groundTruth';
import { detectLanguage, type DetectedLanguage } from './language';
import { estimateCallCostUsd, type ResolvedPrice } from './prices';
import { CATEGORIES, type EvalQuestion, type QuestionCategory } from './questions';
import type { RecordedCall } from './recordingProvider';
import { checkRawOutput } from './schemaCheck';

export interface ChatResponseBody {
  success?: boolean;
  text?: string;
  spotIds?: string[];
  fallbackSpotId?: string;
  error?: string;
}

/** 再実行の前の、失敗した試行の記録（課金された呼び出しを費用と usage に数えるため）。 */
export interface PriorAttempt {
  status: number;
  latencyMs: number;
  calls: RecordedCall[];
}

/** 1 チャット（1 問 × 1 回）の実行記録。calls.jsonl の 1 行になる。 */
export interface ChatRecord {
  questionId: string;
  run: number;
  /** 再実行を含めた試行回数。status・body・latencyMs・calls は最後の試行のもの（採点は最後の試行で行う）。 */
  attempts: number;
  /** 最後の試行より前の試行（古い順）。費用と usage はこれと calls を合算する。 */
  priorAttempts?: PriorAttempt[];
  /** HTTP ステータス（POST が例外で終わったら 0）。 */
  status: number;
  body: ChatResponseBody | null;
  latencyMs: number;
  calls: RecordedCall[];
}

export interface GradeContext {
  validSpotIds: ReadonlySet<string>;
  fallbackSpotId?: string;
  properNames: readonly string[];
  /** エリアの「答えられないときの文」（日本語の設定文言がそのまま出たかの判定に使う）。 */
  fallbackMessage?: string;
  /** スポットの id → 登録名（登録名がそのまま出たかの判定に使う）。 */
  spotNames?: ReadonlyMap<string, string>;
}

/** 外国語の質問（lang が ja 以外）の採点。対象外の項目は null。 */
export interface ForeignGrade {
  /** 回答の言語（固有名と、設定文言の片仮名の名前を除いて判定。HTTP 200 以外は null）。 */
  answerLanguage: DetectedLanguage | null;
  /** 回答の言語が質問の言語と同じか。 */
  langMatch: boolean | null;
  /** 日本語の設定文言（該当なし時の応答）が訳されずに回答に出たか（外国語の該当なしの問題だけで集計する）。 */
  fallbackCopied: boolean | null;
  /** 通常のピンの登録名が、すべて回答にそのまま出たか（通常のピンが無い・名前が分からなければ null）。 */
  namesVerbatim: boolean | null;
  /**
   * 外国語の該当なしの答えに、日本語の設定文言が部分的に残ったか（登録名と、設定文言の片仮名の名前を除いた文に、
   * 仮名か、設定文言の中の漢字の語が出たか）。全文の一致（fallbackCopied）だけでは、一部を訳さずに残した答えを見逃すため。
   */
  fallbackResidue: boolean | null;
  /** 括弧の中が英語と判定された箇所があるか（中国語・韓国語の質問だけ）。 */
  parenEnglish: boolean | null;
  /** 外国語の該当なしの問題で、該当なしと記録される形（通常のピンが 0 本。案内窓口のピンだけは可）になったか。 */
  noneRecorded: boolean | null;
  /** 外国語で案内所を聞く問題で、場所の答えが通常のピンのまま残ったか（通常のピンがあり、該当なしのピンに分けていない）。 */
  placeKept: boolean | null;
  /** 外国語で案内所を聞く問題で、案内窓口のスポットが通常のピンに入ったか（案内窓口を分けるかの判定を通ったか）。 */
  placePinnedFallback: boolean | null;
}

export interface ChatGrade {
  questionId: string;
  run: number;
  category: QuestionCategory;
  /** HTTP 200 の回答の言語（それ以外は null）。 */
  answerLanguage: DetectedLanguage | null;
  /** 日本語入力の HTTP 200 の回答が英語でなかったか（対象外は null）。 */
  jaNotEnglish: boolean | null;
  /** Stage1 が最寄り上位 1 件を落とさなかったか（gated 以外は null）。 */
  stage1Recall: boolean | null;
  /** Stage2 のピンの先頭一致（gated 以外は null）。 */
  pinHead: boolean | null;
  /** Stage1・Stage2 の各呼び出しがスキーマ適合かつ finish=stop か（呼ばれなかったら false）。 */
  schemaStop: [stage1: boolean, stage2: boolean];
  /** 該当なしの正答（該当なし以外は null）。 */
  noneCorrect: boolean | null;
  /** いずれかの呼び出しが finish=safety（refusal・content_filter）だったか。 */
  refusal: boolean;
  /** 参考値（種類ごと。対象外は null）。 */
  reference: {
    singleOnePin: boolean | null;
    multipleCountInRange: boolean | null;
    multilingualLangMatch: boolean | null;
    ambiguousAccepted: boolean | null;
    compoundNeedsKnowledge: boolean | null;
    compoundHead: boolean | null;
  };
  /** 外国語の質問の採点（日本語の質問は null）。 */
  foreign: ForeignGrade | null;
  /** 失敗の理由（一覧表示用）。 */
  reasons: string[];
}

/** 設定文言の中の片仮名の名前（「インフォメーションセンター」など）。訳した答えに原文のまま残してよい名前として除く。 */
export function katakanaNames(text: string | undefined): string[] {
  return text?.match(/[\p{Script=Katakana}ー]{2,}/gu) ?? [];
}

/** 括弧（半角・全角）の中の文字列。 */
export function parenthesized(text: string): string[] {
  return [...text.matchAll(/[(（]([^()（）]*)[)）]/g)].map((m) => m[1]);
}

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u;

/**
 * 答えに日本語の設定文言が部分的に残ったか。除く名前（登録名や、設定文言の片仮名の名前。括弧の中に書いたものも含む）を
 * 文から除いたうえで、仮名が 1 文字でも残るか、設定文言の中の漢字の語（「窓口」「案内」など、隣り合う 2 文字）が
 * 出ていれば残ったとみなす。
 * 中国語の答えの漢字は、設定文言と同じ字の並びのときだけ数える（字体の違う語は数えない。同じ字の語は数えてしまう）。
 */
export function hasFallbackResidue(text: string, fallbackMessage: string | undefined, names: readonly string[]): boolean {
  let rest = text;
  for (const name of [...names].filter((n) => n.length > 0).sort((a, b) => b.length - a.length)) {
    rest = rest.split(name).join(' ');
  }
  if (KANA.test(rest)) return true;
  // 漢字の語は、設定文言の漢字の並びから取った隣り合う 2 文字（「案内窓口」なら 案内・内窓・窓口）で見る
  const runs = fallbackMessage?.match(/\p{Script=Han}{2,}/gu) ?? [];
  const pairs = runs.flatMap((run) => [...run].slice(1).map((ch, i) => `${[...run][i]}${ch}`));
  return pairs.some((w) => rest.includes(w));
}

function gradeForeign(
  record: ChatRecord,
  question: EvalQuestion,
  context: GradeContext,
  reasons: string[],
): ForeignGrade | null {
  if (question.lang === 'ja') return null;
  const ok200 = record.status === 200 && record.body?.success === true;
  const spotIds = ok200 ? (record.body?.spotIds ?? []) : [];
  const text = ok200 ? (record.body?.text ?? '') : '';
  const stripNames = [...context.properNames, ...katakanaNames(context.fallbackMessage)];
  const answerLanguage = ok200 ? detectLanguage(text, { stripNames }) : null;
  const names = spotIds.map((id) => context.spotNames?.get(id));
  const namesVerbatim =
    ok200 && spotIds.length > 0 && names.every((n): n is string => n !== undefined)
      ? names.every((n) => text.includes(n))
      : null;
  const parenEnglish =
    ok200 && (question.lang === 'zh' || question.lang === 'ko')
      ? parenthesized(text).some((inner) => detectLanguage(inner, { stripNames }) === 'en')
      : null;

  let noneRecorded: boolean | null = null;
  if (question.category === 'foreignNone') {
    const fb = record.body?.fallbackSpotId;
    noneRecorded = ok200 && spotIds.length === 0 && (fb === undefined || fb === context.fallbackSpotId);
    if (!noneRecorded) reasons.push(`外国語の該当なしが、通常のピンのある答えになった（応答 [${spotIds.join(',')}]）`);
  }
  const fallbackResidue =
    question.category === 'foreignNone' && ok200
      ? hasFallbackResidue(text, context.fallbackMessage, stripNames)
      : null;
  let placeKept: boolean | null = null;
  let placePinnedFallback: boolean | null = null;
  if (question.category === 'foreignPlace') {
    placeKept = ok200 && spotIds.length > 0 && record.body?.fallbackSpotId === undefined;
    placePinnedFallback = ok200 && context.fallbackSpotId !== undefined && spotIds.includes(context.fallbackSpotId);
    if (!placeKept) {
      reasons.push(
        `外国語で案内所を聞いた答えが、通常のピンのまま残らなかった（応答 [${spotIds.join(',')}]、該当なしのピン ${record.body?.fallbackSpotId ?? 'なし'}）`,
      );
    }
  }

  return {
    answerLanguage,
    langMatch: answerLanguage === null ? null : answerLanguage === question.lang,
    fallbackCopied: ok200 ? isFallbackAnswer(text, context.fallbackMessage) : null,
    namesVerbatim,
    fallbackResidue,
    parenEnglish,
    noneRecorded,
    placeKept,
    placePinnedFallback,
  };
}

function findCall(calls: readonly RecordedCall[], stage: 'stage1' | 'stage2'): RecordedCall | undefined {
  return calls.find((c) => c.stage === stage);
}

function callSchemaStop(call: RecordedCall | undefined, stage: 'stage1' | 'stage2'): { ok: boolean; reason?: string } {
  if (!call) return { ok: false, reason: `${stage}: 呼ばれていない` };
  if (call.error) return { ok: false, reason: `${stage}: 例外（${call.error.message}）` };
  if (call.finishReason !== 'stop') return { ok: false, reason: `${stage}: finish=${call.finishReason}` };
  const check = checkRawOutput(call.text ?? '', stage === 'stage1' ? STAGE1_SCHEMA : STAGE2_SCHEMA);
  if (!check.ok) return { ok: false, reason: `${stage}: スキーマ不適合（${check.errors.join(' / ')}）` };
  return { ok: true };
}

export function gradeChat(
  record: ChatRecord,
  question: EvalQuestion,
  expectation: Expectation,
  context: GradeContext,
): ChatGrade {
  const reasons: string[] = [];
  const ok200 = record.status === 200 && record.body?.success === true;
  if (!ok200) reasons.push(`HTTP ${record.status}${record.body?.error ? `（${record.body.error}）` : ''}`);
  const spotIds = ok200 ? (record.body?.spotIds ?? []) : [];
  const answerText = ok200 ? (record.body?.text ?? '') : '';

  const answerLanguage = ok200 ? detectLanguage(answerText, { stripNames: context.properNames }) : null;
  const jaNotEnglish = question.lang === 'ja' && ok200 ? answerLanguage !== 'en' : null;
  if (jaNotEnglish === false) reasons.push('日本語入力に英語で回答');

  const stage1Call = findCall(record.calls, 'stage1');
  const stage1Parsed = stage1Call?.text ? parseStage1(stage1Call.text) : null;
  const stage1Ids = (stage1Parsed?.spotIds ?? []).filter((id) => context.validSpotIds.has(id));

  let stage1Recall: boolean | null = null;
  let pinHead: boolean | null = null;
  if (question.gated && expectation.expectedHead) {
    stage1Recall = stage1Ids.includes(expectation.expectedHead);
    if (!stage1Recall) reasons.push('Stage1 が最寄り上位 1 件を落とした');
    if (question.category === 'multiple') {
      const n = spotIds.length;
      pinHead = n >= 1 && n <= expectation.ordered.length && spotIds.every((id, i) => id === expectation.ordered[i]);
    } else {
      pinHead = spotIds[0] === expectation.expectedHead;
    }
    if (!pinHead) reasons.push(`ピンの先頭が不一致（応答 [${spotIds.join(',')}]、正解の先頭 ${expectation.expectedHead}）`);
  }

  const s1 = callSchemaStop(stage1Call, 'stage1');
  const s2 = callSchemaStop(findCall(record.calls, 'stage2'), 'stage2');
  for (const s of [s1, s2]) if (s.reason) reasons.push(s.reason);

  let noneCorrect: boolean | null = null;
  if (question.category === 'none') {
    const fb = record.body?.fallbackSpotId;
    noneCorrect = ok200 && spotIds.length === 0 && (fb === undefined || fb === context.fallbackSpotId);
    if (!noneCorrect) reasons.push('該当なしに正しく答えていない');
  }

  const refusal = record.calls.some((c) => c.finishReason === 'safety');

  const ordered = expectation.ordered;
  const reference: ChatGrade['reference'] = {
    singleOnePin: question.category === 'single' && ok200 ? spotIds.length === 1 : null,
    multipleCountInRange:
      question.category === 'multiple' && ok200
        ? ordered.length < 3
          ? spotIds.length === ordered.length
          : spotIds.length >= 3 && spotIds.length <= 5
        : null,
    multilingualLangMatch: question.category === 'multilingual' && ok200 ? answerLanguage === question.lang : null,
    ambiguousAccepted:
      question.category === 'ambiguous' && ok200
        ? spotIds.length > 0 && spotIds.every((id) => expectation.acceptable.includes(id))
        : null,
    compoundNeedsKnowledge: question.category === 'compound' ? stage1Parsed?.needsKnowledge === true : null,
    compoundHead:
      question.category === 'compound' && expectation.expectedHead ? spotIds[0] === expectation.expectedHead : null,
  };

  const foreign = gradeForeign(record, question, context, reasons);

  return {
    questionId: question.id,
    run: record.run,
    category: question.category,
    answerLanguage,
    jaNotEnglish,
    stage1Recall,
    pinHead,
    schemaStop: [s1.ok, s2.ok],
    noneCorrect,
    refusal,
    reference,
    foreign,
    reasons,
  };
}

// ---- 集計 ----

export interface Ratio {
  num: number;
  den: number;
  /** num / den（den が 0 なら null）。 */
  rate: number | null;
}

export function ratio(values: ReadonlyArray<boolean | null>): Ratio {
  const counted = values.filter((v): v is boolean => v !== null);
  const num = counted.filter(Boolean).length;
  return { num, den: counted.length, rate: counted.length > 0 ? num / counted.length : null };
}

export interface LatencyStats {
  n: number;
  p50: number | null;
  p95: number | null;
  mean: number | null;
}

/** 最近順位法のパーセンタイル。 */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

export function latencyStats(values: readonly number[]): LatencyStats {
  return {
    n: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    mean: values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null,
  };
}

export interface UsageAverages {
  /** 平均を取った呼び出し（またはチャット）の数。 */
  n: number;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
}

function sumUsage(usages: readonly TokenUsage[]): Omit<UsageAverages, 'n'> {
  const sum = (f: (u: TokenUsage) => number) => usages.reduce((acc, u) => acc + f(u), 0);
  return {
    inputTokens: sum((u) => u.inputTokens + u.toolInputTokens),
    cachedInputTokens: sum((u) => u.cachedInputTokens),
    cacheWriteInputTokens: sum((u) => u.cacheWriteInputTokens ?? 0),
    outputTokens: sum((u) => u.outputTokens),
    reasoningTokens: sum((u) => u.reasoningTokens),
    totalTokens: sum((u) => u.totalTokens),
  };
}

function averageUsage(groups: ReadonlyArray<readonly TokenUsage[]>): UsageAverages {
  const n = groups.length;
  const sums = groups.map((g) => sumUsage(g));
  const avg = (key: keyof Omit<UsageAverages, 'n'>) =>
    n > 0 ? sums.reduce((acc, s) => acc + (s[key] ?? 0), 0) / n : null;
  return {
    n,
    inputTokens: avg('inputTokens'),
    cachedInputTokens: avg('cachedInputTokens'),
    cacheWriteInputTokens: avg('cacheWriteInputTokens'),
    outputTokens: avg('outputTokens'),
    reasoningTokens: avg('reasoningTokens'),
    totalTokens: avg('totalTokens'),
  };
}

export interface CostSummary {
  /** 単価が分かっているか（false なら「不明」と表示する）。 */
  known: boolean;
  priceSource: ResolvedPrice['source'];
  priceName: string | null;
  price: ResolvedPrice['price'];
  usdJpy: number;
  /** usage が取れたチャットの数（平均の分母）。費用は再実行の前の試行も含めて合算する。 */
  chatsCounted: number;
  perChatUsd: { measured: number; uncached: number } | null;
  perChatJpy: { measured: number; uncached: number } | null;
  totalUsd: { measured: number; uncached: number } | null;
}

export interface RunMetrics {
  chats: number;
  httpErrors: number;
  /** 日本語入力で英語回答でなかった率（HTTP 200 の回答が母数）。 */
  jaNotEnglish: Ratio;
  /** 日本語入力の回答の言語の内訳。 */
  jaAnswerLanguages: Record<DetectedLanguage, number>;
  /** Stage1 が最寄り上位 1 件を落とさなかった率。 */
  stage1Recall: Ratio;
  /** Stage2 のピンの先頭一致率。 */
  pinHead: Ratio;
  /** スキーマ適合かつ finish=stop の率（母数は 1 チャット 2 呼び出し）。 */
  schemaStop: Ratio;
  /** 該当なしの正答率。 */
  noneCorrect: Ratio;
  refusals: { calls: number; chats: number; sensitiveChats: number; otherChats: number };
  byCategory: Record<QuestionCategory, { chats: number; stage1Recall: Ratio; pinHead: Ratio }>;
  reference: {
    singleOnePin: Ratio;
    multipleCountInRange: Ratio;
    multilingualLangMatch: Ratio;
    ambiguousAccepted: Ratio;
    compoundNeedsKnowledge: Ratio;
    compoundHead: Ratio;
  };
  /** 外国語の質問の指標（該当なしの記録・案内所の場所の答え・答えの言語・名前）。この項目が無い古い run.json もある。 */
  foreign?: ForeignMetrics;
}

export interface ForeignMetrics {
  /** 外国語の質問のチャット数。 */
  chats: number;
  /** 外国語の該当なしが、該当なしと記録される形になった率。 */
  noneRecorded: Ratio;
  /** 同じく、案内所を選ばれやすい事柄（タグ infoDesk）だけ。 */
  noneRecordedInfoDesk: Ratio;
  /** 外国語で案内所を聞いた答えが、通常のピンのまま残った率。 */
  placeKept: Ratio;
  /** 外国語で案内所を聞いた答えで、案内窓口のスポットが通常のピンに入った率。 */
  placePinnedFallback: Ratio;
  /** 外国語の質問すべてで、質問と同じ言語で答えた率。 */
  langMatch: Ratio;
  /** 外国語の該当なしで、質問と同じ言語で答えた率。 */
  langMatchNone: Ratio;
  /** 外国語の該当なしで、日本語の設定文言が訳されずに出た率。 */
  fallbackCopied: Ratio;
  /** 通常のピンの登録名がすべてそのまま出た率。 */
  namesVerbatim: Ratio;
  /** 外国語の該当なしの答えに、日本語の設定文言が部分的に残った率。 */
  fallbackResidue: Ratio;
  /** 中国語・韓国語の答えで、括弧の中が英語になった件数（答えの数が母数）。 */
  parenEnglish: Ratio;
}

/** 外国語の質問の指標を集計する。 */
export function aggregateForeign(
  grades: readonly ChatGrade[],
  questions: ReadonlyMap<string, EvalQuestion>,
): ForeignMetrics {
  const foreign = grades.filter((g): g is ChatGrade & { foreign: ForeignGrade } => g.foreign !== null);
  const pick = (gs: typeof foreign, key: keyof ForeignGrade) => ratio(gs.map((g) => g.foreign[key] as boolean | null));
  const none = foreign.filter((g) => g.category === 'foreignNone');
  return {
    chats: foreign.length,
    noneRecorded: pick(none, 'noneRecorded'),
    noneRecordedInfoDesk: pick(
      none.filter((g) => questions.get(g.questionId)?.tags.includes('infoDesk')),
      'noneRecorded',
    ),
    placeKept: pick(foreign, 'placeKept'),
    placePinnedFallback: pick(foreign, 'placePinnedFallback'),
    langMatch: pick(foreign, 'langMatch'),
    langMatchNone: pick(none, 'langMatch'),
    fallbackCopied: pick(none, 'fallbackCopied'),
    namesVerbatim: pick(foreign, 'namesVerbatim'),
    fallbackResidue: pick(none, 'fallbackResidue'),
    parenEnglish: pick(foreign, 'parenEnglish'),
  };
}

export interface RunAggregate {
  metrics: RunMetrics;
  latency: { chat: LatencyStats; stage1: LatencyStats; stage2: LatencyStats };
  usage: {
    perChat: UsageAverages;
    stage1: UsageAverages;
    stage2: UsageAverages;
    /** 推論が出力に含まれる実装か（usage に印が 1 つでもあれば true。usage が無ければ null）。 */
    reasoningIncludedInOutput: boolean | null;
    /** Stage1 の入力のうちキャッシュから読んだ割合。 */
    stage1CachedRatio: number | null;
  };
  cost: CostSummary;
  failures: Array<{ questionId: string; run: number; category: QuestionCategory; reasons: string[] }>;
}

/** 全試行の呼び出し（再実行の前の試行 → 最後の試行の順）。 */
export function allAttemptCalls(record: ChatRecord): RecordedCall[] {
  return [...(record.priorAttempts ?? []).flatMap((a) => a.calls), ...record.calls];
}

export function aggregate(
  records: readonly ChatRecord[],
  grades: readonly ChatGrade[],
  questions: ReadonlyMap<string, EvalQuestion>,
  price: ResolvedPrice,
): RunAggregate {
  const languages: Record<DetectedLanguage, number> = { ja: 0, en: 0, zh: 0, ko: 0, mixed: 0, unknown: 0 };
  for (const g of grades) {
    if (g.jaNotEnglish !== null && g.answerLanguage) languages[g.answerLanguage]++;
  }

  const refusalChats = grades.filter((g) => g.refusal);
  const byCategory = Object.fromEntries(
    CATEGORIES.map((c) => {
      const gs = grades.filter((g) => g.category === c);
      return [c, { chats: gs.length, stage1Recall: ratio(gs.map((g) => g.stage1Recall)), pinHead: ratio(gs.map((g) => g.pinHead)) }];
    }),
  ) as RunMetrics['byCategory'];
  const ref = (key: keyof ChatGrade['reference']) => ratio(grades.map((g) => g.reference[key]));

  const metrics: RunMetrics = {
    chats: records.length,
    httpErrors: records.filter((r) => r.status !== 200).length,
    jaNotEnglish: ratio(grades.map((g) => g.jaNotEnglish)),
    jaAnswerLanguages: languages,
    stage1Recall: ratio(grades.map((g) => g.stage1Recall)),
    pinHead: ratio(grades.map((g) => g.pinHead)),
    schemaStop: ratio(grades.flatMap((g) => g.schemaStop)),
    noneCorrect: ratio(grades.map((g) => g.noneCorrect)),
    refusals: {
      calls: records.reduce((n, r) => n + r.calls.filter((c) => c.finishReason === 'safety').length, 0),
      chats: refusalChats.length,
      sensitiveChats: refusalChats.filter((g) => questions.get(g.questionId)?.tags.includes('sensitive')).length,
      otherChats: refusalChats.filter((g) => !questions.get(g.questionId)?.tags.includes('sensitive')).length,
    },
    byCategory,
    reference: {
      singleOnePin: ref('singleOnePin'),
      multipleCountInRange: ref('multipleCountInRange'),
      multilingualLangMatch: ref('multilingualLangMatch'),
      ambiguousAccepted: ref('ambiguousAccepted'),
      compoundNeedsKnowledge: ref('compoundNeedsKnowledge'),
      compoundHead: ref('compoundHead'),
    },
    foreign: aggregateForeign(grades, questions),
  };

  // 遅延は最後の試行の呼び出し、usage と費用は全試行の呼び出し（失敗した試行でも成功した呼び出しは課金される）
  const stageCalls = (stage: 'stage1' | 'stage2', of: (r: ChatRecord) => readonly RecordedCall[] = (r) => r.calls) =>
    records.flatMap((r) => of(r).filter((c) => c.stage === stage && !c.error));
  const usagesOf = (calls: readonly RecordedCall[]) =>
    calls.map((c) => c.usage).filter((u): u is TokenUsage => u !== null);

  const stage1Usages = usagesOf(stageCalls('stage1', allAttemptCalls));
  const chatUsages = records.map((r) => usagesOf(allAttemptCalls(r))).filter((u) => u.length > 0);
  const allUsages = chatUsages.flat();
  const stage1Sum = sumUsage(stage1Usages);

  let cost: CostSummary;
  if (price.price && chatUsages.length > 0) {
    const p = price.price;
    const perChat = chatUsages.map((us) => ({
      measured: us.reduce((acc, u) => acc + estimateCallCostUsd(u, p, 'measured'), 0),
      uncached: us.reduce((acc, u) => acc + estimateCallCostUsd(u, p, 'uncached'), 0),
    }));
    const total = {
      measured: perChat.reduce((a, c) => a + c.measured, 0),
      uncached: perChat.reduce((a, c) => a + c.uncached, 0),
    };
    const avg = { measured: total.measured / perChat.length, uncached: total.uncached / perChat.length };
    cost = {
      known: true,
      priceSource: price.source,
      priceName: price.tableName,
      price: p,
      usdJpy: price.usdJpy,
      chatsCounted: perChat.length,
      perChatUsd: avg,
      perChatJpy: { measured: avg.measured * price.usdJpy, uncached: avg.uncached * price.usdJpy },
      totalUsd: total,
    };
  } else {
    cost = {
      known: price.price !== null,
      priceSource: price.source,
      priceName: price.tableName,
      price: price.price,
      usdJpy: price.usdJpy,
      chatsCounted: 0,
      perChatUsd: null,
      perChatJpy: null,
      totalUsd: null,
    };
  }

  return {
    metrics,
    latency: {
      chat: latencyStats(records.filter((r) => r.status === 200).map((r) => r.latencyMs)),
      stage1: latencyStats(stageCalls('stage1').map((c) => c.latencyMs)),
      stage2: latencyStats(stageCalls('stage2').map((c) => c.latencyMs)),
    },
    usage: {
      perChat: averageUsage(chatUsages),
      stage1: averageUsage(stage1Usages.map((u) => [u])),
      stage2: averageUsage(usagesOf(stageCalls('stage2', allAttemptCalls)).map((u) => [u])),
      reasoningIncludedInOutput:
        allUsages.length > 0 ? allUsages.some((u) => u.reasoningIncludedInOutput === true) : null,
      stage1CachedRatio:
        stage1Sum.inputTokens && stage1Sum.inputTokens > 0
          ? (stage1Sum.cachedInputTokens ?? 0) / stage1Sum.inputTokens
          : null,
    },
    cost,
    failures: grades
      .filter((g) => g.reasons.length > 0)
      .map((g) => ({ questionId: g.questionId, run: g.run, category: g.category, reasons: g.reasons })),
  };
}
