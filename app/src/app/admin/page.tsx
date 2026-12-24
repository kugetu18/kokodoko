/**
 * 管理画面トップ：エリア一覧 + 新規エリア作成 + QR の一覧・ナレッジ・定番のラベルなどの画面へのリンク。
 */
import Link from 'next/link';
import { LABELS_PATH } from '@/lib/adminPaths';
import { getRepositories } from '@/lib/data';
import type { Area } from '@/lib/types';
import AreaListActions from './AreaListActions';
import NewAreaForm from './NewAreaForm';

// 現在は単一テナントでデータも少量なので、SSR でその時点の一覧を出す。
export const dynamic = 'force-dynamic';

async function fetchAreas(): Promise<Area[]> {
  return getRepositories().areas.list();
}

export default async function AdminHome() {
  const areas = await fetchAreas();

  return (
    <main className="mx-auto max-w-4xl p-8">
      <div className="flex justify-between items-end mb-6">
        <div>
          <h1 className="text-xl font-bold">管理画面</h1>
          <p className="text-sm text-gray-600">
            エリア・マップ画像・スポット・QR アンカー・ナレッジを登録します。
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Link
            href="/admin/operations"
            className="text-sm text-blue-600 hover:underline whitespace-nowrap"
          >
            運用モニタリング →
          </Link>
          <Link
            href="/admin/chat"
            className="text-sm text-blue-600 hover:underline whitespace-nowrap"
          >
            チャットの切り替え →
          </Link>
          <Link
            href="/admin/anchors"
            className="text-sm text-blue-600 hover:underline whitespace-nowrap"
          >
            QR の一覧 →
          </Link>
          <Link
            href="/admin/knowledge"
            className="text-sm text-blue-600 hover:underline whitespace-nowrap"
          >
            全エリア共通のナレッジ →
          </Link>
          <Link
            href={LABELS_PATH}
            className="text-sm text-blue-600 hover:underline whitespace-nowrap"
          >
            定番のラベル →
          </Link>
        </div>
      </div>

      <section className="mb-8">
        <h2 className="font-semibold mb-2">エリア一覧</h2>
        {areas.length === 0 ? (
          <p className="text-sm text-gray-500">まだエリアがありません。</p>
        ) : (
          <ul className="border border-gray-200 rounded-md divide-y">
            {areas.map((area) => (
              <li key={area.id} className="flex justify-between items-center px-4 py-3">
                <Link
                  href={`/admin/areas/${area.id}`}
                  className="hover:underline flex-1"
                >
                  <span className="font-medium">{area.name}</span>
                  <span className="text-xs text-gray-500 ml-2">
                    {area.mapImagePath ? 'マップあり' : 'マップなし'}
                  </span>
                </Link>
                <AreaListActions areaId={area.id} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="font-semibold mb-2">新規エリア</h2>
        <NewAreaForm />
      </section>
    </main>
  );
}
