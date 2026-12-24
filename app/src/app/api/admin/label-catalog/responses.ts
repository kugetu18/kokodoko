/**
 * 定番のラベルの API（足す・直す・消す）で共通の、応答の形とログ。
 * route.ts は決まった名前のものしか export できないため、2 つの route で使うものを別のファイルに置く。
 */
import { NextResponse } from 'next/server';
import { getRepositories, type LabelCatalogRepository } from '@/lib/data';
import type { AddedLabel } from '@/lib/labelCatalog';
import { BrokenLabelCatalogError, type LabelCatalogResult } from '@/lib/labelCatalogOperations';
import { logger } from '@/lib/logger';

/** ログに書く操作の名前。 */
type LabelCatalogAction = 'add' | 'update' | 'delete';

/** 応答をキャッシュさせない（変えた後の一覧が古いまま見えないようにするため）。 */
const NO_STORE = { 'Cache-Control': 'no-store' };

/** 番号の形が合わない・その項目が無いときの文言。 */
const NOT_FOUND_MESSAGE = 'そのラベルは見つかりません。すでに消された可能性があります';
/** 保存の失敗の文言。 */
const SAVE_FAILED_MESSAGE = '定番のラベルの変更を保存できませんでした。時間をおいてもう一度試してください。';
/** 保存されている一覧が崩れているために止めたときの文言。元の一覧が残っていることも伝える。 */
const BROKEN_CATALOG_MESSAGE =
  '保存されている一覧に読めない項目があるため、変更を止めました。元の一覧はそのまま残っています。';

/** 失敗の応答。形は管理用の API の他の失敗と同じ { success: false, error }。 */
export function failure(error: string, status: 400 | 404 | 500): NextResponse {
  return NextResponse.json({ success: false, error }, { status, headers: NO_STORE });
}

/** 404 の応答。番号の形が合わないときも、その項目が無いときと同じ扱いにする。 */
export const labelNotFound = () => failure(NOT_FOUND_MESSAGE, 404);

/**
 * 操作を行い、結果を応答にする。成功と保存の失敗はログに残す。
 * 内部のエラーの文言は応答に入れず、ログにだけ出す。成功の応答の中身は toBody で決める。
 */
export async function respondToChange(
  action: LabelCatalogAction,
  change: (repo: LabelCatalogRepository) => Promise<LabelCatalogResult>,
  toBody: (label: AddedLabel) => object,
): Promise<NextResponse> {
  try {
    const result = await change(getRepositories().labelCatalog);
    // 断ったとき。その項目が無いことだけが 404 で、ほかは入力の誤りとして 400。
    if (!result.ok) return result.reason === 'not_found' ? labelNotFound() : failure(result.error, 400);

    const { label, addedCount } = result;
    await logger.info({
      event: 'admin.label_catalog.updated',
      action,
      labelId: label.id,
      label: label.value,
      layer: label.layer,
      addedCount,
    });
    return NextResponse.json({ success: true, ...toBody(label) }, { headers: NO_STORE });
  } catch (error) {
    const broken = error instanceof BrokenLabelCatalogError;
    await logger.error({
      event: 'admin.label_catalog.update_failed',
      action,
      error: error instanceof Error ? error.message : String(error),
      ...(broken ? { reason: error.reason } : {}),
    });
    return failure(broken ? BROKEN_CATALOG_MESSAGE : SAVE_FAILED_MESSAGE, 500);
  }
}
