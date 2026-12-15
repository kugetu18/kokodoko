import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, isInvalidEnvNumber } from './env';

afterEach(() => {
  vi.unstubAllEnvs();
});

// vi.stubEnv は undefined を渡すと変数を削除する。
function unset(...names: string[]) {
  for (const name of names) vi.stubEnv(name, undefined);
}

describe('env: 遅延評価', () => {
  it('モジュールを読み込むだけでは env を読まない（getter を呼ぶまで throw しない）', async () => {
    unset('LLM_MODEL');
    vi.stubEnv('LLM_EFFORT', 'xhigh');
    vi.resetModules();
    const mod = await import('./env');
    expect(() => mod.env.llmModel).toThrow('LLM_MODEL');
    expect(() => mod.env.llmEffort).toThrow('LLM_EFFORT');
  });

  it('getter は呼ぶたびに現在の env を読む', () => {
    vi.stubEnv('LLM_PROVIDER', 'openai');
    expect(env.llmProvider).toBe('openai');
    vi.stubEnv('LLM_PROVIDER', 'anthropic');
    expect(env.llmProvider).toBe('anthropic');
  });
});

describe('env: LLM の選択', () => {
  it('llmProvider: 未設定・空白は gemini、値は検証せず trim と小文字化だけして返す', () => {
    unset('LLM_PROVIDER');
    expect(env.llmProvider).toBe('gemini');
    vi.stubEnv('LLM_PROVIDER', '  ');
    expect(env.llmProvider).toBe('gemini');
    vi.stubEnv('LLM_PROVIDER', ' anthropic\n');
    expect(env.llmProvider).toBe('anthropic');
    vi.stubEnv('LLM_PROVIDER', ' Gemini ');
    expect(env.llmProvider).toBe('gemini');
    vi.stubEnv('LLM_PROVIDER', 'unknown-provider');
    expect(env.llmProvider).toBe('unknown-provider');
  });

  it('llmModel: 未設定・空白は throw、値は trim して返す', () => {
    unset('LLM_MODEL');
    expect(() => env.llmModel).toThrow('LLM_MODEL');
    vi.stubEnv('LLM_MODEL', '   ');
    expect(() => env.llmModel).toThrow('LLM_MODEL');
    vi.stubEnv('LLM_MODEL', 'claude-sonnet-4-5\n');
    expect(env.llmModel).toBe('claude-sonnet-4-5');
  });

  it('llmEffort: 未設定・空白は none、有効な値はそのまま、不正は throw', () => {
    unset('LLM_EFFORT');
    expect(env.llmEffort).toBe('none');
    vi.stubEnv('LLM_EFFORT', ' ');
    expect(env.llmEffort).toBe('none');
    vi.stubEnv('LLM_EFFORT', 'medium');
    expect(env.llmEffort).toBe('medium');
    vi.stubEnv('LLM_EFFORT', 'xhigh');
    expect(() => env.llmEffort).toThrow('LLM_EFFORT');
  });

  it.each([
    ['openAiApiKey', 'OPENAI_API_KEY'],
    ['anthropicApiKey', 'ANTHROPIC_API_KEY'],
  ] as const)('%s: 未設定は throw、値は trim して返す', (getter, name) => {
    unset(name);
    expect(() => env[getter]).toThrow(name);
    vi.stubEnv(name, 'sk-test\n');
    expect(env[getter]).toBe('sk-test');
  });

  it.each([
    ['openAiBaseUrl', 'OPENAI_BASE_URL'],
    ['anthropicBaseUrl', 'ANTHROPIC_BASE_URL'],
  ] as const)('%s: 未設定・空白は undefined、値は trim して返す', (getter, name) => {
    unset(name);
    expect(env[getter]).toBeUndefined();
    vi.stubEnv(name, '  ');
    expect(env[getter]).toBeUndefined();
    vi.stubEnv(name, ' https://example.test/v1 ');
    expect(env[getter]).toBe('https://example.test/v1');
  });
});

describe('env: コスト見積りの単価・為替', () => {
  const priceGetters = [
    ['llmPriceInputPerMUsd', 'LLM_PRICE_INPUT_PER_M_USD'],
    ['llmPriceOutputPerMUsd', 'LLM_PRICE_OUTPUT_PER_M_USD'],
    ['llmPriceCachedInputPerMUsd', 'LLM_PRICE_CACHED_INPUT_PER_M_USD'],
    ['llmPriceCacheWritePerMUsd', 'LLM_PRICE_CACHE_WRITE_PER_M_USD'],
  ] as const;

  it.each(priceGetters)('%s: 未設定・空白は undefined', (getter, name) => {
    unset(name);
    expect(env[getter]).toBeUndefined();
    vi.stubEnv(name, '  ');
    expect(env[getter]).toBeUndefined();
  });

  it.each(priceGetters)('%s: 数値（0 を含む）はそのまま返す', (getter, name) => {
    vi.stubEnv(name, ' 2.5 ');
    expect(env[getter]).toBe(2.5);
    vi.stubEnv(name, '0');
    expect(env[getter]).toBe(0);
  });

  it.each(priceGetters)('%s: 数値でない値・負の値は不正として返す（throw しない）', (getter, name) => {
    vi.stubEnv(name, 'abc');
    const notNumber = env[getter];
    expect(isInvalidEnvNumber(notNumber)).toBe(true);
    expect(notNumber).toEqual({ invalid: true, name, raw: 'abc', reason: 'not_a_number' });

    vi.stubEnv(name, '-1');
    const negative = env[getter];
    expect(isInvalidEnvNumber(negative)).toBe(true);
    expect(negative).toEqual({ invalid: true, name, raw: '-1', reason: 'negative' });

    vi.stubEnv(name, 'Infinity');
    expect(isInvalidEnvNumber(env[getter])).toBe(true);
  });

  it('isInvalidEnvNumber: 数値と undefined は不正ではない', () => {
    expect(isInvalidEnvNumber(1)).toBe(false);
    expect(isInvalidEnvNumber(0)).toBe(false);
    expect(isInvalidEnvNumber(undefined)).toBe(false);
  });

  it('costEstimateUsdJpy: 未設定・空白は 150、値があればそれ、不正は不正として返す', () => {
    unset('COST_ESTIMATE_USD_JPY');
    expect(env.costEstimateUsdJpy).toBe(150);
    vi.stubEnv('COST_ESTIMATE_USD_JPY', ' ');
    expect(env.costEstimateUsdJpy).toBe(150);
    vi.stubEnv('COST_ESTIMATE_USD_JPY', '155.5');
    expect(env.costEstimateUsdJpy).toBe(155.5);
    vi.stubEnv('COST_ESTIMATE_USD_JPY', '-3');
    expect(env.costEstimateUsdJpy).toEqual({
      invalid: true,
      name: 'COST_ESTIMATE_USD_JPY',
      raw: '-3',
      reason: 'negative',
    });
  });
});

describe('env: 実装のセレクタ', () => {
  it.each([
    ['dataStore', 'DATA_STORE', 'firestore'],
    ['blobStore', 'BLOB_STORE', 'gcs'],
    ['knowledgeSearch', 'KNOWLEDGE_SEARCH', 'hybrid'],
    ['logQuery', 'LOG_QUERY', 'cloud-logging'],
  ] as const)('%s: 未設定・空白は %s の既定 "%s"、値は trim して小文字にし、値域は検証しない', (getter, name, defaultValue) => {
    unset(name);
    expect(env[getter]).toBe(defaultValue);
    vi.stubEnv(name, '  ');
    expect(env[getter]).toBe(defaultValue);
    vi.stubEnv(name, ' Memory\n');
    expect(env[getter]).toBe('memory');
    vi.stubEnv(name, 'Unknown-Value');
    expect(env[getter]).toBe('unknown-value');
  });
});

describe('env: 接続先', () => {
  it.each([
    ['firestoreProjectId', 'FIRESTORE_PROJECT_ID'],
    ['gcsBucket', 'GCS_BUCKET'],
    ['vertexSearchProjectId', 'VERTEX_SEARCH_PROJECT_ID'],
    ['geminiProjectId', 'GEMINI_PROJECT_ID'],
    ['geminiLocation', 'GEMINI_LOCATION'],
    ['logGcpProjectId', 'LOG_GCP_PROJECT_ID'],
  ] as const)('%s: 未設定・空白は throw、値は trim して返す', (getter, name) => {
    unset(name);
    expect(() => env[getter]).toThrow(name);
    vi.stubEnv(name, '   ');
    expect(() => env[getter]).toThrow(name);
    vi.stubEnv(name, ' value-1\n');
    expect(env[getter]).toBe('value-1');
  });

  it('required のエラー文言は環境変数の設定ファイルに依存しない', () => {
    unset('GCS_BUCKET');
    expect(() => env.gcsBucket).toThrow('GCS_BUCKET が未設定です。環境変数（.env.local など）を確認してください。');
  });

  it('vertexSearchBucket: 未設定・空白は undefined、値は trim して返す', () => {
    unset('VERTEX_SEARCH_BUCKET');
    expect(env.vertexSearchBucket).toBeUndefined();
    vi.stubEnv('VERTEX_SEARCH_BUCKET', '  ');
    expect(env.vertexSearchBucket).toBeUndefined();
    vi.stubEnv('VERTEX_SEARCH_BUCKET', ' bucket-1 ');
    expect(env.vertexSearchBucket).toBe('bucket-1');
  });

  it('logServiceName: 未設定・空白は kokodoko、値は trim して返す', () => {
    unset('LOG_SERVICE_NAME');
    expect(env.logServiceName).toBe('kokodoko');
    vi.stubEnv('LOG_SERVICE_NAME', ' ');
    expect(env.logServiceName).toBe('kokodoko');
    vi.stubEnv('LOG_SERVICE_NAME', ' my-service ');
    expect(env.logServiceName).toBe('my-service');
  });
});

describe('env: knowledgeMinScore', () => {
  it('未設定・空白は 0.5', () => {
    unset('KNOWLEDGE_MIN_SCORE');
    expect(env.knowledgeMinScore).toBe(0.5);
    vi.stubEnv('KNOWLEDGE_MIN_SCORE', '  ');
    expect(env.knowledgeMinScore).toBe(0.5);
  });

  it('数値（0 を含む）はそのまま返す', () => {
    vi.stubEnv('KNOWLEDGE_MIN_SCORE', ' 0.8 ');
    expect(env.knowledgeMinScore).toBe(0.8);
    vi.stubEnv('KNOWLEDGE_MIN_SCORE', '0');
    expect(env.knowledgeMinScore).toBe(0);
  });

  it('1 は返し、数値でない値・負の値・1 を超える値は、既定に戻さず throw する', () => {
    vi.stubEnv('KNOWLEDGE_MIN_SCORE', '1');
    expect(env.knowledgeMinScore).toBe(1);
    vi.stubEnv('KNOWLEDGE_MIN_SCORE', 'abc');
    expect(() => env.knowledgeMinScore).toThrow(
      'KNOWLEDGE_MIN_SCORE は 0 以上 1 以下の数値で指定してください（現在値: "abc"）。',
    );
    vi.stubEnv('KNOWLEDGE_MIN_SCORE', '-0.1');
    expect(() => env.knowledgeMinScore).toThrow(
      'KNOWLEDGE_MIN_SCORE は 0 以上 1 以下の数値で指定してください（現在値: "-0.1"）。',
    );
    vi.stubEnv('KNOWLEDGE_MIN_SCORE', ' 5 ');
    expect(() => env.knowledgeMinScore).toThrow(
      'KNOWLEDGE_MIN_SCORE は 0 以上 1 以下の数値で指定してください（現在値: "5"）。',
    );
    vi.stubEnv('KNOWLEDGE_MIN_SCORE', '1.01');
    expect(() => env.knowledgeMinScore).toThrow('0 以上 1 以下の数値');
  });
});

describe('env: embeddingProvider', () => {
  it('未設定・空白は undefined（既定値なし）', () => {
    unset('EMBEDDING_PROVIDER');
    expect(env.embeddingProvider).toBeUndefined();
    vi.stubEnv('EMBEDDING_PROVIDER', '   ');
    expect(env.embeddingProvider).toBeUndefined();
  });

  it('設定されていれば trim して小文字にした生の値を返す（値域は検証しない）', () => {
    vi.stubEnv('EMBEDDING_PROVIDER', ' Gemini ');
    expect(env.embeddingProvider).toBe('gemini');
    vi.stubEnv('EMBEDDING_PROVIDER', 'NONE');
    expect(env.embeddingProvider).toBe('none');
    vi.stubEnv('EMBEDDING_PROVIDER', 'whatever');
    expect(env.embeddingProvider).toBe('whatever');
  });
});

describe('env: embeddingModel', () => {
  it('未設定・空白は undefined', () => {
    unset('EMBEDDING_MODEL');
    expect(env.embeddingModel).toBeUndefined();
    vi.stubEnv('EMBEDDING_MODEL', '  ');
    expect(env.embeddingModel).toBeUndefined();
  });

  it('trim のみで、小文字にはしない', () => {
    vi.stubEnv('EMBEDDING_MODEL', ' Gemini-Embedding-001 ');
    expect(env.embeddingModel).toBe('Gemini-Embedding-001');
  });
});

describe('env: embeddingDimensions', () => {
  it('未設定・空白は undefined', () => {
    unset('EMBEDDING_DIMENSIONS');
    expect(env.embeddingDimensions).toBeUndefined();
    vi.stubEnv('EMBEDDING_DIMENSIONS', '  ');
    expect(env.embeddingDimensions).toBeUndefined();
  });

  it('正の整数はそのまま返す', () => {
    vi.stubEnv('EMBEDDING_DIMENSIONS', ' 768 ');
    expect(env.embeddingDimensions).toBe(768);
  });

  it('数値でない・0・負・小数は throw する', () => {
    for (const raw of ['abc', '0', '-3', '1.5', 'Infinity']) {
      vi.stubEnv('EMBEDDING_DIMENSIONS', raw);
      expect(() => env.embeddingDimensions).toThrow(
        `EMBEDDING_DIMENSIONS は正の整数で指定してください（現在値: "${raw}"）。`,
      );
    }
  });
});

describe('env: 管理画面の Google ログイン', () => {
  it.each([
    ['adminOAuthClientId', 'ADMIN_OAUTH_CLIENT_ID'],
    ['adminOAuthClientSecret', 'ADMIN_OAUTH_CLIENT_SECRET'],
    ['adminSessionSecret', 'ADMIN_SESSION_SECRET'],
    ['adminAllowedEmails', 'ADMIN_ALLOWED_EMAILS'],
    ['appOrigin', 'APP_ORIGIN'],
  ] as const)('%s: 未設定・空白は throw せず undefined、値は trim して返す', (getter, name) => {
    unset(name);
    expect(env[getter]).toBeUndefined();
    vi.stubEnv(name, '   ');
    expect(env[getter]).toBeUndefined();
    vi.stubEnv(name, ' value-1\n');
    expect(env[getter]).toBe('value-1');
  });
});

// 来館者ごと（Cookie の番号ごと）の回数の上限の読み取り。
describe('env: チャットのレート制限', () => {
  const rateLimitGetters = [
    ['chatRateLimitPerMinute', 'CHAT_RATE_LIMIT_PER_MINUTE', 5],
    ['chatRateLimitPerDay', 'CHAT_RATE_LIMIT_PER_DAY', 30],
  ] as const;

  it.each(rateLimitGetters)('%s: 未設定・空白は既定値 %s', (getter, name, defaultValue) => {
    unset(name);
    expect(env[getter]).toBe(defaultValue);
    vi.stubEnv(name, '   ');
    expect(env[getter]).toBe(defaultValue);
    vi.stubEnv(name, '');
    expect(env[getter]).toBe(defaultValue);
  });

  it.each(rateLimitGetters)('%s: 前後空白は trim し、0 は制限なしの意味でそのまま返す', (getter, name) => {
    vi.stubEnv(name, ' 20 ');
    expect(env[getter]).toBe(20);
    vi.stubEnv(name, '7\n');
    expect(env[getter]).toBe(7);
    vi.stubEnv(name, '0');
    expect(env[getter]).toBe(0);
  });

  it.each(rateLimitGetters)('%s: 数値でない・負・小数は、既定に戻さず throw する', (getter, name) => {
    for (const raw of ['abc', '-1', '1.5', 'Infinity', 'NaN']) {
      vi.stubEnv(name, raw);
      expect(() => env[getter]).toThrow(`${name} は 0 以上の整数で指定してください（現在値: "${raw}"）。`);
    }
    // 現在値の表示は trim 後の値。
    vi.stubEnv(name, ' -3 ');
    expect(() => env[getter]).toThrow(`${name} は 0 以上の整数で指定してください（現在値: "-3"）。`);
  });
});
