/**
 * 運用画面（/admin/operations）に出す「費用の目安の計算条件」の文言を、今のサーバーの設定から作る純粋な関数。
 *
 * 画面の部品（.tsx）は試験の対象外なので、表示の分岐はここに集めて試験する。
 * 費用が「-」になる条件は、チャット API の単価の読み取り（readTokenPrices）に合わせている:
 *   - 単価・為替のどれかが不正な値（数値でない・負）なら、見積もりを省く
 *   - 入力か出力の単価が未設定なら、見積もりを省く（為替は未設定でも既定値が入る）
 *   - キャッシュ読み・書きの単価は未設定でもよい（両方そろったときだけ、キャッシュ分を別単価にする）
 */
import { isInvalidEnvNumber, type InvalidEnvNumber, type OptionalEnvNumber } from '@/lib/env';

/**
 * 設定の読み取り元。env オブジェクトをそのまま渡せる形にしてある。
 * llmModel は未設定だと読むときに throw する（env 側の仕様）ので、読む側で受け止める。
 */
export interface CostAssumptionsSource {
  readonly llmModel: string;
  readonly llmPriceInputPerMUsd: OptionalEnvNumber;
  readonly llmPriceOutputPerMUsd: OptionalEnvNumber;
  readonly llmPriceCachedInputPerMUsd: OptionalEnvNumber;
  readonly llmPriceCacheWritePerMUsd: OptionalEnvNumber;
  readonly costEstimateUsdJpy: OptionalEnvNumber;
}

/** 表示の色分け。normal＝設定済み、muted＝未設定、error＝設定の値が不正。 */
export type CostAssumptionTone = 'normal' | 'muted' | 'error';

/** 定義リストの 1 行。 */
export interface CostAssumptionRow {
  label: string;
  value: string;
  tone: CostAssumptionTone;
}

/** 行の下に出す一文。 */
export interface CostAssumptionNotice {
  text: string;
  tone: 'muted' | 'error';
}

export interface CostAssumptionsDisplay {
  rows: CostAssumptionRow[];
  notices: CostAssumptionNotice[];
  /** 常に出す注記（目安であること、過去分は変わらないこと）。 */
  footnote: string;
}

/** 未設定のときの表示。 */
export const UNSET_LABEL = '未設定';

/** 常に出す注記。 */
export const COST_FOOTNOTE =
  '費用は目安で、請求額ではありません。過去の質問の費用は、その質問を受けた時点の単価と為替で計算した値です（設定を変えても、過去の分は変わりません）。';

/** 不正な値の理由の説明。 */
const INVALID_REASON_TEXT: Record<InvalidEnvNumber['reason'], string> = {
  not_a_number: '数として読めません',
  negative: 'マイナスの値です',
};

// 単価の表示。小数点以下は 2 桁以上にそろえ、細かい単価（0.0375 など）は 6 桁まで残す。
const USD_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

// 為替の表示。整数はそのまま、小数は 4 桁まで。
const JPY_RATE_FORMATTER = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 4 });

/** 1 つの数値の設定を、行の値と色に直す。 */
function describeNumber(
  value: OptionalEnvNumber,
  format: (n: number) => string
): { value: string; tone: CostAssumptionTone } {
  if (isInvalidEnvNumber(value)) {
    return { value: `設定の値に誤り（${INVALID_REASON_TEXT[value.reason]}）`, tone: 'error' };
  }
  if (value === undefined) return { value: UNSET_LABEL, tone: 'muted' };
  return { value: format(value), tone: 'normal' };
}

/** モデル名を読む。未設定で throw されたら「未設定」にする。 */
function readModel(source: CostAssumptionsSource): CostAssumptionRow {
  const label = '答えを作る AI のモデル';
  try {
    return { label, value: source.llmModel, tone: 'normal' };
  } catch {
    return { label, value: UNSET_LABEL, tone: 'muted' };
  }
}

/** 今の設定から、費用の目安の計算条件の表示を作る。 */
export function describeCostAssumptions(source: CostAssumptionsSource): CostAssumptionsDisplay {
  const input = source.llmPriceInputPerMUsd;
  const output = source.llmPriceOutputPerMUsd;
  const cachedInput = source.llmPriceCachedInputPerMUsd;
  const cacheWrite = source.llmPriceCacheWritePerMUsd;
  const usdJpy = source.costEstimateUsdJpy;

  const formatUsd = (n: number) => USD_FORMATTER.format(n);
  // [行の名前, 行の名前に付ける単位の説明, 値, 値の表示]。単位の説明は行の名前だけ（注記では使わない）。
  const priceRows: Array<[string, string, OptionalEnvNumber, (n: number) => string]> = [
    ['入力の単価', '（100 万トークンあたり）', input, formatUsd],
    ['出力の単価', '（100 万トークンあたり）', output, formatUsd],
    ['キャッシュ読みの単価', '（100 万トークンあたり）', cachedInput, formatUsd],
    ['キャッシュ書きの単価', '（100 万トークンあたり）', cacheWrite, formatUsd],
    ['為替', '（1 米ドルあたり）', usdJpy, (n) => `${JPY_RATE_FORMATTER.format(n)} 円`],
  ];
  const rows: CostAssumptionRow[] = [
    readModel(source),
    ...priceRows.map(([name, unit, value, format]) => ({
      label: `${name}${unit}`,
      ...describeNumber(value, format),
    })),
  ];

  // 不正な値。画面の行の名前に環境変数名を添えて示す（職員は行の名前で、開発者は変数名で追える）。
  // 1 つでもあれば、費用は出ない。
  const invalidNames = priceRows.flatMap(([name, , value]) =>
    isInvalidEnvNumber(value) ? [`${name}（${value.name}）`] : []
  );
  const notices: CostAssumptionNotice[] = [];
  if (invalidNames.length > 0) {
    notices.push({
      text: `設定の値に誤りがあるため、費用は「-」と表示されます（対象: ${invalidNames.join('、')}）。`,
      tone: 'error',
    });
  }
  // 入力か出力の単価が未設定なら、費用は出ない。
  if (input === undefined || output === undefined) {
    notices.push({ text: '単価が未設定のため、費用は「-」と表示されます。', tone: 'muted' });
  }
  // 見積もりができる状態で、キャッシュの単価がそろっていないときだけ、割引を入れない旨を出す。
  const canEstimate = invalidNames.length === 0 && input !== undefined && output !== undefined;
  if (canEstimate && (cachedInput === undefined || cacheWrite === undefined)) {
    notices.push({
      text: 'キャッシュ読み・書きの単価が両方そろっていないため、キャッシュの割引は計算に入れていません。',
      tone: 'muted',
    });
  }

  return { rows, notices, footnote: COST_FOOTNOTE };
}
