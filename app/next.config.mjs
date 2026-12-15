import { dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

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
};

export default nextConfig;
