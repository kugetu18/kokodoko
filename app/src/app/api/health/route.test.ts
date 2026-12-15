import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setRepositoriesForTest } from '@/lib/data';
import type { Repositories } from '@/lib/data/types';
import { __setLlmProviderForTest } from '@/lib/llm';
import type { LlmProvider } from '@/lib/llm/types';
import { GET, HEAD } from './route';

/** 何かのプロパティに触れた時点で throw する偽実装（DB・LLM を呼ばないことの確認用） */
function throwingProxy<T extends object>(label: string): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      throw new Error(`${label} must not be touched: ${String(prop)}`);
    },
  });
}

beforeEach(() => {
  // ホストの env に依存しないよう、空にする（空は未設定として読まれる）
  for (const name of [
    'LLM_PROVIDER',
    'LLM_MODEL',
    'LLM_EFFORT',
    'OPENAI_API_KEY',
    'OPENAI_BASE_URL',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'KNOWLEDGE_MIN_SCORE',
    'DATA_STORE',
    'BLOB_STORE',
    'KNOWLEDGE_SEARCH',
    'LOG_QUERY',
    'FIRESTORE_PROJECT_ID',
    'GCS_BUCKET',
    'GEMINI_PROJECT_ID',
    'GEMINI_LOCATION',
    'LOG_GCP_PROJECT_ID',
  ]) {
    vi.stubEnv(name, '');
  }
});

afterEach(() => {
  __setRepositoriesForTest(null);
  __setLlmProviderForTest(null);
  vi.unstubAllEnvs();
});

describe('GET /api/health', () => {
  it('200 で { status: "ok" } だけを返す', async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('Cache-Control: no-store と Content-Type: application/json を付ける', () => {
    const res = GET();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  it('env をすべて空にしても 200', async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('DB と LLM が呼ばれたら throw する偽実装を入れても 200（呼ばない）', async () => {
    __setRepositoriesForTest(throwingProxy<Repositories>('repositories'));
    __setLlmProviderForTest(throwingProxy<LlmProvider>('llm'));
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});

describe('route.ts のソース', () => {
  // route.ts は何も import しないので、偽実装を差し込んでも経路が無く、上の Proxy のテストは常に通る。
  // DB・LLM・env に触れないことは、ソースに依存が無いことで担保する。
  it("'@/lib/' や '@/' からの import と process.env を含まない（DB・LLM・env に触れない）", () => {
    const source = readFileSync(new URL('./route.ts', import.meta.url), 'utf8');
    expect(source).not.toContain("from '@/lib/");
    expect(source).not.toContain("from '@/");
    expect(source).not.toContain('process.env');
  });
});

describe('HEAD /api/health', () => {
  it('200 で本文なし、GET と同じヘッダー', async () => {
    const res = HEAD();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  it('DB と LLM が呼ばれたら throw する偽実装を入れても 200', async () => {
    __setRepositoriesForTest(throwingProxy<Repositories>('repositories'));
    __setLlmProviderForTest(throwingProxy<LlmProvider>('llm'));
    expect(HEAD().status).toBe(200);
  });
});
