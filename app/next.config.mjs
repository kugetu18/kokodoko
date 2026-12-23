import { dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// 全パスの応答に付けるセキュリティヘッダー。どの要求でも同じ値になるものだけをここに置く
const securityHeaders = [
  // 次からは HTTPS だけで接続させる。ブラウザーが覚えた期間は後から取り消しにくいので、1 日で始め、
  // 問題が無いことを確かめてから 1 年にした。includeSubDomains と preload は付けない（配下のサブドメインに
  // 広げる得が小さい。preload はサブドメイン単独では申請できず、親のドメインの単位で includeSubDomains を付けて
  // 申請する必要があり、取り消しにも時間がかかるため）
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  // 応答の種類を、ブラウザーが中身から推測しないようにする
  { key: "X-Content-Type-Options", value: "nosniff" },
  // ほかのサイトの iframe に埋め込ませない（重ねた画面で操作を誤らせる攻撃を防ぐ）
  { key: "X-Frame-Options", value: "DENY" },
  // ほかのサイトへ移るときは、パスを渡さず origin だけを渡す
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // 使わない機能は塞ぐ。マイクは来館者画面の音声入力が、クリップボードへの書き込みは管理画面の QR の表示が使うので、
  // 自分のサイトにだけ許す
  {
    key: "Permissions-Policy",
    value:
      "camera=(), geolocation=(), payment=(), usb=(), microphone=(self), clipboard-write=(self)",
  },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Dockerfile が .next/standalone を実行イメージにコピーするため設定
  output: "standalone",
  // standalone 出力のトレース基点をこのアプリのディレクトリに固定し、上位ディレクトリの lockfile による推定ずれを防ぐ
  outputFileTracingRoot: __dirname,
  // lint は `npm run lint` で別途実行する方針のため、`next build` 中の lint は行わない
  eslint: { ignoreDuringBuilds: true },
  // テストファイルの型エラーで本番ビルドを止めないため。テストの型検査は `npm run typecheck` が担う
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // 要求のたびに描くページで、題や SNS 用の指定（og:* など）を、どの相手にも <head> の中に入れて返す。
  // 既定では、Next が決めた一覧に無い相手には、指定を本文の後から流し込む（<head> の外に出る）。
  // 一覧に無い SNS の取得ロボットでは、共有したときに題や画像が出なくなるおそれがあるため、すべての相手を対象にする。
  // 代わりに、指定ができるまで送り始めを待つ。どのページも指定は定数か軽い計算だけなので、遅れはほぼ無い。
  htmlLimitedBots: /.*/,
  // アプリは next/image を使わない。画像変換の入口（/_next/image）は、/_next/ 配下が公開のパスのため
  // 認証なしで呼べてしまうので、最適化を無効にして入口ごと塞ぐ（404 になる）。
  images: { unoptimized: true },
  // 使っているフレームワークを知らせるだけの X-Powered-By を出さない
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
