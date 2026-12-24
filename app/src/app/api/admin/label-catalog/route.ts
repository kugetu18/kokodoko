/**
 * 定番のラベルを足す（管理用）。
 *
 *   POST /api/admin/label-catalog  本文 { value, layer, domain?, description? }
 *   成功 → 200 { success: true, label: 足したラベル（id と createdAt を含む） }
 *   本文の誤り・すでにある語・個数の上限 → 400（何も書かない）
 *   保存の失敗・保存されている一覧に崩れた項目がある → 500（何も書かない）
 *
 * ログイン必須（公開パスの許可リストに載せていないので middleware が守る）。更新の要求なので、
 * Origin が APP_ORIGIN と一致しないものも middleware が 403 で止める。
 * 読み取りの API は持たない（画面はサーバー側で読む）。
 */
import type { NextRequest, NextResponse } from 'next/server';
import { INVALID_JSON_MESSAGE, readJsonObject } from '@/lib/adminInput';
import { checkNewLabel } from '@/lib/labelCatalog';
import { addCatalogLabel } from '@/lib/labelCatalogOperations';
import { failure, respondToChange } from './responses';

export async function POST(request: NextRequest): Promise<NextResponse> {
  // 今ある一覧を見なくて済む検査。不正なら保存先に触れずに 400。
  const body = await readJsonObject(request);
  if (!body) return failure(INVALID_JSON_MESSAGE, 400);
  const checked = checkNewLabel(body);
  if (!checked.ok) return failure(checked.error, 400);

  // 現在時刻は 1 回だけ取る。
  const now = Date.now();
  return respondToChange(
    'add',
    (repo) => addCatalogLabel(repo, checked.value, now),
    (label) => ({ label }),
  );
}
