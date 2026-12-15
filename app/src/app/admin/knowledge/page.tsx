/**
 * 全エリア横断ナレッジ管理：投入済み一覧 + 新規投入フォーム。
 *
 * このページは「営業時間・FAQ など全エリア共通の案内」を扱う専用画面。
 * 各エリア固有のナレッジは /admin/areas/[areaId]/knowledge 側で管理する。
 *
 * 初期表示時は Repository の値 + 反映待ち（pending）の確認を実施
 * （pending のものはこの時点で索引に反映済みと判定されれば synced に更新される）。
 */
import Link from 'next/link';
import { getRepositories } from '@/lib/data';
import { GLOBAL_AREA_ID } from '@/lib/areaKnowledge';
import { syncPendingKnowledgeDocs } from '@/lib/knowledge/sync';
import type { KnowledgeDoc } from '@/lib/types';
import KnowledgeForm from './KnowledgeForm';
import KnowledgeList from './KnowledgeList';

export const dynamic = 'force-dynamic';

/**
 * 横断ナレッジ（areaId='_global'）のみを取得し、pending のものは索引への反映状況を
 * 確認して synced に昇格させる。Repository も更新する（lib/knowledge/sync.ts）。
 */
async function fetchAndSyncDocs(): Promise<KnowledgeDoc[]> {
  // createdAt 降順は Repository の契約。
  const firestoreDocs = await getRepositories().knowledgeDocs.list({ areaId: GLOBAL_AREA_ID });
  return syncPendingKnowledgeDocs(firestoreDocs, 'admin/knowledge');
}

export default async function KnowledgePage() {
  const docs = await fetchAndSyncDocs();

  return (
    <main className="mx-auto max-w-3xl p-8">
      <div className="mb-4">
        <Link href="/admin" className="text-sm text-blue-600 hover:underline">
          ← 管理トップ
        </Link>
      </div>
      <h1 className="text-xl font-bold mb-1">全エリア横断ナレッジ管理</h1>
      <p className="text-sm text-gray-600 mb-6">
        営業時間・施設全体 FAQ など、すべてのエリアで共通参照されるナレッジを登録します。
        エリア固有の案内は各エリア詳細画面の「このエリアのナレッジ管理」から登録してください。
        登録したテキストは検索の索引に入り、来館者チャットの回答の根拠に使われます。
      </p>

      <section className="border border-gray-200 rounded-md p-4 mb-6">
        <h2 className="font-semibold mb-3">新規投入（横断ナレッジ）</h2>
        <KnowledgeForm areaId={GLOBAL_AREA_ID} />
      </section>

      <KnowledgeList initialDocs={docs} areaId={GLOBAL_AREA_ID} />
    </main>
  );
}
