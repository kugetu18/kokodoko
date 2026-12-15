/**
 * チャットの切り替え画面（/admin/chat）が、今の状態を読むための関数。
 *
 * 画面（page.tsx）は試験の対象外なので、読めなかったときの扱い（ログを出して null を返す）をここに置いて試験する。
 * 読めないときも画面は表示し、チャットはオフとして扱われることを出す。
 */
import { readChatControl } from '@/lib/chatControl/operations';
import type { ChatControlView } from '@/lib/chatControl/policy';
import { getRepositories } from '@/lib/data';
import { logger } from '@/lib/logger';

/** now の時点の状態を読む。読めなければ error のログを出して null を返す。 */
export async function loadChatControlView(now: number): Promise<ChatControlView | null> {
  // 保存先の生成や読み取りの失敗は、画面を落とさずに null にする。
  try {
    return await readChatControl(getRepositories().chatControl, now);
  } catch (e) {
    await logger.error({
      event: 'admin.chat_control.read_failed',
      error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}
