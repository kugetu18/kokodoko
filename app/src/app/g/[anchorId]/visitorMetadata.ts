/**
 * 来館者画面（`/g/*`）の metadata。
 *
 * 検索エンジンの結果に載せないため noindex を指定する。QR の飛び先は施設の中で読み取って使うものなので、
 * 検索結果に出す必要がない。robots.txt で巡回を止めると noindex が読まれなくなるので、robots.txt では止めない。
 * 値は layout.tsx から export する。layout は QR が見つからないときの画面（page.tsx が 200 で返す）も包むので、
 * その画面にも同じ指定が付く。
 *
 * TSX のファイルは試験から読み込めないため、試験で確かめられるようこの .ts に分けている。
 */
import type { Metadata } from 'next';

export const visitorMetadata: Metadata = {
  robots: { index: false },
};
