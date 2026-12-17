/**
 * 来館者画面（QRランディング）。
 * URL は QR を読み込んだ想定の `/g/{anchorId}`。
 *
 * 画面の最初の言語（日本語・英語）は、ここで要求の Accept-Language から決めて VisitorView に渡す
 * （サーバーとブラウザーの描画をそろえるため、ブラウザーでは決め直さない）。
 */
import { headers } from 'next/headers';
import { getRepositories } from '@/lib/data';
import type { AnchorPoint, Area, Spot } from '@/lib/types';
import VisitorView from '@/components/VisitorView';
import { pickVisitorLocale } from '@/components/visitor/i18n/visitorLang';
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
    // 言語を決める前に出す画面なので、日本語の下に英語を添えて、いつも両方の言語で出す。
    return (
      <div className="mx-auto max-w-3xl p-6">
        <h1 className="text-lg font-bold mb-2">QRが見つかりません</h1>
        <p className="text-sm text-gray-600">
          このQRコードは登録されていないか、削除された可能性があります。
        </p>
        <div lang="en" className="mt-4">
          <h2 className="text-base font-bold mb-1">QR code not found</h2>
          <p className="text-sm text-gray-600">
            This QR code is not registered or may have been removed.
          </p>
        </div>
        {/* 地（visitor-shell の色）との比を 4.5:1 以上にするため gray-600（gray-500 では足りない） */}
        <p className="text-xs text-gray-600 mt-4">
          anchorId: <span className="font-mono">{anchorId}</span>
        </p>
      </div>
    );
  }

  const locale = pickVisitorLocale((await headers()).get('accept-language'));
  return <VisitorView area={area} anchor={anchor} spots={spots} initialLocale={locale} />;
}
