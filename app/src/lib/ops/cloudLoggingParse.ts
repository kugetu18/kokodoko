/**
 * Cloud Logging（entries:list の REST 応答）の解釈とフィルタ文字列の組み立て。
 *
 * SDK も環境変数も使わない純粋な関数だけを置く（cloudLoggingChatLogQuery.ts から使う）。
 * フィルタ構文は Cloud Logging の Logging query language。
 */
import { normalizeQuestionKind } from '@/lib/chat/questionKind';
import { CHAT_ERROR_EVENTS } from './types';
import type { ChatErrorLogEntry, ChatLogEntry } from './types';

// `resource.type` は Cloud Run のリビジョン。
export const RESOURCE_TYPE = 'cloud_run_revision';

const ANSWER_GENERATED = 'jsonPayload.event="chat.answer_generated"';

// 「場所が出なかった質問」を選ぶ項目。通常のピンの id 一覧で、ピンが 1 本も無い回答では保存されない。
export const NO_PIN_FIELD = 'jsonPayload.checkedSpotIds';

// REST API レスポンスの最小形。jsonPayload 内のフィールドは parseEntry 側で型ガードする。
export interface RawLogEntry {
  insertId?: string;
  timestamp?: string;
  severity?: string;
  jsonPayload?: Record<string, unknown>;
}

/** フィルタの文字列リテラル（"..."）に入れる値をエスケープする（" と \ の前に \ を置く）。 */
export function escapeFilterValue(value: string): string {
  return value.replace(/[\\"]/g, (c) => `\\${c}`);
}

/** 共通フィルタ（resource.type + service_name）。これに event フィルタを連結する。 */
export function buildBaseFilter(serviceName: string): string {
  return [
    `resource.type="${RESOURCE_TYPE}"`,
    `resource.labels.service_name="${escapeFilterValue(serviceName)}"`,
  ].join(' AND ');
}

function sinceClause(since: Date): string {
  return `timestamp>="${since.toISOString()}"`;
}

/** chat.answer_generated（期間の指定なし）。 */
export function buildRecentFilter(serviceName: string): string {
  return [buildBaseFilter(serviceName), ANSWER_GENERATED].join(' AND ');
}

/**
 * 場所が出なかった質問（通常のピンが 1 本も立たなかった回答）。
 * chat.answer_generated は checkedSpotIds を必ず配列で書くが、Cloud Logging は空の配列を
 * 項目ごと落として保存するため、「空」は `NOT jsonPayload.checkedSpotIds:*` で選ぶ（`=""` は何にも一致しない）。
 * 該当なしのときのピン（fallbackSpotIdUsed）の有無は条件に入れない。案内文とピンの両方を設定した
 * エリアでは、AI は該当なしのときにそのピンを返すので、条件に入れるとその回答が一覧から外れる。
 * なお null も「項目がある」と扱われるので、`NOT jsonPayload.fallbackSpotIdUsed:*` は常に 0 件になる。
 */
export function buildNoHitFilter(serviceName: string, since: Date): string {
  return [
    buildBaseFilter(serviceName),
    ANSWER_GENERATED,
    `NOT ${NO_PIN_FIELD}:*`,
    sinceClause(since),
  ].join(' AND ');
}

/**
 * 出力エラー 4 種。
 * Cloud Logging の Filter DSL は `field=("v1" OR "v2")` 形式を解釈せず、
 * REST API では暗黙にフィルタが緩くなり jsonPayload を持たないインフラログまで
 * 通してしまう。各 event を明示的に OR で並べた `(f="v1" OR f="v2" OR ...)` 形式にする。
 */
export function buildErrorFilter(serviceName: string, since: Date): string {
  const eventClause = CHAT_ERROR_EVENTS.map((e) => `jsonPayload.event="${e}"`).join(' OR ');
  return [buildBaseFilter(serviceName), `(${eventClause})`, sinceClause(since)].join(' AND ');
}

/** 件数用（since 以降の chat.answer_generated）。 */
export function buildCountFilter(serviceName: string, since: Date): string {
  return [buildBaseFilter(serviceName), ANSWER_GENERATED, sinceClause(since)].join(' AND ');
}

export function parseEntry(entry: RawLogEntry): ChatLogEntry {
  const data = entry.jsonPayload ?? {};
  const timestamp = entry.timestamp ? new Date(entry.timestamp) : new Date(0);
  const event = typeof data.event === 'string' ? data.event : '';
  const areaId = typeof data.areaId === 'string' ? data.areaId : undefined;
  const userMessage = typeof data.userMessage === 'string' ? data.userMessage : undefined;
  const estimatedCostJpy =
    typeof data.estimatedCostJpy === 'number' ? data.estimatedCostJpy : undefined;
  // checkedSpotIds は、空の配列だと Cloud Logging に保存されず、キーごと無くなる。
  // エラーの記録にも使う関数なので、無いときに [] を補わず「無い」のまま返す。
  const checkedSpotIds = Array.isArray(data.checkedSpotIds)
    ? data.checkedSpotIds.filter((v): v is string => typeof v === 'string')
    : undefined;
  // chat.answer_generated はキー自体は常に存在し、未使用時は null。
  // null と「キー欠落」を区別したいので、undefined / null / string で分岐。
  let fallbackSpotIdUsed: string | null | undefined;
  if (data.fallbackSpotIdUsed === null) {
    fallbackSpotIdUsed = null;
  } else if (typeof data.fallbackSpotIdUsed === 'string') {
    fallbackSpotIdUsed = data.fallbackSpotIdUsed;
  } else {
    fallbackSpotIdUsed = undefined;
  }
  // 項目があれば、知らない値や型違いも「不明」にして付ける。項目の無い記録には付けない
  // （最近の質問やエラーの一覧でも使う関数なので、無いものを補わない）。
  const questionKind =
    data.questionKind === undefined ? undefined : normalizeQuestionKind(data.questionKind);

  return {
    insertId: entry.insertId ?? '',
    timestamp,
    severity: entry.severity ?? '',
    event,
    ...(areaId !== undefined ? { areaId } : {}),
    ...(userMessage !== undefined ? { userMessage } : {}),
    ...(estimatedCostJpy !== undefined ? { estimatedCostJpy } : {}),
    ...(checkedSpotIds !== undefined ? { checkedSpotIds } : {}),
    ...(fallbackSpotIdUsed !== undefined ? { fallbackSpotIdUsed } : {}),
    ...(questionKind !== undefined ? { questionKind } : {}),
  };
}

export function parseErrorEntry(entry: RawLogEntry): ChatErrorLogEntry {
  const base = parseEntry(entry);
  const data = entry.jsonPayload ?? {};
  // chat.failed は { error: string } で、その他は rawText を持つことがある。
  // ベストエフォートで取り出して errorMessage に統一する。
  const errorMessage =
    typeof data.error === 'string'
      ? data.error
      : typeof data.rawText === 'string'
        ? data.rawText
        : undefined;
  return errorMessage !== undefined ? { ...base, errorMessage } : base;
}
