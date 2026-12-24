/**
 * エリアの編集画面（/admin/areas/[areaId]）が、出すデータを読むための関数。
 *
 * 画面（page.tsx）は網羅の計測の対象外なので、足した定番のラベルを読めなかったときの扱いをここに置いて試験する。
 */
import { getRepositories, type LabelCatalogRepository } from '@/lib/data';
import { mergeLabelCatalog, type AddedLabel } from '@/lib/labelCatalog';
import { readAddedLabels } from '@/lib/labelCatalogOperations';
import { logger } from '@/lib/logger';
import type { AnchorPoint, Area, Spot, SpotLabelDefinition } from '@/lib/types';

export interface AreaEditView {
  area: Area;
  spots: Spot[];
  anchors: AnchorPoint[];
  /** 定番の一覧（コードの分と足した分）。足した分を読めなかったときは、コードの分だけ。 */
  labelCatalog: SpotLabelDefinition[];
  /** 足した分を読めなかったか。true のとき、足した語も画面では「自由」に見えるので、そのことを知らせる。 */
  labelCatalogFailed: boolean;
}

/** 足した分を読む。読めなければ error のログを出して null を返す（ここの失敗だけで、編集の画面を落とさないため）。 */
async function readAddedLabelsOrNull(repo: LabelCatalogRepository): Promise<AddedLabel[] | null> {
  try {
    return (await readAddedLabels(repo)).items;
  } catch (e) {
    await logger.error({
      event: 'admin.label_catalog.read_failed',
      error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

/** エリアの編集に要るデータを読む。エリアが無ければ null。エリア・スポット・QR の読み取りの失敗は、例外のまま投げる。 */
export async function loadAreaEditView(areaId: string): Promise<AreaEditView | null> {
  const repos = getRepositories();
  const area = await repos.areas.get(areaId);
  if (!area) return null;

  const [spots, anchors, addedLabels] = await Promise.all([
    repos.spots.list({ areaId }),
    repos.anchorPoints.list({ areaId }),
    readAddedLabelsOrNull(repos.labelCatalog),
  ]);
  return {
    area,
    spots,
    anchors,
    labelCatalog: mergeLabelCatalog(addedLabels ?? []).catalog,
    labelCatalogFailed: addedLabels === null,
  };
}
