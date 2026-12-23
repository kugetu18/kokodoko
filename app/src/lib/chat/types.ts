// チャット API（route と lib/chat の各モジュール）で共有する型定義。
// 副作用や外部ライブラリへの依存を持たない。
import type { Position } from '@/lib/types';
import type { QuestionKind } from './questionKind';

/** LLM への指示文に使う現在地。値は必ずサーバーが読み込んだアンカーから取る。 */
export interface AnchorContext {
  label: string;
  position: Position;
}

/**
 * 来館者の画面がチャット API に送る現在地。アンカーの id だけを送り、
 * サーバーはその id でエリアのアンカーを照合して label・position を自分で読む。
 */
export interface ChatRequestAnchor {
  id: string;
}

/** 来館者への応答に入れる引用。保存先のキーは入れない（タイトルだけ）。 */
export interface Citation {
  title: string;
}

export interface LightweightSpot {
  id: string;
  name: string;
  labels: string[];
  distance?: number;
}

export interface HydratedSpotPayload {
  id: string;
  name: string;
  labels: string[];
  description: string;
  distance?: number;
  // 同名スポットが結果集合内に複数あるときだけ付く「位置の手がかり」。
  // AI が回答文で同名スポットを区別するための材料で、ピン採否（id 照合）には無関係。
  locationHint?: string;
}

export interface Stage1Result {
  spotIds: string[];
  needsKnowledge: boolean;
  /** 質問の種類。ログの集計にだけ使い、Stage2 には渡さない。 */
  questionKind: QuestionKind;
}

export interface AiSpotMention {
  id: string;
  name: string;
}

export interface KnowledgeBlock {
  id: string;
  // 本文の BlobStore キー（KnowledgeDoc.gcsPath）。サーバーの中でだけ使い、来館者への応答（citations）には入れない。
  uri: string;
  title: string;
  body: string;
  // 検索境界の KnowledgeHit.score（実装が定める 0〜1。hybrid は cosine）。
  // 取得不可なら undefined（呼び出し側はスコア足切りで保守的に通す扱い）。
  score?: number;
}

export interface UsageSummary {
  promptTokens: number;
  outputTokens: number;
  thoughtTokens: number;
  toolUseTokens: number;
  cachedTokens: number;
  totalTokens: number;
  /** キャッシュへ書き込んだ入力トークン。値があるときだけキーを出す。 */
  cacheWriteTokens?: number;
  /** true なら推論が outputTokens に含まれている（thoughtTokens は 0）。値があるときだけキーを出す。 */
  reasoningInOutput?: boolean;
}

/** 料金見積りの単価（route が env から読んで渡す）。 */
export interface TokenPrices {
  /** 入力 100 万トークンあたりの単価（USD）。 */
  inputPerMUsd: number;
  /** 出力 100 万トークンあたりの単価（USD）。 */
  outputPerMUsd: number;
  /** キャッシュから読んだ入力 100 万トークンあたりの単価（USD）。未設定ならキャッシュ割引を考慮しない。 */
  cachedInputPerMUsd?: number;
  /** キャッシュへ書き込んだ入力 100 万トークンあたりの単価（USD）。未設定ならキャッシュ割引を考慮しない。 */
  cacheWritePerMUsd?: number;
  /** 円換算の概算レート（1 USD あたりの円）。 */
  usdJpyRate: number;
}
