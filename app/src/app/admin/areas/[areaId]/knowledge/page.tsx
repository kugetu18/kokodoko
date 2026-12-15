/**
 * エリア固有ナレッジ管理：当該エリアのナレッジのみを表示・登録する画面。
 *
 * 横断ナレッジ（areaId='_global'）は /admin/knowledge 側で別途管理する。
 * エリア再割り当ては行わない（削除→再登録で対応）。
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getRepositories } from '@/lib/data';
import { syncPendingKnowledgeDocs } from '@/lib/knowledge/sync';
import type { Area, KnowledgeDoc } from '@/lib/types';
import KnowledgeForm from '@/app/admin/knowledge/KnowledgeForm';
import KnowledgeList from '@/app/admin/knowledge/KnowledgeList';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ areaId: string }> };

async function fetchArea(areaId: string): Promise<Area | null> {
  return getRepositories().areas.get(areaId);
}

/** 当該エリアのナレッジを取得し、pending のものは索引への反映状況を確認して synced に昇格させる（lib/knowledge/sync.ts）。 */
async function fetchAndSyncDocs(areaId: string): Promise<KnowledgeDoc[]> {
  // createdAt 降順は Repository の契約。
  const firestoreDocs = await getRepositories().knowledgeDocs.list({ areaId });
  return syncPendingKnowledgeDocs(firestoreDocs, 'admin/areas/knowledge');
}

export default async function AreaKnowledgePage({ params }: Params) {
  const { areaId } = await params;
  const [area, docs] = await Promise.all([fetchArea(areaId), fetchAndSyncDocs(areaId)]);
  if (!area) notFound();

  return (
    <main className="mx-auto max-w-3xl p-8">
      <div className="mb-4">
        <Link
          href={`/admin/areas/${areaId}`}
          className="text-sm text-blue-600 hover:underline"
        >
          ← {area.name}
        </Link>
      </div>
      <h1 className="text-xl font-bold mb-1">{area.name} ナレッジ管理</h1>
      <p className="text-sm text-gray-600 mb-6">
        このエリア固有のナレッジを登録します。来館者がこのエリアでチャットしたときに、
        ここに登録したナレッジ + 全エリア横断ナレッジ（/admin/knowledge）が回答の根拠に使われます。
        他エリアのチャットには参照されません。
      </p>

      <section className="border border-gray-200 rounded-md p-4 mb-6">
        <h2 className="font-semibold mb-3">新規投入（{area.name}）</h2>
        <KnowledgeForm areaId={areaId} />
      </section>

      <KnowledgeList initialDocs={docs} areaId={areaId} />
    </main>
  );
}
