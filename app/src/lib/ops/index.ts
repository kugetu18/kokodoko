/**
 * ログ照会境界（ChatLogQuery）の入口。運用画面（/admin/operations）が使う。
 *
 * 呼び出し側は関数の中で `getChatLogQuery()` を呼ぶ（モジュールのトップレベルでは呼ばない）。
 * 本番実装は初回呼び出し時に遅延生成してキャッシュする。環境変数を読むのはこの取得関数の中だけ
 * （`next build` は環境変数・認証情報なしで通る必要がある）。
 *
 * 実装は環境変数 LOG_QUERY（cloud-logging / none、既定 cloud-logging）で選ぶ。
 * none は「ログの照会は設定されていない」状態を表し、本番でも選べる（画面には灰色の文言が出る）。
 * 値の検証も最初の呼び出しで行い、失敗した生成はキャッシュしない。
 *
 * テストは `__setChatLogQueryForTest(createFakeChatLogQuery(...))` で差し替え、
 * afterEach で `__setChatLogQueryForTest(null)` に戻す。
 */
import { env } from '@/lib/env';
import { createDefaultCloudLoggingChatLogQuery } from './cloudLoggingChatLogQuery';
import { createNoneChatLogQuery } from './none';
import type { ChatLogQuery } from './types';

export type * from './types';
export { CHAT_ERROR_EVENTS, ChatLogQueryError } from './types';
export type { ChatLogSections, ChatLogSummary, SectionState } from './operationsSections';
export {
  CHAT_LOG_ERROR_MESSAGE,
  CHAT_LOG_UNAVAILABLE_MESSAGE,
  loadChatLogSections,
  sectionDataOr,
  sectionMessages,
} from './operationsSections';

let override: ChatLogQuery | null = null;
let cached: ChatLogQuery | null = null;

function createSelectedChatLogQuery(): ChatLogQuery {
  const selector = env.logQuery;
  switch (selector) {
    case 'cloud-logging':
      return createDefaultCloudLoggingChatLogQuery({
        projectId: env.logGcpProjectId,
        serviceName: env.logServiceName,
      });
    case 'none':
      // 開発専用ではない（ログ照会を使わない運用を本番でも選べる）ので assertDevOnlySelection は呼ばない。
      return createNoneChatLogQuery();
    default:
      throw new Error(`LOG_QUERY の値が不正です（"${selector}"）。cloud-logging / none のいずれかを指定してください。`);
  }
}

export function getChatLogQuery(): ChatLogQuery {
  if (override) return override;
  if (!cached) {
    cached = createSelectedChatLogQuery();
  }
  return cached;
}

/** テスト専用。null を渡すと本番実装に戻し、生成済みのキャッシュも捨てる。本番（NODE_ENV=production）では throw する。 */
export function __setChatLogQueryForTest(query: ChatLogQuery | null): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('__setChatLogQueryForTest must not be called in production');
  }
  override = query;
  if (query === null) cached = null;
}
