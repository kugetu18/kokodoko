/**
 * プライバシーポリシー。ログインなしで開ける（公開の許可リストは lib/auth/accessPolicy.ts）。
 * 検索エンジンには載ってよいので、検索に載せない指定は付けない。文章は policyContent.ts、運営者が決める値は operatorInfo.ts。
 */
import type { Metadata } from 'next';
import { CONTACT_URL } from './operatorInfo';
import {
  POLICY_INTRO,
  POLICY_LAST_UPDATED,
  POLICY_SECTIONS,
  POLICY_TITLE,
  formatPolicyDate,
} from './policyContent';

export const metadata: Metadata = {
  title: `${POLICY_TITLE} | KoKoどこ？`,
};

// スクリプトに応答ごとに違う nonce を付ける CSP を使うため、要求のたびに描画する。
// ビルド時に作り置きした HTML には、応答ごとの nonce を埋め込めない
export const dynamic = 'force-dynamic';

// トップ（/）へのリンクの見た目。ページ下部の問い合わせ先リンクと同じ色・下線の付け方にそろえる（白地での青は 4.5:1 以上）。
// 指で押しやすいよう上下に余白を足す
const TOP_LINK_CLASS = 'inline-block py-2 text-blue-600 hover:underline';

export default function PrivacyPage() {
  // 端末が暗い配色でも白地とクリーム色の地で描く（製品の濃い色は明るい地で 4.5:1 以上になるよう選んであるため）
  return (
    <div className="min-h-screen bg-white text-gray-900">
      <header className="border-b-4 border-brand-orange bg-brand-cream">
        <div className="mx-auto flex max-w-2xl items-center gap-3 px-8 py-3">
          <span className="text-lg font-bold text-brand-green">KoKoどこ？</span>
          {/* 飾りの 3 色の丸（文字ではないので読み上げない） */}
          <span aria-hidden="true" className="inline-flex gap-1">
            <span className="h-2 w-2 rounded-full bg-brand-orange" />
            <span className="h-2 w-2 rounded-full bg-brand-aqua" />
            <span className="h-2 w-2 rounded-full bg-brand-pink" />
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-2xl p-8 space-y-6">
        {/* Google ログインの同意画面などから直接来た人も、ここからトップへ移れる（同じタブで開く）。
            CSP はページごとに違い、画面内だけの切り替え（next/link）では前のページの CSP が残るので、
            素の a でページ全体を読み込み直す */}
        <p>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- 移動先の CSP を効かせるため、ページ全体を読み込み直す */}
          <a href="/" className={TOP_LINK_CLASS}>
            ← トップへ
          </a>
        </p>
        <h1 className="text-xl font-bold text-brand-green">{POLICY_TITLE}</h1>
        <p className="text-sm text-gray-700">
          最終更新日: <time dateTime={POLICY_LAST_UPDATED}>{formatPolicyDate(POLICY_LAST_UPDATED)}</time>
        </p>
        <p className="leading-relaxed">{POLICY_INTRO}</p>
        {POLICY_SECTIONS.map((section) => (
          <section key={section.id} id={section.id} className="space-y-2">
            <h2 className="border-l-4 border-brand-aqua pl-3 text-lg font-bold text-brand-green">
              {section.title}
            </h2>
            {section.paragraphs.map((text) => (
              <p key={text} className="leading-relaxed">
                {text}
              </p>
            ))}
            {/* 外部ページへのリンク。持たない節では何も出さない。見た目と開き方は下の問い合わせのリンクにそろえる */}
            {section.links?.map((link) => (
              <p key={link.href}>
                <a
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block text-blue-600 hover:underline"
                >
                  {link.label}（新しいタブで開きます）
                </a>
              </p>
            ))}
            {section.showContactLink ? (
              <p>
                <a
                  href={CONTACT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block text-blue-600 hover:underline"
                >
                  お問い合わせ用の GitHub Issue のページ（新しいタブで開きます）
                </a>
              </p>
            ) : null}
          </section>
        ))}
        <p>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- 移動先の CSP を効かせるため、ページ全体を読み込み直す */}
          <a href="/" className={TOP_LINK_CLASS}>
            トップへ戻る
          </a>
        </p>
      </main>
    </div>
  );
}
