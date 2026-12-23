/**
 * 存在しない URL を開いたときと、画面が notFound() を呼んだときに出す 404 の画面。
 * Next の既定の 404 は、nonce の付かない <style> 要素を本文に含むため使わない。見た目は共通の CSS のクラスだけで付ける。
 */
import type { Metadata } from 'next';

// 指定しないと、この画面はビルド時に HTML が作られ、要求ごとに変わる nonce を <script> に付けられない。
// connection() などを部品の中で呼ぶ方法は採らない。この部品は全ページの描画に 404 用の控えとして含まれるので、
// ほかのページまで要求ごとの描画に変わってしまう。この指定なら 404 の画面だけに効く
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'ページが見つかりません | KoKoどこ？',
};

// リンクの色。明るい配色は白地で blue-600（5.17:1）。暗い配色の地（#0a0a0a）では blue-600 が 3.83:1 で
// 4.5:1 に届かないので、暗い配色のときだけ blue-500（5.38:1）にする
const TOP_LINK_CLASS = 'inline-block text-blue-600 hover:underline dark:text-blue-500';

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md p-8 space-y-4">
      <h1 className="text-xl font-bold">ページが見つかりません</h1>
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- CSP はページごとに違い、読み込み直さない移動では前のページのものが残るため */}
      <a href="/" className={TOP_LINK_CLASS}>
        トップへ戻る
      </a>
    </main>
  );
}
