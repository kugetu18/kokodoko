/**
 * 来館者画面（`/g/{anchorId}`）で、URL の anchorId をデータ保存（Firestore の doc()）に渡してよいか。
 *
 * ログインなしで開ける画面なので、保存先の ID の形（英数字・`_`・`-`、先頭は英数字、64 文字まで）に合わない値は、
 * 読まずに「QRが見つかりません」の画面にする（`/` を含む値でパスの階層がずれたり、長すぎる値で例外になったりしないように）。
 * 形に合う値は、実在しない ID でも必ず読み取りまで進める。デプロイ後の確認と CI の確認は、実在しない ID
 * （deploy-smoke-nonexistent-anchor、ci-probe-nonexistent-anchor）で開いて、データ保存まで届くことを確かめているため。
 *
 * TSX のファイルは試験から読み込めないため、試験で確かめられるようこの .ts に分けている。
 */
import { isValidEntityId } from '@/lib/adminInput';

export function shouldReadAnchor(anchorId: string): boolean {
  return isValidEntityId(anchorId);
}
