/**
 * 紹介ページが使う、要求ヘッダーの読み口。
 *
 * 紹介ページのファイルのうち、next/headers を読み込めるのはこのファイルだけ（eslint.config.mjs で縛っている）。
 * 要求ヘッダーには Cookie や Host も入っているので、ここでも middleware が入れた 2 つのヘッダーしか読めない
 * （名前を文字のまま書いた (await headers()).get('…') の形だけが lint を通る）。
 * どちらのヘッダーも、外から届いた値は middleware が消すか上書きするので、ここに届くのは middleware の値だけ。
 */
import { headers } from 'next/headers';

/**
 * アクセス解析のタグに付ける nonce（応答ごとに変わる乱数）。この要求でアクセス解析を使わないなら null。
 * 使うかどうかは middleware が決め、CSP と同じ判定の結果がヘッダーで届く（ここでは判定し直さない）
 */
export async function readLandingAnalyticsNonce(): Promise<string | null> {
  if ((await headers()).get('x-landing-analytics') !== '1') return null;
  return (await headers()).get('x-nonce');
}
