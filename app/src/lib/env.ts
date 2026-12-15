// 環境変数アクセサ。
// 値は環境変数（ローカルは .env.local）で設定する。
import { parseLlmEffort } from '@/lib/llm/effort';
import type { LlmEffort } from '@/lib/llm/types';

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`${name} が未設定です。環境変数（.env.local など）を確認してください。`);
  }
  // Secret Manager から流入する値の改行混入対策（Secret Manager 経由の値は末尾改行が混入することがあるため）。
  return value.trim();
}

// 任意の文字列の環境変数アクセサ。未設定・空白のみは undefined。
function optional(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') return undefined;
  return value.trim();
}

/** optionalNumber が「不正」と判定した値。呼び出し側が warn ログを出すために、変数名と生の値を持つ。 */
export interface InvalidEnvNumber {
  invalid: true;
  name: string;
  raw: string;
  reason: 'not_a_number' | 'negative';
}

/** 任意の数値の環境変数の読み取り結果。number = 有効な値、undefined = 未設定、InvalidEnvNumber = 不正。 */
export type OptionalEnvNumber = number | undefined | InvalidEnvNumber;

export function isInvalidEnvNumber(value: OptionalEnvNumber): value is InvalidEnvNumber {
  return typeof value === 'object' && value !== null && value.invalid === true;
}

// 任意の数値の環境変数アクセサ。空白は未設定（undefined）。
// 数値でない・負の値は throw せず、不正として返す（コスト見積りのように、なくても動く用途向け）。
function optionalNumber(name: string): OptionalEnvNumber {
  const raw = optional(name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) return { invalid: true, name, raw, reason: 'not_a_number' };
  if (value < 0) return { invalid: true, name, raw, reason: 'negative' };
  return value;
}

const DEFAULT_COST_ESTIMATE_USD_JPY = 150;

// セレクタ用の文字列アクセサ。未設定・空白は既定値、値は trim して小文字にする。値域の検証は各 index.ts が行う。
function selector(name: string, defaultValue: string): string {
  return (optional(name) ?? defaultValue).toLowerCase();
}

// 既定値のないセレクタ用アクセサ。未設定・空白は undefined、値は trim して小文字にする。値域の検証は各 index.ts が行う。
function optionalSelector(name: string): string | undefined {
  return optional(name)?.toLowerCase();
}

const DEFAULT_KNOWLEDGE_MIN_SCORE = 0.5;

// チャットの来館者ごと（Cookie の番号ごと）の回数の既定値。0 は「この制限をしない」。
const DEFAULT_CHAT_RATE_LIMIT_PER_MINUTE = 5;
const DEFAULT_CHAT_RATE_LIMIT_PER_DAY = 30;

// 0 以上の整数の環境変数アクセサ。未設定・空白は既定値。
// 制限値の誤りを黙って既定に戻すと意図しない緩さ・厳しさで動き続けるため、不正値（数値でない・負・小数）は throw する。
function nonNegativeInteger(name: string, defaultValue: number): number {
  const raw = optional(name);
  if (raw === undefined) return defaultValue;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} は 0 以上の整数で指定してください（現在値: "${raw}"）。`);
  }
  return value;
}

export const env = {
  // ---- 実装の選択（生の値を返す。値域の検証は各 index.ts が最初の取得関数の呼び出しで行う） ----
  get dataStore() {
    return selector('DATA_STORE', 'firestore');
  },
  get blobStore() {
    return selector('BLOB_STORE', 'gcs');
  },
  get knowledgeSearch() {
    return selector('KNOWLEDGE_SEARCH', 'hybrid');
  },
  get logQuery() {
    return selector('LOG_QUERY', 'cloud-logging');
  },
  // ---- 接続先 ----
  get firestoreProjectId() {
    return required('FIRESTORE_PROJECT_ID');
  },
  get gcsBucket() {
    return required('GCS_BUCKET');
  },
  get vertexSearchProjectId() {
    return required('VERTEX_SEARCH_PROJECT_ID');
  },
  get geminiProjectId() {
    return required('GEMINI_PROJECT_ID');
  },
  get geminiLocation() {
    return required('GEMINI_LOCATION');
  },
  get logGcpProjectId() {
    return required('LOG_GCP_PROJECT_ID');
  },
  // 未設定なら undefined（search/index.ts が GCS_BUCKET を既定にする）。
  get vertexSearchBucket() {
    return optional('VERTEX_SEARCH_BUCKET');
  },
  get logServiceName() {
    return optional('LOG_SERVICE_NAME') ?? 'kokodoko';
  },
  get vertexSearchLocation() {
    return required('VERTEX_SEARCH_LOCATION');
  },
  get vertexSearchDataStoreId() {
    return required('VERTEX_SEARCH_DATASTORE_ID');
  },
  // ---- 埋め込みの選択（値域・モデルの必須判定は lib/embedding/index.ts が行う） ----
  // 既定値なし。未設定・空白は undefined、設定されていれば trim して小文字にした生の値を返す。
  get embeddingProvider(): string | undefined {
    return optionalSelector('EMBEDDING_PROVIDER');
  },
  // 任意。未設定は undefined。trim のみで小文字にはしない（モデル名は大文字小文字を保つ）。
  get embeddingModel(): string | undefined {
    return optional('EMBEDDING_MODEL');
  },
  // 任意。未設定は undefined。設定時は正の整数でなければ throw する（黙って無視しない）。
  get embeddingDimensions(): number | undefined {
    const raw = optional('EMBEDDING_DIMENSIONS');
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`EMBEDDING_DIMENSIONS は正の整数で指定してください（現在値: "${raw}"）。`);
    }
    return value;
  },
  // ---- LLM の選択（プロバイダの検証は lib/llm/index.ts が行う） ----
  // 未設定は 'gemini'。他のセレクタと同じく trim して小文字にした値を返す。
  get llmProvider() {
    return selector('LLM_PROVIDER', 'gemini');
  },
  get llmModel() {
    return required('LLM_MODEL');
  },
  // 未設定は 'none'、不正な値は throw。
  get llmEffort(): LlmEffort {
    return parseLlmEffort(process.env.LLM_EFFORT);
  },
  get openAiApiKey() {
    return required('OPENAI_API_KEY');
  },
  get openAiBaseUrl() {
    return optional('OPENAI_BASE_URL');
  },
  get anthropicApiKey() {
    return required('ANTHROPIC_API_KEY');
  },
  get anthropicBaseUrl() {
    return optional('ANTHROPIC_BASE_URL');
  },
  // ---- コスト試算用（LLM_MODEL とセットでデプロイ側の環境変数を更新する） ----
  // いずれも任意。未設定なら undefined、不正値（数値でない・負）は InvalidEnvNumber を返す。
  get llmPriceInputPerMUsd() {
    return optionalNumber('LLM_PRICE_INPUT_PER_M_USD');
  },
  get llmPriceOutputPerMUsd() {
    return optionalNumber('LLM_PRICE_OUTPUT_PER_M_USD');
  },
  get llmPriceCachedInputPerMUsd() {
    return optionalNumber('LLM_PRICE_CACHED_INPUT_PER_M_USD');
  },
  get llmPriceCacheWritePerMUsd() {
    return optionalNumber('LLM_PRICE_CACHE_WRITE_PER_M_USD');
  },
  // 円換算の概算レート（為替が大きく動いたらデプロイ側の環境変数で調整）。未設定は 150。
  get costEstimateUsdJpy(): number | InvalidEnvNumber {
    const value = optionalNumber('COST_ESTIMATE_USD_JPY');
    return value === undefined ? DEFAULT_COST_ESTIMATE_USD_JPY : value;
  },
  // 検索結果の最低スコア（0.0〜1.0）。任意で、未設定は 0.5。
  // 施設・ナレッジ規模により最適値が異なるため運用で調整する。
  // 不正値（数値でない・負・1 超）は設定の誤りなので throw する（黙って既定に戻さない）。
  get knowledgeMinScore(): number {
    const value = optionalNumber('KNOWLEDGE_MIN_SCORE');
    if (value === undefined) return DEFAULT_KNOWLEDGE_MIN_SCORE;
    if (isInvalidEnvNumber(value)) {
      throw new Error(`${value.name} は 0 以上 1 以下の数値で指定してください（現在値: "${value.raw}"）。`);
    }
    if (value > 1) {
      throw new Error(
        `KNOWLEDGE_MIN_SCORE は 0 以上 1 以下の数値で指定してください（現在値: "${optional('KNOWLEDGE_MIN_SCORE')}"）。`,
      );
    }
    return value;
  },
  // ---- 保護・レート制限（管理画面の Google ログインとチャット API の回数制限） ----
  // 管理画面の Google ログインの設定。いずれも未設定・空白は undefined で、ここでは必須にせず throw しない。
  // 揃っているか・値が正しいかの判定と、足りないときに管理画面を閉じる（503 にする）かは lib/auth/config.ts が行う。
  // Google の OAuth クライアント ID。
  get adminOAuthClientId(): string | undefined {
    return optional('ADMIN_OAUTH_CLIENT_ID');
  },
  // Google の OAuth クライアントシークレット。
  get adminOAuthClientSecret(): string | undefined {
    return optional('ADMIN_OAUTH_CLIENT_SECRET');
  },
  // セッション Cookie の署名鍵（32 文字以上）。
  get adminSessionSecret(): string | undefined {
    return optional('ADMIN_SESSION_SECRET');
  },
  // 管理画面に入れるメールアドレスのカンマ区切り。分割と正規化は lib/auth/config.ts が行う。
  get adminAllowedEmails(): string | undefined {
    return optional('ADMIN_ALLOWED_EMAILS');
  },
  // アプリの公開 origin（例: https://app.example.com）。リダイレクト先と Cookie の Secure の判断に使う。
  get appOrigin(): string | undefined {
    return optional('APP_ORIGIN');
  },
  // 来館者 1 人（Cookie の番号 1 つ）の 1 分あたりの上限回数。任意で、未設定・空白は 5。0 は「制限しない」の意味。
  // 不正値（数値でない・負・小数）は設定の誤りなので throw する（黙って既定に戻さない）。
  get chatRateLimitPerMinute(): number {
    return nonNegativeInteger('CHAT_RATE_LIMIT_PER_MINUTE', DEFAULT_CHAT_RATE_LIMIT_PER_MINUTE);
  },
  // 来館者 1 人（Cookie の番号 1 つ）の 1 日（日本時間の 0 時で区切る）の上限回数。任意で、未設定・空白は 30。
  // 0 は「制限しない」（来館者ごとの数を保存しない）の意味。不正値の扱いは 1 分あたりと同じ。
  get chatRateLimitPerDay(): number {
    return nonNegativeInteger('CHAT_RATE_LIMIT_PER_DAY', DEFAULT_CHAT_RATE_LIMIT_PER_DAY);
  },
};
