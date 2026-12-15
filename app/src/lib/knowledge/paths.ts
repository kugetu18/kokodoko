/**
 * ナレッジの BlobStore キーの規則（純関数）。
 *
 * - 本文: `knowledge/{areaId}/{docId}.txt`
 * - 索引への取り込みに使う metadata: `knowledge-meta/{areaId}/{docId}.jsonl`
 *
 * `knowledge-meta/` 配下のキー構成は、地図配信の拒否ルール（app/api/maps/[...path]）が前提にしているので変えない。
 */

/** 本文のキーとして受け付ける形（`knowledge/` で始まり `.txt` で終わる）。 */
const TEXT_KEY_PATTERN = /^knowledge\/(.+)\.txt$/;

/** 本文のキー。 */
export function buildTextPath(areaId: string, docId: string): string {
  return `knowledge/${areaId}/${docId}.txt`;
}

/**
 * 本文のキーから metadata のキーを導く。
 * `knowledge/{areaId}/{docId}.txt` を想定する。`knowledge/{docId}.txt` のようにエリアの階層が無いキーも、同じ規則で変換する。
 * `/^knowledge\/.+\.txt$/` に当たらないキーは null を返す（`areas/…/*.txt` や `knowledge/…/*.md` のように
 * 片方だけ当たるキーも含む。導いたキーが本文や配信対象のキーと重ならないようにするため）。
 */
export function metadataPathOf(textKey: string): string | null {
  const match = TEXT_KEY_PATTERN.exec(textKey);
  return match ? `knowledge-meta/${match[1]}.jsonl` : null;
}

/**
 * ナレッジ本文の最大文字数。索引のレコード（knowledgeIndex）は本文を複製して持ち、Firestore の 1 文書は 1 MiB までなので、
 * 超える本文は route で 400 にする。再ランクが使うのは先頭 800 文字だけなので、この上限で検索の質は落ちない。
 */
export const MAX_CONTENT_CHARS = 50_000;

/** 本文が上限を超えたときの利用者向けの文言。 */
export const CONTENT_TOO_LONG_MESSAGE = '本文は 50,000 文字以内にしてください';

/**
 * ナレッジのタイトルの最大文字数。索引のレコードの text は `${title}\n\n${content}\n` で、BM25 の title（先頭行）と
 * 埋め込みの先頭部分にも使われるので、極端に長いタイトルは route で 400 にする。
 */
export const MAX_TITLE_CHARS = 200;

/** タイトルが上限を超えたときの利用者向けの文言。 */
export const TITLE_TOO_LONG_MESSAGE = 'タイトルは 200 文字以内にしてください';
