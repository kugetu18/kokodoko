/**
 * チャットの切り替え（管理用）。
 *
 *   POST /api/admin/chat-control  本文 { action: "enable" | "disable" }
 *     enable  … オンにする。期限は今から 3 時間後（サーバー側の定数で決め、画面からは長さを送らせない）。オン中なら置き直す
 *     disable … 今すぐオフにする
 *   成功 → 200 { success: true, chatControl: 切り替え後の状態 }
 *   本文が JSON でない・action が不正 → 400（何も書かない）
 *   保存の失敗 → 500
 *
 * ログイン必須（公開パスの許可リストに載せていないので middleware が守る）。更新の要求なので、
 * Origin が APP_ORIGIN と一致しないものも middleware が 403 で止める。
 * 今日の受付数を戻す操作と、1 日の上限を変える操作は持たない（費用の天井を画面から外せないようにするため）。
 */
import { NextResponse, type NextRequest } from 'next/server';
import { disableChat, enableChat } from '@/lib/chatControl/operations';
import { getRepositories } from '@/lib/data';
import { logger } from '@/lib/logger';

/** 受け付ける操作と、それぞれが呼ぶ切り替えの関数。 */
const ACTIONS = { enable: enableChat, disable: disableChat } as const;
type ChatControlAction = keyof typeof ACTIONS;

/** 応答をキャッシュさせない（切り替え後の状態が古いまま見えないようにするため）。 */
const NO_STORE = { 'Cache-Control': 'no-store' };

/** 400 の文言。受け付ける値を示す。 */
const INVALID_ACTION_MESSAGE = 'action には "enable" か "disable" を指定してください';

/** 本文から action を取り出す。JSON のオブジェクトで、action が既知の値のときだけ返す。 */
async function readAction(request: NextRequest): Promise<ChatControlAction | null> {
  // JSON として読めない本文は不正として扱う。
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const action = (body as { action?: unknown }).action;
  // 値を直接比べる（ACTIONS のキーで探すと "toString" などの継承した名前まで通ってしまうため）。
  return action === 'enable' || action === 'disable' ? action : null;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  // 入力の検査。不正なら何も書かずに 400。
  const action = await readAction(request);
  if (action === null) {
    return NextResponse.json({ success: false, error: INVALID_ACTION_MESSAGE }, { status: 400, headers: NO_STORE });
  }

  // 現在時刻は 1 回だけ取り、切り替えの期限の計算に使う。
  const now = Date.now();
  // 保存の失敗は 500。内部のエラーの文言は返さず、ログにだけ出す。
  try {
    const chatControl = await ACTIONS[action](getRepositories().chatControl, now);
    await logger.info({
      event: 'admin.chat_control.updated',
      action,
      status: chatControl.status,
      enabledUntil: chatControl.enabledUntil,
    });
    return NextResponse.json({ success: true, chatControl }, { headers: NO_STORE });
  } catch (error) {
    await logger.error({
      event: 'admin.chat_control.update_failed',
      action,
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { success: false, error: '切り替えを保存できませんでした。時間をおいてもう一度試してください。' },
      { status: 500, headers: NO_STORE },
    );
  }
}
