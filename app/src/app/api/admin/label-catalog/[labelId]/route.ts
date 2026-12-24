/**
 * 管理画面で足した定番のラベル 1 個の更新 / 削除（管理用）。もとからコードにあるラベルは対象にならない。
 *
 * PATCH  /api/admin/label-catalog/[labelId]  本文 { layer?, domain?, description? }
 *          → 200 { success: true, label: 直した後のラベル }
 * DELETE /api/admin/label-catalog/[labelId]  → 200 { success: true }（スポットに付いているラベルは消さない）
 *
 *   本文や、直した後の組み合わせの誤り・コードに入った分を直そうとした → 400
 *   番号の形が合わない・その項目が無い → 404
 *   保存の失敗・保存されている一覧に崩れた項目がある → 500
 * 失敗したときは、どれも何も書かない。ログインと Origin の検査は middleware が行う。
 */
import type { NextRequest, NextResponse } from 'next/server';
import { INVALID_JSON_MESSAGE, isValidEntityId, readJsonObject } from '@/lib/adminInput';
import { checkLabelPatch } from '@/lib/labelCatalog';
import { removeCatalogLabel, updateCatalogLabel } from '@/lib/labelCatalogOperations';
import { failure, labelNotFound, respondToChange } from '../responses';

type Params = { params: Promise<{ labelId: string }> };

export async function PATCH(request: NextRequest, { params }: Params): Promise<NextResponse> {
  const { labelId } = await params;
  if (!isValidEntityId(labelId)) return labelNotFound();

  // 本文の検査は、項目があるかを見るより前に行う（あるかどうかは、書き込みと同じトランザクションの中で見るため）。
  const body = await readJsonObject(request);
  if (!body) return failure(INVALID_JSON_MESSAGE, 400);
  const checked = checkLabelPatch(body);
  if (!checked.ok) return failure(checked.error, 400);

  // 現在時刻は 1 回だけ取る。
  const now = Date.now();
  return respondToChange(
    'update',
    (repo) => updateCatalogLabel(repo, labelId, checked.value, now),
    (label) => ({ label }),
  );
}

export async function DELETE(_request: NextRequest, { params }: Params): Promise<NextResponse> {
  const { labelId } = await params;
  if (!isValidEntityId(labelId)) return labelNotFound();

  const now = Date.now();
  return respondToChange(
    'delete',
    (repo) => removeCatalogLabel(repo, labelId, now),
    () => ({}),
  );
}
