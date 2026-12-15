/**
 * 来館者画面（QRランディング `/g/[anchorId]`）専用レイアウト。
 *
 * 地図を全画面で表示するための土台。
 * - フルブリード（max-width を持たない）
 * - 100dvh で iOS Safari のアドレスバー出没による高さの揺れを抑止
 * - SafeArea（ノッチ・ホームインジケータ）対応の padding
 * - 余白色はフラットグレー（stone-50 / #fafaf9）に統一
 *
 * 管理画面（`/admin`）はこの layout の影響を受けない（ディレクトリスコープ外）。
 */
import type { Viewport } from 'next';
import type { ReactNode } from 'react';
import { visitorMetadata } from './visitorMetadata';
// 書体とロゴの CSS は、使う画面のこの layout から読み込む（全体の layout は管理画面も通るので入れない）
import '@/styles/brand/zen-maru-gothic/zen-maru-gothic.css';
import '@/styles/brand/logo-motion.css';
import '@/styles/visitor.css';

// 検索エンジンに載せない指定（noindex）。QR が見つからないときの画面も、この layout の下で描かれるので含まれる
export const metadata = visitorMetadata;

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // SafeArea（env(safe-area-inset-*)）を有効化するため cover を指定
  viewportFit: 'cover',
  // 地図のピンチズームと干渉するためブラウザ全体の拡縮は禁止
  maximumScale: 1,
  userScalable: false,
};

export default function VisitorLayout({ children }: { children: ReactNode }) {
  // font-brand: 来館者画面（見つからないときの画面も含む）の文字を Zen Maru Gothic にする
  return <main className="visitor-shell font-brand">{children}</main>;
}
