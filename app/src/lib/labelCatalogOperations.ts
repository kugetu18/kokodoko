/**
 * 管理画面で足した定番のラベルの、読み取りと、足す・直す・消すの操作。管理画面と管理用の API から呼ぶ。
 *
 * 決まり（同じ語・上限・崩れた項目など）は lib/labelCatalog.ts が持ち、ここでは保存先につなぐだけにする。
 * 保存先は呼び出し側が `getRepositories().labelCatalog` で渡す（本番用・テスト用の実装を直接 import させないため）。
 * 現在時刻 now（ミリ秒）も呼び出し側が 1 回だけ取って渡す。
 *
 * どの操作も、読み書きに失敗したときは例外をそのまま投げる。
 */
import type { LabelCatalogRepository } from '@/lib/data/types';
import { generateId } from '@/lib/id';
import {
  addLabel,
  countAddedLabels,
  parseLabelItemsForDisplay,
  parseLabelItemsForWrite,
  removeLabel,
  updateLabel,
  type AddedLabel,
  type InvalidLabelItem,
  type LabelItemsChange,
  type LabelItemsForWrite,
  type LabelPatch,
  type LabelRejection,
  type NewLabel,
} from '@/lib/labelCatalog';
import { logger } from '@/lib/logger';

/** 書き込みのための読み取りが失敗したときの結果。 */
type BrokenLabelItems = Extract<LabelItemsForWrite, { ok: false }>;

/** 保存されている一覧が崩れていて使えない理由。items_not_array＝一覧が配列でない、invalid_item＝崩れた項目がある。 */
export type BrokenLabelCatalogReason = BrokenLabelItems['reason'];

/**
 * 保存されている一覧が崩れているために止めたときの例外。書き込みの操作では、何も書いていない。
 * message は、保存先の画面で崩れた所を探すためのログ用の文言（管理者への応答には使わない）。
 */
export class BrokenLabelCatalogError extends Error {
  constructor(
    readonly reason: BrokenLabelCatalogReason,
    invalidItems: readonly InvalidLabelItem[] = [],
  ) {
    const places = invalidItems.map(({ index, problem }) => `items[${index}]: ${problem}`).join(', ');
    super(`label catalog is broken: ${reason}${places ? ` (${places})` : ''}`);
    this.name = 'BrokenLabelCatalogError';
  }
}

// ---- 表示のための読み取り ----

/** 表示のために読んだ結果。どれも素の値なので、サーバーの画面からブラウザの部品へそのまま渡せる。 */
export interface AddedLabelsView {
  /** 読めたラベル（足した順）。文書が無ければ空。 */
  items: AddedLabel[];
  /** 読み飛ばした、形の崩れた項目。1 個でもある間は、足す・直す・消すのどれも失敗する。 */
  invalidItems: InvalidLabelItem[];
}

/**
 * 足したラベルを表示のために読む（読み取り 1 回）。形の崩れた項目は読み飛ばし、1 個ごとに警告のログを出す。
 * 保存先の読み取りの失敗と、一覧が配列でないとき（BrokenLabelCatalogError）は例外を投げる。
 * 0 個と取り違えないように、呼び出し側は「読めなかった」として扱い、失敗のログもそこで出す。
 */
export async function readAddedLabels(repo: LabelCatalogRepository): Promise<AddedLabelsView> {
  const parsed = parseLabelItemsForDisplay(await repo.get());
  if (!parsed.ok) throw new BrokenLabelCatalogError(parsed.reason);
  const { items, invalidItems } = parsed;
  for (const { index, id, problem } of invalidItems) {
    await logger.warn({ event: 'admin.label_catalog.invalid_item', index, labelId: id ?? null, problem });
  }
  return { items, invalidItems };
}

// ---- 足す・直す・消す ----

/** 操作の結果。label は足した・直した・消した 1 個。addedCount は操作後の個数（上限と比べる数え方。コードに入った分は数えない）。 */
export type LabelCatalogResult = { ok: true; label: AddedLabel; addedCount: number } | LabelRejection;

/**
 * トランザクション 1 回で「読む → 変える → 書く」を行う。
 * change と、保存先に渡す関数は、競合のたびに呼び直されるので純粋に保つ（番号と時刻は外で決めた値だけを使う）。
 * 崩れた項目があるとき・change が断ったときは、何も書かない。
 */
async function changeItems(
  repo: LabelCatalogRepository,
  now: number,
  change: (items: readonly AddedLabel[]) => LabelItemsChange,
): Promise<LabelCatalogResult> {
  const outcome = await repo.transact<LabelCatalogResult | BrokenLabelItems>((current) => {
    const stored = parseLabelItemsForWrite(current);
    if (!stored.ok) return { result: stored };
    const changed = change(stored.items);
    if (!changed.ok) return { result: changed };
    const { items, label } = changed;
    return { write: { items, updatedAt: now }, result: { ok: true, label, addedCount: countAddedLabels(items) } };
  });

  // 崩れていたことは、トランザクションを終えてから例外にする（中で投げると、保存先の失敗と混ざるため）。
  if (!outcome.ok && outcome.reason === 'items_not_array') throw new BrokenLabelCatalogError(outcome.reason);
  if (!outcome.ok && outcome.reason === 'invalid_item') {
    throw new BrokenLabelCatalogError(outcome.reason, outcome.invalidItems);
  }
  return outcome;
}

/** 確かめ済みのラベルを足す。番号は、やり直しのたびに変わらないよう、トランザクションの前に 1 回だけ決める。 */
export function addCatalogLabel(repo: LabelCatalogRepository, label: NewLabel, now: number): Promise<LabelCatalogResult> {
  const added: AddedLabel = { ...label, id: generateId('label'), createdAt: now };
  return changeItems(repo, now, (items) => addLabel(items, added));
}

/** 確かめ済みの内容で 1 個を直す。その番号の項目が無ければ not_found で断る。 */
export function updateCatalogLabel(
  repo: LabelCatalogRepository,
  labelId: string,
  patch: LabelPatch,
  now: number,
): Promise<LabelCatalogResult> {
  return changeItems(repo, now, (items) => updateLabel(items, labelId, patch));
}

/** 1 個を消す。コードに入った分も消せる。その番号の項目が無ければ not_found で断る。 */
export function removeCatalogLabel(
  repo: LabelCatalogRepository,
  labelId: string,
  now: number,
): Promise<LabelCatalogResult> {
  return changeItems(repo, now, (items) => removeLabel(items, labelId));
}
