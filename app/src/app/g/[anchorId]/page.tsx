/**
 * 来館者画面（QRランディング）。
 * URL は QR を読み込んだ想定の `/g/{anchorId}`。
 */
import { getRepositories } from '@/lib/data';
import type { AnchorPoint, Area, Spot } from '@/lib/types';
import VisitorView from '@/components/VisitorView';
import { shouldReadAnchor } from './anchorIdShape';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ anchorId: string }> };

async function fetchData(anchorId: string): Promise<{
  area: Area | null;
  anchor: AnchorPoint | null;
  spots: Spot[];
}> {
  const repos = getRepositories();
  const anchor = await repos.anchorPoints.get(anchorId);
  if (!anchor) return { area: null, anchor: null, spots: [] };

  const [area, spots] = await Promise.all([
    repos.areas.get(anchor.areaId),
    repos.spots.list({ areaId: anchor.areaId }),
  ]);
  return { area, anchor, spots };
}

export default async function VisitorPage({ params }: Params) {
  const { anchorId } = await params;
  // 保存先の ID の形に合わない値は読まずに「見つからない」にする。形に合う値は、実在しなくても必ず読み取りまで進む
  const { area, anchor, spots } = shouldReadAnchor(anchorId)
    ? await fetchData(anchorId)
    : { area: null, anchor: null, spots: [] };

  if (!anchor || !area) {
    // この文言は、デプロイ後の確認が「DB まで届いた印」として照合している（実在しない ID で開き、200 かつ本文にこの文言があれば合格）。
    // 文言や、見つからないときの応答（200 で返すこと）を変えるときは、デプロイのワークフロー（deploy.yml）の確認も合わせて直す。
    // 合わせないと、アプリが正常でもデプロイが止まる。
    return (
      <div className="mx-auto max-w-3xl p-6">
        <h1 className="text-lg font-bold mb-2">QRが見つかりません</h1>
        <p className="text-sm text-gray-600">
          このQRコードは登録されていないか、削除された可能性があります。
        </p>
        {/* 地（visitor-shell の色）との比を 4.5:1 以上にするため gray-600（gray-500 では足りない） */}
        <p className="text-xs text-gray-600 mt-4">
          anchorId: <span className="font-mono">{anchorId}</span>
        </p>
      </div>
    );
  }

  return <VisitorView area={area} anchor={anchor} spots={spots} />;
}
