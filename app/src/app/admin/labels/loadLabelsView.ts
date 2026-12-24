/**
 * 定番のラベルの画面（/admin/labels）が、出すデータを読むための関数。
 *
 * 画面（page.tsx）は網羅の計測の対象外なので、読めなかったときの扱いをここに置いて試験する。
 * 足した分とスポットは別々に失敗を受け、どちらを読めなくても画面は出す。
 */
import { getRepositories } from '@/lib/data';
import { countAddedLabels, labelKey, mergeLabelCatalog, type AddedLabel } from '@/lib/labelCatalog';
import { readAddedLabels } from '@/lib/labelCatalogOperations';
import { countSpotsByLabelKey } from '@/lib/labelUsage';
import { logger } from '@/lib/logger';

/** 管理画面で足したラベル 1 個ぶんの、画面に出す内容。素の値だけなので、ブラウザの部品へそのまま渡せる。 */
export interface AddedLabelEntry {
  label: AddedLabel;
  /** 付いているスポットの数。スポットを読めなかったときは null（0 か所と取り違えないようにする）。 */
  spotCount: number | null;
  /** この 1 個を消しても、同じ語が定番に残るか。残るなら、スポットのラベルに「自由」の印は付かない。 */
  staysInCatalog: boolean;
}

export interface LabelsView {
  /** 足した分を読めなかったか。true のとき、下の 3 つの一覧は空で、足す・直す・消すはさせない。 */
  catalogFailed: boolean;
  /** 形が崩れていて読み飛ばした項目の数。1 個でもある間は、保存する側がどの変更も断る。 */
  invalidCount: number;
  /** 上限と比べる個数（コードに入った分は数えない）。 */
  addedCount: number;
  /** 付いているスポットの数を読めなかったか。 */
  spotCountsFailed: boolean;
  /** 定番として使っている分。 */
  added: AddedLabelEntry[];
  /** 先に足した別の 1 個と同じ語の分。 */
  duplicated: AddedLabelEntry[];
  /** 足した後に、コードの定番にも同じ語が入った分。 */
  inCode: AddedLabelEntry[];
}

/** 読めなければ、error のログを出して null を返す。 */
async function readOrNull<T>(event: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (e) {
    await logger.error({ event, error: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/** 画面に出すデータを読む（足した分の文書 1 つと、全エリアのスポット）。失敗しても例外は投げない。 */
export async function loadLabelsView(): Promise<LabelsView> {
  const [stored, spots] = await Promise.all([
    readOrNull('admin.label_catalog.read_failed', () => readAddedLabels(getRepositories().labelCatalog)),
    readOrNull('admin.label_catalog.spots_read_failed', () => getRepositories().spots.list()),
  ]);

  const items = stored?.items ?? [];
  const { added, duplicated, inCode } = mergeLabelCatalog(items);
  const spotCounts = spots && countSpotsByLabelKey(spots);
  // 定番として使っている分を消したとき、同じ語の別の 1 個があれば、それが代わりに定番になる。
  const duplicatedKeys = new Set(duplicated.map(({ value }) => labelKey(value)));
  const toEntry = (label: AddedLabel, staysInCatalog: boolean): AddedLabelEntry => ({
    label,
    spotCount: spotCounts && (spotCounts.get(labelKey(label.value)) ?? 0),
    staysInCatalog,
  });

  return {
    catalogFailed: stored === null,
    invalidCount: stored?.invalidItems.length ?? 0,
    addedCount: countAddedLabels(items),
    spotCountsFailed: spots === null,
    added: added.map((label) => toEntry(label, duplicatedKeys.has(labelKey(label.value)))),
    duplicated: duplicated.map((label) => toEntry(label, true)),
    inCode: inCode.map((label) => toEntry(label, true)),
  };
}
