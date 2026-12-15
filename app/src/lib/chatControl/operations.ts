/**
 * チャットの切り替えの操作。判定（/api/chat）と管理画面・管理 API から呼ぶ。
 *
 * 保存先は呼び出し側が `getRepositories().chatControl` で渡す（本番用・テスト用の実装を直接 import させないため）。
 * 現在時刻 now（ミリ秒）も呼び出し側が 1 回だけ取って渡す。
 *
 * どの操作も、読み書きに失敗したときは例外をそのまま投げる。
 * /api/chat 側は例外を「オフ」と同じ扱い（閉じる側）にすること。
 */
import type { ChatControlRepository } from '@/lib/data/types';
import {
  admitChatChange,
  disableChatChange,
  enableChatChange,
  needsVisitorUsage,
  toChatControlView,
  type ChatAdmission,
  type ChatControlView,
} from './policy';

/** 来館者ごとの 1 日の上限を一緒に見るときの指定。 */
export interface VisitorAdmission {
  /** 来館者の番号（Cookie の UUID。形は呼び出し側が確かめる）。 */
  id: string;
  /** この要求で発行したばかりの番号か。true なら来館者の文書は無いと分かっているので読まない。 */
  isNew: boolean;
  /** 来館者 1 人の 1 日の上限。0 は制限しない（来館者の文書を読み書きしない）。 */
  dailyLimit: number;
}

/**
 * 質問を 1 件受け付けようとする（トランザクション 1 回）。
 * オンかつ期限内かつ、来館者の上限未満かつ全体の上限未満なら、両方の数を 1 増やして admitted: true。
 * そうでなければ理由つきで断り、何も書かない。
 * 数は後から戻さない（AI の呼び出しが失敗しても数えたまま）。
 */
export function tryAdmitChat(
  repo: ChatControlRepository,
  now: number,
  visitor?: VisitorAdmission,
): Promise<ChatAdmission> {
  // 来館者の上限を使わないときは、来館者の文書に触れない。
  if (!visitor || visitor.dailyLimit <= 0) return repo.transact(admitChatChange(now));
  return repo.transact(admitChatChange(now, visitor.dailyLimit), {
    id: visitor.id,
    isNew: visitor.isNew,
    shouldRead: needsVisitorUsage(now),
  });
}

/** 今の状態を読む（読み取り 1 回。書き込みなし）。 */
export async function readChatControl(repo: ChatControlRepository, now: number): Promise<ChatControlView> {
  return toChatControlView(await repo.get(), now);
}

/** オンにする（期限は今から 3 時間後。オン中なら置き直し）。切り替え後の状態を返す。 */
export function enableChat(repo: ChatControlRepository, now: number): Promise<ChatControlView> {
  return repo.transact(enableChatChange(now));
}

/** 今すぐオフにする。切り替え後の状態を返す。今日の数は残る。 */
export function disableChat(repo: ChatControlRepository, now: number): Promise<ChatControlView> {
  return repo.transact(disableChatChange(now));
}
