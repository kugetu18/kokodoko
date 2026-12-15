/**
 * LLM 境界（LlmProvider）の型。
 *
 * 呼び出し側はこのファイルの型だけを使い、特定の生成サービスの SDK や語彙には依存しない。
 * 本番アダプタ・偽実装はこの interface を満たす。
 */

/** 構造化出力のスキーマ。JSON Schema の部分集合で、実装はこれを自分の形式に変換する。 */
export type JsonSchema =
  | { type: 'string' }
  | { type: 'boolean' }
  | { type: 'number' }
  | { type: 'integer' }
  | { type: 'array'; items: JsonSchema }
  | {
      type: 'object';
      properties: Record<string, JsonSchema>;
      required?: readonly string[];
    };

export type OutputFormat =
  | { format: 'text' }
  | { format: 'json'; schema: JsonSchema };

/**
 * 再利用してよい前置部分。systemInstruction と text をまとめて、実装が使い回してよい。
 * 使い回しできない実装は、text と prompt を空行 1 つ（'\n\n'）でつないで 1 つの入力にする。
 */
export interface CacheablePrefix {
  /**
   * 呼び出し側が「同じ鍵なら systemInstruction と text も同じ」と保証する鍵。
   * 例: `area:${areaId}:v${revision}`。実装に固有の要素（使う生成器の識別子など）は実装側が鍵に足す。
   */
  key: string;
  text: string;
  /** 秒。省略時は実装ごとの既定値。 */
  ttlSeconds?: number;
}

export interface GenerateRequest {
  systemInstruction?: string;
  /** 1 回分の利用者入力（質問など）。cacheablePrefix があれば、その後ろに続く。 */
  prompt: string;
  cacheablePrefix?: CacheablePrefix;
  output: OutputFormat;
  /** 実装と effort によっては送られない（OpenAI は none 以外、Anthropic は常に）。 */
  temperature?: number;
  maxOutputTokens?: number;
  /**
   * この generate 1 回（前置部分の再利用の準備を含む）にかけてよい時間の上限（ミリ秒）。
   * 超えたら実装は呼び出しを中断し、kind が 'timeout' の LlmProviderError を投げる。
   * 省略時は実装の既定に任せる。Gemini は従う。OpenAI・Anthropic は今は使わず、
   * それぞれのクライアントの既定の timeout（OpenAI 20 秒、Anthropic 30 秒。どちらも再試行 1 回）に任せる。
   */
  timeoutMs?: number;
  /**
   * 実装が測れた所要時間を書き込む入れ物（ログ用。任意）。例外で終わったときも、それまでに測れた分は書かれている。
   * 書き込まない実装もある（今は Gemini だけが書く）。
   */
  timing?: GenerateTiming;
}

/** generate の中で実装が測った所要時間（ミリ秒）。測っていない項目は undefined。 */
export interface GenerateTiming {
  /** 前置部分の再利用のための作成を待った時間。作成を試したときだけ入る（再利用・作成を飛ばしたときは入らない）。 */
  prefixCacheCreateMs?: number;
}

/** 生成が止まった理由。実装固有の値は 'other' に寄せる。取得できなければ null。 */
export type FinishReason = 'stop' | 'max_tokens' | 'safety' | 'other';

/** 推論の強さ。中立の値で、各アダプタが自社の表現に写す。 */
export type LlmEffort = 'none' | 'low' | 'medium' | 'high';

/**
 * トークン数。取得できない項目は 0（任意項目は undefined）。
 * 課金される出力は outputTokens + reasoningTokens、
 * 課金される非キャッシュ入力は inputTokens + toolInputTokens − cachedInputTokens − (cacheWriteInputTokens ?? 0)。
 */
export interface TokenUsage {
  /** 入力の総量（キャッシュから読んだ分・キャッシュへ書き込んだ分を含む）。 */
  inputTokens: number;
  /** 出力。推論を分離できる実装では本文だけ、できない実装では推論を含む（reasoningIncludedInOutput が true）。 */
  outputTokens: number;
  /** 推論（thinking）で使った分。分離できない実装では 0。 */
  reasoningTokens: number;
  /** true なら推論が outputTokens に含まれていて、reasoningTokens は 0。 */
  reasoningIncludedInOutput?: boolean;
  /** ツール呼び出しに伴う入力。 */
  toolInputTokens: number;
  /** inputTokens のうちキャッシュから読んだ分。 */
  cachedInputTokens: number;
  /** inputTokens のうちキャッシュへ書き込んだ分。報告しない実装は undefined。 */
  cacheWriteInputTokens?: number;
  totalTokens: number;
}

/**
 * 前置部分の再利用の状態。
 * - hit: 既にあるものを使った / created: 新しく作って使った / failed: 作成を試したが使えなかった
 * - unsupported: 実装が再利用の状態を報告しない
 * - skipped_recent_failure: 同じ前置部分の作成が最近失敗したので、作成を試さずに通常入力で送った
 * - skipped_in_flight: 同じ前置部分の作成を別の要求が進めている最中なので、待たずに通常入力で送った
 */
export type PrefixCacheStatus =
  | 'hit'
  | 'created'
  | 'failed'
  | 'unsupported'
  | 'skipped_recent_failure'
  | 'skipped_in_flight';

export interface GenerateResult {
  /** 出力の本文（推論の過程は含まない）。空のこともある。 */
  text: string;
  finishReason: FinishReason | null;
  usage: TokenUsage | null;
  /** cacheablePrefix を渡したときだけ付く。ref は実装が付けた不透明な参照（ログ用）。 */
  prefixCache?: { status: PrefixCacheStatus; ref: string | null };
}

export interface LlmProvider {
  generate(request: GenerateRequest): Promise<GenerateResult>;
}
