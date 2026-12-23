/**
 * 運用ログ照会の境界（interface）。
 *
 * 運用画面（/admin/operations）はこの interface だけを見る。照会先（Cloud Logging など）の
 * フィルタ構文・認証・接続先の情報はアダプタに閉じ込め、ここには出さない。
 *
 * 結果は判別共用体 ChatLogQueryResult で返す:
 *   - { supported: true; value }  … 照会できた（value が空配列なら「0 件」）
 *   - { supported: false }        … 照会の手段が設定されていない（LOG_QUERY=none）
 *   - reject（ChatLogQueryError） … 照会の失敗（障害）
 * 「0 件」「未設定」「障害」を型の上で区別するため、none の実装も空配列は返さない。
 */

import type { QuestionKind } from '@/lib/chat/questionKind';

/** チャットのエラー 4 種（運用画面の「エラーになった質問」一覧の対象）。 */
export const CHAT_ERROR_EVENTS = [
  'chat.max_tokens_truncated',
  'chat.answer_parse_failed',
  'chat.stage1_parse_failed',
  'chat.failed',
] as const;

export type ChatErrorEvent = (typeof CHAT_ERROR_EVENTS)[number];

// 運用画面の最近の質問の一覧と、場所が出なかった質問の一覧が必要とするフィールド集合。chat.answer_generated の jsonPayload を
// そのまま型付けすると無関係なフィールドが多すぎるため、UI で使うものだけ抽出する。
export interface ChatLogEntry {
  insertId: string;
  timestamp: Date;
  severity: string;
  event: string;
  areaId?: string;
  userMessage?: string;
  estimatedCostJpy?: number;
  // Cloud Logging は空の配列を保存しないので、ピンが 0 本の回答では無い。
  checkedSpotIds?: string[];
  fallbackSpotIdUsed?: string | null;
  // 質問の種類。種類を記録していない古い記録では無い。
  questionKind?: QuestionKind;
}

// 「エラーになった質問」一覧用。表示時に種別バッジを出すため event を必ず保持する。
export interface ChatErrorLogEntry extends ChatLogEntry {
  event: ChatErrorEvent | string;
  errorMessage?: string;
}

export type ChatLogQueryResult<T> =
  | { supported: true; value: T }
  | { supported: false }; // LOG_QUERY=none（照会できない）

/** countChats の結果。上限（10,000 件）に達して数え切れなかったときは truncated: true。 */
export interface ChatCount {
  count: number;
  truncated: boolean;
}

/**
 * noHitChats の結果。truncated は「上限まで読んでも、まだ続きがあった」（entries は新しい順で、続きは古い側）。
 */
export interface NoHitChats {
  entries: ChatLogEntry[];
  truncated: boolean;
}

/**
 * チャットログの照会。期間（since）は呼び出し側が決める（アダプタは時計を持たない）。
 * 失敗は ChatLogQueryError で reject する。
 */
export interface ChatLogQuery {
  /** chat.answer_generated の新しい順。最大 limit 件。 */
  recentChats(opts: { limit: number }): Promise<ChatLogQueryResult<ChatLogEntry[]>>;
  /**
   * 場所が出なかった質問（通常のピンが 1 本も立たなかった回答。該当なしのときのピンの有無は問わない）。
   * since 以降の新しい順。最大 limit 件で、ページ送りで読む。limit まで読んでもなお続きがあれば truncated: true。
   */
  noHitChats(opts: { limit: number; since: Date }): Promise<ChatLogQueryResult<NoHitChats>>;
  /** 出力エラー 4 種（CHAT_ERROR_EVENTS）。since 以降の新しい順。最大 limit 件。 */
  errorChats(opts: { limit: number; since: Date }): Promise<ChatLogQueryResult<ChatErrorLogEntry[]>>;
  /** since 以降の chat.answer_generated の件数（上限 10,000 件で打ち切り。truncated で分かる）。 */
  countChats(opts: { since: Date }): Promise<ChatLogQueryResult<ChatCount>>;
}

export type ChatLogQueryOperation = 'recentChats' | 'noHitChats' | 'errorChats' | 'countChats';

/** 照会の失敗（障害）。message は中立の文言で、詳細（応答本文など）は cause とサーバーログにだけ出す。 */
export class ChatLogQueryError extends Error {
  /**
   * 失敗の詳細。サーバーのログにだけ出し、画面には出さない。
   * tsconfig の lib が ES2020 で Error の options 引数（ES2022）を型として使えないため、自前で持つ。
   */
  readonly cause?: unknown;

  constructor(
    readonly operation: ChatLogQueryOperation,
    message: string = 'ログの照会に失敗しました',
    options?: { cause?: unknown },
  ) {
    super(message);
    this.name = 'ChatLogQueryError';
    if (options && 'cause' in options) this.cause = options.cause;
  }
}
