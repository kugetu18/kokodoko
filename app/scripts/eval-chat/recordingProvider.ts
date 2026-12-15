// LlmProvider を包み、各 generate の生の出力・finishReason・usage・所要時間を記録する。
// 並列実行でも問題ごとに振り分けられるよう、AsyncLocalStorage で呼び出しの文脈を引き継ぐ。
import { AsyncLocalStorage } from 'node:async_hooks';
import { STAGE1_SCHEMA, STAGE2_SCHEMA } from '@/lib/chat/parse';
import { LlmProviderError } from '@/lib/llm/errors';
import type {
  FinishReason,
  GenerateRequest,
  LlmProvider,
  PrefixCacheStatus,
  TokenUsage,
} from '@/lib/llm/types';

export type StageName = 'stage1' | 'stage2' | 'unknown';

export interface RecordedCall {
  stage: StageName;
  text: string | null;
  finishReason: FinishReason | null;
  usage: TokenUsage | null;
  prefixCache: PrefixCacheStatus | null;
  latencyMs: number;
  /** 例外で終わった呼び出しの情報。 */
  error?: { message: string; kind?: string; status?: number };
}

export interface CallContext<Meta = unknown> {
  /** 呼び出しの記録先（この配列に push する）。 */
  calls: RecordedCall[];
  /** 実行器が付ける任意の情報（問題など）。 */
  meta?: Meta;
}

const storage = new AsyncLocalStorage<CallContext>();

export function withCallContext<T>(context: CallContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(context, fn);
}

export function currentCallContext<Meta = unknown>(): CallContext<Meta> | undefined {
  return storage.getStore() as CallContext<Meta> | undefined;
}

/** リクエストの出力スキーマから Stage を判定する。 */
export function stageOf(request: GenerateRequest): StageName {
  if (request.output.format !== 'json') return 'unknown';
  if (request.output.schema === STAGE1_SCHEMA) return 'stage1';
  if (request.output.schema === STAGE2_SCHEMA) return 'stage2';
  return 'unknown';
}

export interface RecordingOptions {
  now?: () => number;
}

export function createRecordingProvider(inner: LlmProvider, options: RecordingOptions = {}): LlmProvider {
  const now = options.now ?? (() => performance.now());
  return {
    async generate(request) {
      const context = storage.getStore();
      const stage = stageOf(request);
      const started = now();
      try {
        const result = await inner.generate(request);
        context?.calls.push({
          stage,
          text: result.text,
          finishReason: result.finishReason,
          usage: result.usage,
          prefixCache: result.prefixCache?.status ?? null,
          latencyMs: now() - started,
        });
        return result;
      } catch (error) {
        context?.calls.push({
          stage,
          text: null,
          finishReason: null,
          usage: null,
          prefixCache: null,
          latencyMs: now() - started,
          error: {
            message: error instanceof Error ? error.message : String(error),
            ...(error instanceof LlmProviderError
              ? { kind: error.kind, ...(error.status !== undefined ? { status: error.status } : {}) }
              : {}),
          },
        });
        throw error;
      }
    },
  };
}
