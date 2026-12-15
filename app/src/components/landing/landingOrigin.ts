/**
 * 紹介ページが使う公開元 URL（APP_ORIGIN）の読み口。
 *
 * 紹介ページのファイルのうち、@/lib を読み込めるのはこのファイルだけ（eslint.config.mjs で縛っている）。
 * @/lib/env の env は秘密の値（OAuth のクライアントシークレット・セッションの鍵など）の getter も持ち、
 * @/lib/auth/config もそれらを読む関数を持つ。紹介ページのほかのファイルから丸ごと見えないよう、
 * ここで「公開元 URL」と「その形の判定」の 2 つだけを外に出す。ここでも env は env.appOrigin の形でだけ使える。
 */
import { isValidAppOrigin } from '@/lib/auth/config';
import { env } from '@/lib/env';

/** 公開元 URL の設定値（未設定なら undefined）。正しい形かどうかは使う側が isLandingAppOrigin で確かめる */
export function readLandingAppOrigin(): string | undefined {
  return env.appOrigin;
}

/** 公開元 URL が origin だけの形（パス・末尾スラッシュなし）で、https かループバックの http か */
export function isLandingAppOrigin(value: string): boolean {
  return isValidAppOrigin(value);
}
