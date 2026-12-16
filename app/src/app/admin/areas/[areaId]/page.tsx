/**
 * エリア詳細：マップ画像 + スポット/アンカー編集UI。
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AREA_SPOTS_SECTION_ID } from '@/lib/adminPaths';
import { getRepositories } from '@/lib/data';
import type { AnchorPoint, Area, Spot, SpotLabelDomain } from '@/lib/types';
import MapEditor from '@/components/MapEditor';
import MapUploader from '@/components/MapUploader';
import SpotLabelDefaultControl from './SpotLabelDefaultControl';
import FallbackForm from './FallbackForm';

export const dynamic = 'force-dynamic';

// 施設タイプ表示ラベル。SpotLabelDomain enum に対応する日本語名。
// この画面では表示のみ（編集 UI は無い）。
const DOMAIN_LABEL: Record<SpotLabelDomain, string> = {
  shrine: '神社・寺院',
  zoo: '動物園',
  'theme-park': 'テーマパーク・遊園地',
};

type Params = { params: Promise<{ areaId: string }> };

async function fetchData(areaId: string): Promise<{
  area: Area | null;
  spots: Spot[];
  anchors: AnchorPoint[];
}> {
  const repos = getRepositories();
  const area = await repos.areas.get(areaId);
  if (!area) return { area: null, spots: [], anchors: [] };

  const [spots, anchors] = await Promise.all([
    repos.spots.list({ areaId }),
    repos.anchorPoints.list({ areaId }),
  ]);
  return { area, spots, anchors };
}

export default async function AreaDetail({ params }: Params) {
  const { areaId } = await params;
  const { area, spots, anchors } = await fetchData(areaId);
  if (!area) notFound();

  return (
    <main className="mx-auto max-w-6xl p-8">
      <div className="mb-4">
        <Link href="/admin" className="text-sm text-blue-600 hover:underline">
          ← エリア一覧
        </Link>
      </div>
      <div className="flex justify-between items-end mb-6">
        <div>
          <h1 className="text-xl font-bold mb-1">{area.name}</h1>
          <p className="text-xs text-gray-500">
            エリア ID: <span className="font-mono">{area.id}</span>
            <span className="ml-3">
              施設タイプ:{' '}
              <span className="font-medium text-gray-700">
                {area.domain ? DOMAIN_LABEL[area.domain] : '未設定（すべての施設タイプ）'}
              </span>
            </span>
          </p>
        </div>
        <Link
          href={`/admin/areas/${area.id}/knowledge`}
          className="text-sm text-blue-600 hover:underline whitespace-nowrap"
        >
          このエリアのナレッジ管理 →
        </Link>
      </div>

      <section className="mb-6 border border-gray-200 rounded-md p-4">
        <h2 className="font-semibold mb-3">マップ画像</h2>
        {/* MapUploader は縦に短いので、md 以上では右側にエリア共通設定を並べて
            縦スペースを節約する（モバイルは縦積み）。 */}
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:gap-6">
          <div className="md:flex-1 md:min-w-0">
            <MapUploader areaId={area.id} hasExisting={!!area.mapImagePath} />
          </div>
          <div className="md:w-72 md:shrink-0">
            <SpotLabelDefaultControl
              areaId={area.id}
              initialValue={area.spotLabelDefault === 'hide' ? 'hide' : 'show'}
            />
          </div>
        </div>
      </section>

      {area.mapImagePath ? (
        // 運用モニタリングの「スポットを見直す」リンクの行き先。着地した節の上に少し余白を残す。
        <section id={AREA_SPOTS_SECTION_ID} className="scroll-mt-4 border border-gray-200 rounded-md p-4 mb-6">
          <h2 className="font-semibold mb-3">スポット・QR アンカー配置</h2>
          <MapEditor area={area} initialSpots={spots} initialAnchors={anchors} />
        </section>
      ) : (
        <p id={AREA_SPOTS_SECTION_ID} className="scroll-mt-4 text-sm text-gray-500 mb-6">
          マップ画像をアップロードするとスポット配置UIが表示されます。
        </p>
      )}

      <section className="border border-gray-200 rounded-md p-4">
        <h2 className="font-semibold mb-1">答えられないときの返答</h2>
        <p className="text-xs text-gray-500 mb-3">
          AI が答えられないと判断したときに返す文を、エリアごとに決められます。来館者の言葉に訳して返します。
        </p>
        <FallbackForm area={area} spots={spots} />
      </section>
    </main>
  );
}
