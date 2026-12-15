/**
 * QR の一覧（/admin/anchors）：全エリアの QR アンカーを横断して並べ、来館者画面（/g/<ID>）への入口にする。
 *
 * トップページ（/）は公開の紹介ページになり、データを読まない。
 * そのため、全エリアのアンカーを一度に確かめる場所はこの画面だけにする。
 * 管理画面の配下なので、ログイン必須の保護がそのままかかる。
 */
import Link from 'next/link';
import { getRepositories } from '@/lib/data';
import AnchorQrButton from './AnchorQrButton';
import type { AnchorPoint } from '@/lib/types';

// 現在は単一テナントでデータも少量なので、SSR でその時点の一覧を出す。
export const dynamic = 'force-dynamic';

async function fetchAnchors(): Promise<{ anchor: AnchorPoint; areaName: string }[]> {
  const { anchorPoints, areas } = getRepositories();
  const [anchorList, areaList] = await Promise.all([anchorPoints.list(), areas.list()]);
  const areaName = new Map<string, string>(areaList.map((a) => [a.id, a.name]));
  return anchorList.map((anchor) => ({
    anchor,
    // エリアが削除済みでもアンカーは残りうるので、名前が引けないときは「?」で表示する。
    areaName: areaName.get(anchor.areaId) ?? '?',
  }));
}

export default async function AnchorsPage() {
  const anchors = await fetchAnchors();

  return (
    <main className="mx-auto max-w-4xl p-8">
      <div className="mb-4">
        <Link href="/admin" className="text-sm text-blue-600 hover:underline">
          ← 管理画面トップ
        </Link>
      </div>
      <h1 className="text-xl font-bold mb-1">QR の一覧</h1>
      <p className="text-sm text-gray-600 mb-6">
        全エリアの QR アンカーを並べています。各行から来館者画面（QR を読んだ先）を開けます。「QR表示」で、その場で QR コードを表示できます。
      </p>

      <section>
        <h2 className="font-semibold mb-2">来館者画面（QR ランディング）</h2>
        {anchors.length === 0 ? (
          <p className="text-sm text-gray-500">
            まだ QR アンカーが登録されていません。管理画面でエリア・マップ・QR アンカーを作成すると、ここから入口が表示されます。
          </p>
        ) : (
          <ul className="border border-gray-200 rounded-md divide-y">
            {anchors.map(({ anchor, areaName }) => (
              <li key={anchor.id} className="flex items-center gap-2 pr-4 hover:bg-gray-50">
                {/* リンクとボタンは兄弟に置く（リンクの中にボタンを入れ子にしない） */}
                <Link href={`/g/${anchor.id}`} className="block min-w-0 flex-1 px-4 py-3">
                  <div className="font-medium text-sm">
                    {anchor.label}
                    <span className="text-xs text-gray-500 ml-2">[{areaName}]</span>
                  </div>
                  <div className="text-xs text-gray-500 font-mono mt-0.5">/g/{anchor.id}</div>
                </Link>
                <AnchorQrButton anchorId={anchor.id} anchorLabel={anchor.label} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
