/**
 * 紹介ページ（/）。ログインなしで開ける、サービスの入口。
 *
 * - データベースも AI も API も呼ばない（動く見本は定数だけで作った飾り）。lint で、このページと
 *   components/landing/** からデータや AI の部品を読み込めないようにしている（eslint.config.mjs）。
 * - 要求のたびに描く（force-dynamic）。SNS で共有されたときの URL を、実行時にだけある APP_ORIGIN から作るため
 *   （ビルドは環境変数なしで行うので、ビルド時に描くと URL が出ないか localhost になる）。
 * - 本番の公開元 URL で開かれたときだけ、アクセス解析（GA4）のタグを出す。使うかどうかは middleware が決める
 *   （このページでは判定しない）。タグを置くのはこのページだけで、全体の layout には入れない。
 * - 検索エンジンに載ってよいページなので、検索に載せない指定（noindex）は付けない。
 * - 書体（Zen Maru Gothic）とロゴの動きの CSS は、来館者画面と同じファイルをこのページから読み込む
 *   （全体の layout に入れると管理画面にも載るため）。使う太さは 400 と 700 の 2 つだけ
 *   （日本語の書体ファイルは大きいので、取りに行く太さを減らす）。
 */
import type { Metadata } from 'next';
import type { CSSProperties } from 'react';
import Logo from '@/components/brand/Logo';
import DemoPhone from '@/components/landing/DemoPhone';
import DemoQr from '@/components/landing/DemoQr';
import { DEMO_FACILITY, DEMO_SCREEN_READER_TEXT } from '@/components/landing/demoScript';
import { demoAnchorHref, demoAnchorQrUrl, LANDING_GITHUB_URL } from '@/components/landing/landingConfig';
import { FOREIGN_LANGUAGE_FEATURES } from '@/components/landing/foreignLanguage';
import LandingAnalytics from '@/components/landing/LandingAnalytics';
import { ogImage } from '@/components/landing/landingImages';
import { readLandingAppOrigin } from '@/components/landing/landingOrigin';
import { OPS_FEATURES, OPS_HEADING, OPS_LEAD, OPS_NOTE } from '@/components/landing/opsFeatures';
import styles from '@/components/landing/landing.module.css';
import { buildLandingMetadata } from './landingMetadata';
import '@/styles/brand/zen-maru-gothic/zen-maru-gothic.css';
import '@/styles/brand/logo-motion.css';

export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  return buildLandingMetadata(readLandingAppOrigin(), ogImage);
}

// できることのカード。accent は飾りの上の帯の色（文字には使わない）
const FEATURES = [
  {
    title: 'いま どこ？が すぐわかる',
    body: 'QR を読むと、その場所が現在地として地図に出ます。',
    accent: 'bg-brand-aqua',
  },
  {
    title: 'ことばで聞ける',
    body: '「トイレはどこ？」「ごはんを食べたい」のように聞けます。対応するブラウザーでは声でも入力できます。',
    accent: 'bg-brand-orange',
  },
  {
    title: '番号ピンで迷わない',
    body: '答えに出た場所に番号つきのピンが立ち、一覧と連動します。',
    accent: 'bg-brand-pink',
  },
  {
    title: '施設の案内をもとに答える',
    body: '登録した案内文をもとに答え、出典も示します。',
    accent: 'bg-brand-green',
  },
  // 外国語の 2 枚（画面の言語と、チャットの答えの言語）。2 列で余らないよう、4 枚に足して 6 枚にする
  ...FOREIGN_LANGUAGE_FEATURES,
] as const;

// 施設の方へ：用意するものの流れ
const FACILITY_STEPS = [
  '地図の画像を登録する',
  'スポットと QR の場所をクリックで置く',
  'QR コードを印刷して貼る',
  '案内文を登録すると、AI の答えに使われる',
] as const;

// 書体のライセンスの公式ページ
const OFL_URL = 'https://openfontlicense.org/';

export default function LandingPage() {
  const demoHref = demoAnchorHref();
  // リンクと同じリンク先から作る QR の URL。公開元 URL が https でないときは null（QR の段を出さない）
  const demoQrUrl = demoAnchorQrUrl(readLandingAppOrigin(), demoHref);
  // 端末が暗い配色でも、クリーム色と白の地で描く（製品の濃い色は明るい地で 4.5:1 以上になるよう選んであるため）
  return (
    <div className="font-brand min-h-screen bg-brand-cream text-brand-green">
      <LandingAnalytics />
      <main>
        {/* はじめ：何のサービスか */}
        <section className="relative overflow-hidden">
          <div aria-hidden="true">
            <span className={`${styles.bubble} ${styles.bubbleOrange} -left-16 top-10 h-48 w-48`} />
            <span className={`${styles.bubble} ${styles.bubbleAqua} right-[-3rem] top-4 h-40 w-40`} />
            <span className={`${styles.bubble} ${styles.bubblePink} left-[38%] bottom-[-3rem] h-28 w-28`} />
            <span className={`${styles.bubble} ${styles.bubbleGreen} right-[18%] bottom-6 h-16 w-16`} />
          </div>
          <div className="relative mx-auto max-w-5xl px-6 pb-12 pt-6 sm:pb-16 sm:pt-10">
            {/* ロゴは跳ねると枠の外に出るので、上と右に余白を取る（上はロゴの高さの 25% 以上、右は幅の 12% 以上） */}
            <div className="pr-8 pt-12">
              <Logo className="h-auto w-[208px] sm:w-[260px]" />
            </div>
            <h1 className="mt-6 text-[1.75rem] font-bold leading-snug sm:text-4xl">
              QR を読んだら、
              <br className="sm:hidden" />
              そこが“いま ここ”。
            </h1>
            <p className="mt-4 max-w-2xl text-base leading-relaxed sm:text-lg">
              施設に貼った QR コードを読むだけで、現在地つきの地図がひらきます。
              行きたい場所は、AI にふだんの言葉で聞けます。
              アプリを入れる必要も、ログインも要りません。
            </p>
            <p className="mt-2 max-w-2xl text-base leading-relaxed sm:text-lg">
              お祭りや展示会など、数日や 1 日だけの会場にも向いています。
            </p>
            {/* デモに入るボタンは、ページでここだけに置く（同じ画面に 2 つ並ぶと紛らわしいため）。
                添え書きはボタンの理由づけなので、ボタンと一緒に、リンクが出るときだけ出す */}
            {demoHref !== null && (
              <div className="mt-6">
                <a
                  href={demoHref}
                  className="inline-flex items-center gap-2 rounded-full bg-brand-green px-5 py-2.5 text-sm font-bold text-brand-cream hover:opacity-90"
                >
                  デモの画面をひらく
                  <span aria-hidden="true">→</span>
                </a>
                <p className="mt-2 text-xs">デモの AI の応答は、費用を抑えるため、ふだんは止めています。</p>
              </div>
            )}
          </div>
        </section>

        {/* 動く見本 */}
        <section aria-labelledby="demo-heading" className="bg-white">
          <div className="mx-auto flex max-w-5xl flex-col items-center gap-8 px-6 py-12 md:flex-row md:items-center md:justify-center md:gap-16 sm:py-16">
            <div className="max-w-sm md:order-2">
              <h2 id="demo-heading" className="text-2xl font-bold">
                使うと、こうなります
              </h2>
              <ol className="mt-4 space-y-2 text-base leading-relaxed">
                <li>1. QR を読むと、いまいる場所が地図に出ます。</li>
                <li>2. 行きたい場所を、ことばで聞きます。</li>
                <li>3. 答えの場所に番号のピンが立ちます。</li>
              </ol>
              <p className="sr-only">{DEMO_SCREEN_READER_TEXT}</p>
              {demoQrUrl !== null && <DemoQrPanel url={demoQrUrl} />}
            </div>
            <figure className="flex flex-col items-center md:order-1">
              <DemoPhone />
              <figcaption className="mt-4 text-sm">
                ※ 動いているのは見本です（架空の「{DEMO_FACILITY}」）。
              </figcaption>
            </figure>
          </div>
        </section>

        {/* できること */}
        <section aria-labelledby="features-heading" className="mx-auto max-w-5xl px-6 py-12 sm:py-16">
          <h2 id="features-heading" className="text-2xl font-bold">
            できること
          </h2>
          <FeatureCards items={FEATURES} rise />
        </section>

        {/* 施設の方へ */}
        <section aria-labelledby="facility-heading" className="bg-white">
          <div className="mx-auto max-w-5xl px-6 py-12 sm:py-16">
            <h2 id="facility-heading" className="text-2xl font-bold">
              施設の方へ
            </h2>
            <p className="mt-4 max-w-2xl text-base leading-relaxed">
              地図の画像を登録して、スポットと QR の場所をクリックで置くだけ。QR コードはそのまま印刷できます。
              案内文を登録すると、AI の答えに使われます。
            </p>
            <ol className="mt-6 grid gap-3 sm:grid-cols-2">
              {FACILITY_STEPS.map((step, i) => (
                <li key={step} className="flex items-center gap-3 rounded-xl bg-brand-cream px-4 py-3">
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-orange text-sm font-bold">
                    {i + 1}
                  </span>
                  <span className="text-sm leading-relaxed">{step}</span>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* 運営する人へ：入れたあとに管理画面で分かること（固定の文だけ。管理画面のデータは読まない） */}
        <section aria-labelledby="ops-heading" className="mx-auto max-w-5xl px-6 py-12 sm:py-16">
          <h2 id="ops-heading" className="text-2xl font-bold">
            {OPS_HEADING}
          </h2>
          <p className="mt-4 max-w-2xl text-base leading-relaxed">{OPS_LEAD}</p>
          <FeatureCards items={OPS_FEATURES} rise={false} />
          <p className="mt-4 text-sm">{OPS_NOTE}</p>
        </section>
      </main>

      <footer className="bg-brand-green text-brand-cream">
        <div className="mx-auto flex max-w-5xl flex-col gap-3 px-6 py-8 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <nav aria-label="フッター" className="flex flex-wrap items-center gap-x-6 gap-y-2">
            {/* 素の a にする（Link の先読みで、ログインが要る /admin へ要求を送らないように） */}
            <a href="/privacy" className="underline underline-offset-4 hover:no-underline">
              プライバシーポリシー
            </a>
            <a href="/admin" className="text-xs underline underline-offset-4 hover:no-underline">
              管理者ログイン
            </a>
            <a
              href={LANDING_GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4 hover:no-underline"
            >
              GitHub
            </a>
          </nav>
          <div className="space-y-1 text-xs">
            <p>
              <a
                href={OFL_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-4 hover:no-underline"
              >
                書体：Zen Maru Gothic（SIL Open Font License 1.1）
              </a>
            </p>
            <p>© KoKoどこ？ 運営者</p>
          </div>
        </div>
      </footer>
    </div>
  );
}

// 機能のカードの並び（PC は 2 列、スマートフォンは 1 列）。白いカードの上に色の帯を置く。
// rise は、ページを開いたときに 1 回だけ順に浮き上がる動き。画面に入ったときではなく開いたときに動くので、
// ページの下の方の節では、見る前に動きが終わってしまう。そのため上の方の節だけで使う
function FeatureCards({
  items,
  rise,
}: {
  items: ReadonlyArray<{ title: string; body: string; accent: string }>;
  rise: boolean;
}) {
  return (
    <ul className="mt-6 grid gap-4 sm:grid-cols-2">
      {items.map((feature, i) => (
        <li
          key={feature.title}
          className={`${rise ? `${styles.rise} ` : ''}overflow-hidden rounded-2xl bg-white shadow-sm border border-gray-200`}
          style={rise ? ({ '--rise-order': i } as CSSProperties) : undefined}
        >
          <div aria-hidden="true" className={`h-2 ${feature.accent}`} />
          <div className="p-5">
            <h3 className="text-lg font-bold leading-snug">{feature.title}</h3>
            <p className="mt-2 text-sm leading-relaxed">{feature.body}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

// 最初の節のボタンと同じ画面をひらく QR。PC で見ている人が、スマートフォンで来館者と同じ体験をできるようにする。
// md より狭い幅では枠ごと隠す（スマートフォンで見ているとき、その画面に映った QR は読めず、枠だけが残ってしまうため）。
// 呼ぶのは、リンク先があって公開元 URL が https のとき（demoQrUrl が null でないとき）だけ
function DemoQrPanel({ url }: { url: string }) {
  return (
    <div className="mt-6 hidden items-center gap-4 rounded-xl bg-brand-cream p-4 md:flex">
      <DemoQr url={url} />
      <p className="text-sm leading-relaxed">
        スマートフォンのカメラでこの QR を読むと、「デモの画面をひらく」と同じ画面が、現在地つきでひらきます。
      </p>
    </div>
  );
}
