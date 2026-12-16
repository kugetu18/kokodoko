import { describe, expect, it } from 'vitest';
import type { InvalidEnvNumber } from '@/lib/env';
import {
  COST_FOOTNOTE,
  UNSET_LABEL,
  describeCostAssumptions,
  type CostAssumptionsSource,
} from './costAssumptions';

// 全部そろった設定（本番に入れる予定の値）。
const FULL: CostAssumptionsSource = {
  llmModel: 'test-model',
  llmPriceInputPerMUsd: 0.3,
  llmPriceOutputPerMUsd: 2.5,
  llmPriceCachedInputPerMUsd: 0.03,
  llmPriceCacheWritePerMUsd: 0.3,
  costEstimateUsdJpy: 160,
};

/** 不正な値の読み取り結果を作る。 */
const invalid = (name: string, reason: InvalidEnvNumber['reason'] = 'not_a_number'): InvalidEnvNumber => ({
  invalid: true,
  name,
  raw: 'x',
  reason,
});

/** 行を「ラベル → 値」の表にする。 */
const valuesOf = (source: CostAssumptionsSource) =>
  Object.fromEntries(describeCostAssumptions(source).rows.map((r) => [r.label, r.value]));

describe('describeCostAssumptions', () => {
  it('設定済みなら、モデル名・4 つの単価・為替を読みやすい形で出し、一文は出さない', () => {
    const display = describeCostAssumptions(FULL);
    expect(display.rows).toEqual([
      { label: '答えを作る AI のモデル', value: 'test-model', tone: 'normal' },
      { label: '入力の単価（100 万トークンあたり）', value: '$0.30', tone: 'normal' },
      { label: '出力の単価（100 万トークンあたり）', value: '$2.50', tone: 'normal' },
      { label: 'キャッシュ読みの単価（100 万トークンあたり）', value: '$0.03', tone: 'normal' },
      { label: 'キャッシュ書きの単価（100 万トークンあたり）', value: '$0.30', tone: 'normal' },
      { label: '為替（1 米ドルあたり）', value: '160 円', tone: 'normal' },
    ]);
    expect(display.notices).toEqual([]);
    expect(display.footnote).toBe(COST_FOOTNOTE);
  });

  it('細かい単価と小数の為替は桁を残し、0 も出す', () => {
    const values = valuesOf({
      ...FULL,
      llmPriceInputPerMUsd: 0.0375,
      llmPriceOutputPerMUsd: 0,
      costEstimateUsdJpy: 150.5,
    });
    expect(values['入力の単価（100 万トークンあたり）']).toBe('$0.0375');
    expect(values['出力の単価（100 万トークンあたり）']).toBe('$0.00');
    expect(values['為替（1 米ドルあたり）']).toBe('150.5 円');
  });

  it('入力・出力は設定済みでキャッシュの単価が片方だけ未設定なら、その行を「未設定」にして、割引を入れない旨を出す', () => {
    const display = describeCostAssumptions({ ...FULL, llmPriceCacheWritePerMUsd: undefined });
    const values = valuesOf({ ...FULL, llmPriceCacheWritePerMUsd: undefined });
    expect(values['キャッシュ書きの単価（100 万トークンあたり）']).toBe(UNSET_LABEL);
    expect(display.rows.find((r) => r.value === UNSET_LABEL)?.tone).toBe('muted');
    expect(display.notices).toEqual([
      {
        text: 'キャッシュ読み・書きの単価が両方そろっていないため、キャッシュの割引は計算に入れていません。',
        tone: 'muted',
      },
    ]);
    // 読みの側が未設定でも同じ。
    expect(describeCostAssumptions({ ...FULL, llmPriceCachedInputPerMUsd: undefined }).notices).toHaveLength(1);
  });

  it('入力か出力の単価が未設定なら、費用が「-」になる旨を出す（為替は既定値が入るので出る）', () => {
    for (const missing of ['llmPriceInputPerMUsd', 'llmPriceOutputPerMUsd'] as const) {
      const display = describeCostAssumptions({ ...FULL, [missing]: undefined });
      expect(display.notices).toEqual([
        { text: '単価が未設定のため、費用は「-」と表示されます。', tone: 'muted' },
      ]);
    }
  });

  it('全部未設定（為替は既定の 150）なら、単価はすべて「未設定」で、一文は 1 つだけ', () => {
    const display = describeCostAssumptions({
      get llmModel(): string {
        throw new Error('LLM_MODEL が未設定です。');
      },
      llmPriceInputPerMUsd: undefined,
      llmPriceOutputPerMUsd: undefined,
      llmPriceCachedInputPerMUsd: undefined,
      llmPriceCacheWritePerMUsd: undefined,
      costEstimateUsdJpy: 150,
    });
    expect(display.rows.map((r) => [r.value, r.tone])).toEqual([
      [UNSET_LABEL, 'muted'],
      [UNSET_LABEL, 'muted'],
      [UNSET_LABEL, 'muted'],
      [UNSET_LABEL, 'muted'],
      [UNSET_LABEL, 'muted'],
      ['150 円', 'normal'],
    ]);
    expect(display.notices).toEqual([
      { text: '単価が未設定のため、費用は「-」と表示されます。', tone: 'muted' },
    ]);
  });

  it('値が不正な行は理由つきで赤く示し、費用が「-」になる旨に行の名前と変数名を出す', () => {
    const display = describeCostAssumptions({
      ...FULL,
      llmPriceInputPerMUsd: invalid('LLM_PRICE_INPUT_PER_M_USD'),
      costEstimateUsdJpy: invalid('COST_ESTIMATE_USD_JPY', 'negative'),
    });
    expect(display.rows[1]).toEqual({
      label: '入力の単価（100 万トークンあたり）',
      value: '設定の値に誤り（数として読めません）',
      tone: 'error',
    });
    expect(display.rows[5]).toEqual({
      label: '為替（1 米ドルあたり）',
      value: '設定の値に誤り（マイナスの値です）',
      tone: 'error',
    });
    // 不正があるときは、キャッシュの注記は出さない（費用自体が出ないため）。
    expect(display.notices).toEqual([
      {
        text: '設定の値に誤りがあるため、費用は「-」と表示されます（対象: 入力の単価（LLM_PRICE_INPUT_PER_M_USD）、為替（COST_ESTIMATE_USD_JPY））。',
        tone: 'error',
      },
    ]);
  });

  it('キャッシュの単価だけが不正でも、費用は「-」になる旨を出す（チャット API が見積もりを省く条件と同じ）', () => {
    const display = describeCostAssumptions({
      ...FULL,
      llmPriceCachedInputPerMUsd: invalid('LLM_PRICE_CACHED_INPUT_PER_M_USD'),
    });
    expect(display.notices.map((n) => n.tone)).toEqual(['error']);
  });

  it('不正と未設定が重なったら、両方の一文を出す', () => {
    const display = describeCostAssumptions({
      ...FULL,
      llmPriceInputPerMUsd: undefined,
      llmPriceCacheWritePerMUsd: invalid('LLM_PRICE_CACHE_WRITE_PER_M_USD'),
    });
    expect(display.notices.map((n) => n.tone)).toEqual(['error', 'muted']);
  });
});
