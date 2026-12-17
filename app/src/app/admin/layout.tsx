/**
 * 管理画面の共通レイアウト。上部のバーに製品名（管理画面のトップへのリンク）とログアウトのボタンを置く
 * （ログイン中のメールアドレスは表示しない）。
 * ボタンは素のフォームの POST で、クライアントの JavaScript を使わない。
 * 開発で認証の設定が無いときは、ボタンの代わりに認証なしで動いていることを表示する。
 * 外枠で地を白、文字を濃い灰色に固定する。端末が暗い配色だと body の地は黒く文字は薄くなるが、
 * 管理画面の部品は明るい地を前提にした固定の文字色（text-gray-700 など）で書いてあり、そのままでは読めなくなるため。
 * 色を指定していない文字や入力欄は、この外枠の色を継ぐ。
 * バーはクリーム色の地に濃い緑の文字で描く。外枠と同じく、端末が暗い配色でも地の色を明示しているので、文字の見え方は変わらない。
 */
import Link from 'next/link';
import { resolveAuthGate } from '@/lib/auth/config';

// 環境変数を要求ごとに読む（ビルド時の env で表示が固定されないようにする）
export const dynamic = 'force-dynamic';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const gate = resolveAuthGate();

  return (
    <div className="min-h-screen bg-white text-gray-900">
      <header className="flex justify-between items-center gap-3 border-b-4 border-brand-orange bg-brand-cream px-4 py-2 text-sm text-brand-green">
        <Link href="/admin" className="flex items-center gap-2 hover:underline">
          <span className="text-base font-bold">KoKoどこ？</span>
          <span className="rounded-full bg-brand-green px-2 py-0.5 text-xs font-semibold text-brand-cream">
            管理画面
          </span>
        </Link>
        {gate.kind === 'configured' && (
          <form method="post" action="/auth/logout">
            <button
              type="submit"
              className="rounded-full border-2 border-brand-green px-3 py-0.5 font-semibold hover:bg-white"
            >
              ログアウト
            </button>
          </form>
        )}
        {gate.kind === 'disabled' && <span className="text-gray-700">認証なし（開発）</span>}
      </header>
      {children}
    </div>
  );
}
