/**
 * ナレッジの反映状況の確認（pending → synced の昇格）。
 *
 * 一覧の API（GET /api/knowledge）と管理画面 2 つ（/admin/knowledge、/admin/areas/[areaId]/knowledge）で共通。
 * pending のドキュメントの本文キーを索引側（KnowledgeIndexer.findIndexed）で照合し、索引に反映済みであれば
 * synced に更新した一覧を返す。Repository にも反映する（後続の表示でキャッシュとして効く）。
 *
 * 失敗時の扱い（呼び出し側の主処理は止めない）:
 *   - 反映状況の確認に失敗したら warn を出し、渡された一覧をそのまま返す。
 *   - Repository の更新は個別に失敗しても無視する（応答には昇格後の値を返す）。
 *
 * 依存は関数の中で取得関数（getRepositories / getKnowledgeSearch）から受け取る。テストはそれぞれの
 * `__set...ForTest` で偽実装に差し替える。
 */
import { getRepositories } from '@/lib/data';
import { logger } from '@/lib/logger';
import { getKnowledgeSearch } from '@/lib/search';
import type { KnowledgeDoc } from '@/lib/types';

/**
 * pending のドキュメントを照合し、反映済みのものを synced に昇格させた一覧を返す（並び順は変えない）。
 * pending が 1 件も無ければ、索引側には問い合わせずにそのまま返す。
 *
 * @param logLabel warn ログの source に出す、呼び出し元の識別用の名前（例: 'knowledge:GET'）
 */
export async function syncPendingKnowledgeDocs(
  docs: KnowledgeDoc[],
  logLabel: string,
): Promise<KnowledgeDoc[]> {
  const pendings = docs.filter((d) => d.syncStatus === 'pending');
  if (pendings.length === 0) return docs;

  let indexed: Set<string>;
  try {
    indexed = await getKnowledgeSearch().findIndexed(pendings.map((d) => ({ key: d.gcsPath })));
  } catch (e) {
    // 確認に失敗してもメインの一覧（Repository の値）は返す
    await logger.warn({
      event: 'knowledge.sync_check_failed',
      source: logLabel,
      error: e instanceof Error ? e.message : String(e),
    });
    return docs;
  }

  const { knowledgeDocs } = getRepositories();
  const updates: Promise<unknown>[] = [];
  const refreshed = docs.map((doc) => {
    if (doc.syncStatus !== 'pending') return doc;
    if (!indexed.has(doc.gcsPath)) return doc;
    const next: KnowledgeDoc = { ...doc, syncStatus: 'synced', syncedAt: Date.now() };
    updates.push(knowledgeDocs.update(doc.id, { syncStatus: 'synced', syncedAt: next.syncedAt }));
    return next;
  });

  // Repository の更新は失敗しても応答を阻害しない
  if (updates.length > 0) {
    await Promise.allSettled(updates);
  }
  return refreshed;
}
