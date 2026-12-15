import type { KnowledgeSearchError } from './types';

type Operation = KnowledgeSearchError['operation'];

/** 利用者（管理画面・API 応答）に返してよい文言。内部情報は含めない。 */
export const NEUTRAL_MESSAGES: Record<Operation, string> = {
  search: 'ナレッジの検索に失敗しました',
  upsert: 'ナレッジの索引への登録に失敗しました',
  remove: 'ナレッジの索引からの削除に失敗しました',
  findIndexed: 'ナレッジの取り込み状況の確認に失敗しました',
};

/** 索引への登録で KnowledgeSearchError 以外の例外が起きたときに管理画面へ返す固定文言（内部情報は含めない）。 */
export const GENERIC_UPSERT_FAILURE_MESSAGE = '索引への登録に失敗しました。サーバーのログを確認してください';
