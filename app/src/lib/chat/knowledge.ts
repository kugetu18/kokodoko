// 来館者チャットのナレッジ取得: 検索境界（KnowledgeSearch）→ Repository のメタ → BlobStore の本文。
// 検索の失敗（KnowledgeSearchError）は呼び出し側に投げる（chat は 500 にする）。
// メタ・本文の読み込みに失敗した文書は warn を残して除外する。
// メタと本文の読み込みは合わせて KNOWLEDGE_LOAD_TIMEOUT_MS で打ち切り、間に合わなかった文書も同じく warn を残して除外する
// （Firestore の get と GCS の download には中断の口が無いので、待つのをやめるだけで、裏の読み込みは続く）。
// 所要時間（検索・メタ・本文）は options.timing に書く（ログ用）。
import { getBlobStore, getText } from '@/lib/blob';
import { getRepositories } from '@/lib/data';
import { logger } from '@/lib/logger';
import { getKnowledgeSearch, type KnowledgeHit } from '@/lib/search';
import type { KnowledgeDoc } from '@/lib/types';
import type { Citation, KnowledgeBlock } from './types';

/** 検索で取る上位件数。 */
export const KNOWLEDGE_PAGE_SIZE = 3;
/** Stage2 に渡す本文の最大文字数。 */
export const KNOWLEDGE_SNIPPET_MAX_CHARS = 800;
/** メタと本文の読み込み（合わせて）の上限（ミリ秒）。 */
export const KNOWLEDGE_LOAD_TIMEOUT_MS = 10_000;

/** ナレッジ取得の所要時間（ミリ秒）。終わった段階だけが入る。 */
export interface KnowledgeTiming {
  searchMs?: number;
  metaMs?: number;
  bodyMs?: number;
}

export interface KnowledgeLoadOptions {
  /** 所要時間の書き込み先（ログ用）。例外で終わったときも、それまでに測れた分は書かれている。 */
  timing?: KnowledgeTiming;
  /** 現在時刻（ミリ秒）。既定は Date.now。 */
  now?: () => number;
}

/** 読み込みの時間切れ。warn の reason を書き分けるために使う。 */
class KnowledgeLoadTimeoutError extends Error {
  constructor() {
    super(`knowledge load timed out after ${KNOWLEDGE_LOAD_TIMEOUT_MS}ms`);
    this.name = 'KnowledgeLoadTimeoutError';
  }
}

/** 失敗の warn に足す項目（時間切れのときだけ reason を付ける）。 */
function failureFields(e: unknown): Record<string, unknown> {
  return {
    error: e instanceof Error ? e.message : String(e),
    ...(e instanceof KnowledgeLoadTimeoutError ? { reason: 'timeout' } : {}),
  };
}

/**
 * 質問でナレッジを検索し、本文付きのブロックにして返す。
 * areaId があればそのエリアと全エリア共通のものだけ、無ければ全件が対象。
 */
export async function searchKnowledgeForArea(
  message: string,
  areaId: string | undefined,
  options: KnowledgeLoadOptions = {}
): Promise<KnowledgeBlock[]> {
  const text = message.trim();
  if (!text) return [];
  const now = options.now ?? Date.now;
  const startedAt = now();
  let hits: KnowledgeHit[];
  try {
    hits = await getKnowledgeSearch().search({
      text,
      areaId: areaId || undefined,
      limit: KNOWLEDGE_PAGE_SIZE,
    });
  } finally {
    if (options.timing) options.timing.searchMs = now() - startedAt;
  }
  if (hits.length === 0) return [];
  return loadKnowledgeBlocks(hits, options);
}

/**
 * 検索ヒットをメタ（Repository）と本文（BlobStore）で肉付けする。順序はヒットの順。
 * メタが無い文書は黙って除外し、メタ・本文の読み込みに失敗した文書は warn を残して除外する。
 * uri は本文の BlobStore キー（doc.gcsPath）。サーバーの中でだけ使い、来館者への応答には入れない。
 */
export async function loadKnowledgeBlocks(
  hits: readonly KnowledgeHit[],
  options: KnowledgeLoadOptions = {}
): Promise<KnowledgeBlock[]> {
  const now = options.now ?? Date.now;
  // メタと本文で共有する打ち切り。どちらの読み込みも、これより先に終わらなければ時間切れとして除外する。
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new KnowledgeLoadTimeoutError()), KNOWLEDGE_LOAD_TIMEOUT_MS);
  });
  // どの読み込みも先に終われば expired は誰にも待たれずに reject するので、未処理の reject にしない。
  expired.catch(() => {});
  const withinLimit = <T>(promise: Promise<T>): Promise<T> => {
    promise.catch(() => {});
    return Promise.race([promise, expired]);
  };

  try {
    const metaStartedAt = now();
    const docs = await Promise.all(
      hits.map(async (hit) => {
        try {
          const doc = await withinLimit(getRepositories().knowledgeDocs.get(hit.docId));
          if (!doc) return null;
          return { hit, doc };
        } catch (e) {
          await logger.warn({
            event: 'chat.knowledge_meta_load_failed',
            docId: hit.docId,
            ...failureFields(e),
          });
          return null;
        }
      })
    );
    if (options.timing) options.timing.metaMs = now() - metaStartedAt;

    const bodyStartedAt = now();
    const blocks = await Promise.all(
      docs.map(async (entry): Promise<KnowledgeBlock | null> => {
        if (!entry) return null;
        try {
          const body = await withinLimit(loadKnowledgeBody(entry.doc));
          return {
            id: entry.doc.id,
            uri: entry.doc.gcsPath,
            title: entry.doc.title,
            body: body.slice(0, KNOWLEDGE_SNIPPET_MAX_CHARS),
            ...(typeof entry.hit.score === 'number' ? { score: entry.hit.score } : {}),
          };
        } catch (e) {
          await logger.warn({
            event: 'chat.knowledge_body_load_failed',
            docId: entry.doc.id,
            gcsPath: entry.doc.gcsPath,
            ...failureFields(e),
          });
          return null;
        }
      })
    );
    if (options.timing) options.timing.bodyMs = now() - bodyStartedAt;
    return blocks.filter((b): b is KnowledgeBlock => b !== null);
  } finally {
    clearTimeout(timer);
  }
}

/** 本文を BlobStore から読み、タイトル接頭辞と末尾の改行を除く。無ければ throw。 */
export async function loadKnowledgeBody(doc: KnowledgeDoc): Promise<string> {
  const raw = await getText(getBlobStore(), doc.gcsPath);
  if (raw === null) throw new Error('knowledge body not found');
  return stripKnowledgeTitle(raw, doc.title);
}

/**
 * 保存形式（`${title}\n\n${body}\n`）からタイトル接頭辞を外し、末尾の改行をすべて除く。
 * knowledge/[id] の本文表示とは末尾改行の扱いが違うので、共通化しない。
 */
export function stripKnowledgeTitle(raw: string, title: string): string {
  const prefix = `${title}\n\n`;
  const stripped = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
  return stripped.replace(/\n+$/, '');
}

/**
 * 関連度がしきい値未満のブロックを除く。
 * スコアが取れない（undefined）ブロックは保守的に通す。
 */
export function filterByRelevance(
  blocks: readonly KnowledgeBlock[],
  threshold: number
): KnowledgeBlock[] {
  return blocks.filter((b) => b.score === undefined || b.score >= threshold);
}

/**
 * 来館者への応答の citations（タイトルだけ）。本文の保存先のキー（uri）は、保存先の内部の作りを見せないよう返さない。
 * タイトルが空の文書は、示す名前が無いので一覧に出さない。
 */
export function toCitations(blocks: readonly KnowledgeBlock[]): Citation[] {
  // 保存先の記録が壊れていてタイトルが文字列でない場合も、例外にせず一覧から外す
  return blocks
    .filter((b) => typeof b.title === 'string' && b.title.trim().length > 0)
    .map((b) => ({ title: b.title }));
}
