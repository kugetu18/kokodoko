import type {
  AnchorPoint,
  Area,
  KnowledgeDoc,
  Position,
  Spot,
  SpotLabelDomain,
} from '@/lib/types';
import type { AddedLabelsDocument } from '@/lib/labelCatalog';
import type { KnowledgeIndexRecord, KnowledgeIndexStore } from '@/lib/search/types';

/** update / incrementSpotsRevision で対象が存在しない場合に投げる。 */
export class NotFoundError extends Error {
  constructor(
    readonly entity: 'area' | 'spot' | 'anchorPoint' | 'knowledgeDoc',
    readonly id: string,
  ) {
    super(`${entity} not found: ${id}`);
    this.name = 'NotFoundError';
  }
}

/** 一覧のフィルタ。現状のクエリは areaId の等価条件だけなので、それだけを持つ。 */
export interface ByAreaFilter {
  areaId?: string;
}

/*
 * Patch 型の規約（全 Repository 共通）:
 *   - キー省略 / undefined … 据え置き
 *   - null                  … フィールド削除（Firestore では FieldValue.delete()）
 *   - それ以外              … その値で上書き
 * 必須フィールドは null を許さない（削除できない）。id / areaId / createdAt は不変なので含めない。
 */

export interface AreaPatch {
  name?: string;
  mapImagePath?: string | null;
  mapAspectRatio?: number | null;
  fallbackMessage?: string | null;
  fallbackSpotId?: string | null;
  domain?: SpotLabelDomain | null;
  spotLabelDefault?: 'hide' | null;
  // spotsRevision は incrementSpotsRevision でのみ変更する
}

export interface AreaRepository {
  /** 存在しなければ null。normalizeArea 済みを返す。 */
  get(id: string): Promise<Area | null>;
  /** 全件。createdAt 昇順、同値なら id 昇順。normalizeArea 済み。 */
  list(): Promise<Area[]>;
  /** id をキーに丸ごと保存する（既存なら置き換え）。トップレベルの undefined のキーは保存しない（ネストした値は対象外）。 */
  save(area: Area): Promise<void>;
  /** 部分更新して、更新後の値（normalize 済み）を返す。存在しなければ NotFoundError。 */
  update(id: string, patch: AreaPatch): Promise<Area>;
  /** spotsRevision をアトミックに +1 する。存在しなければ NotFoundError。 */
  incrementSpotsRevision(id: string): Promise<void>;
  /**
   * エリアと、areaId が一致する spots / anchorPoints を一括で削除する。
   * Firestore 実装は 1 つの WriteBatch で行う（現状と同じく全か無か。500 操作の上限も現状と同じ）。
   * 削除した件数を返す。エリアが存在しなくても例外にしない。
   */
  deleteCascade(id: string): Promise<{ spots: number; anchorPoints: number }>;
}

export interface SpotPatch {
  name?: string;
  labels?: string[];
  description?: string;
  position?: Position;
  url?: string | null;
  imagePath?: string | null;
  /** 'inherit' は保存しない。エリア既定に戻すときは null（フィールド削除）。 */
  labelVisibility?: 'show' | 'hide' | null;
}

export interface SpotRepository {
  get(id: string): Promise<Spot | null>;
  /** createdAt 昇順、同値なら id 昇順。normalizeSpot 済み。 */
  list(filter?: ByAreaFilter): Promise<Spot[]>;
  save(spot: Spot): Promise<void>;
  update(id: string, patch: SpotPatch): Promise<Spot>;
  /** 存在しなくても例外にしない（Firestore の delete と同じ）。 */
  delete(id: string): Promise<void>;
}

export interface AnchorPointRepository {
  get(id: string): Promise<AnchorPoint | null>;
  /** createdAt 昇順、同値なら id 昇順。 */
  list(filter?: ByAreaFilter): Promise<AnchorPoint[]>;
  save(anchor: AnchorPoint): Promise<void>;
  delete(id: string): Promise<void>;
}

export interface KnowledgeDocPatch {
  title?: string;
  gcsPath?: string;
  areaId?: string;
  syncStatus?: KnowledgeDoc['syncStatus'];
  syncedAt?: number | null;
  syncError?: string | null;
}

export interface KnowledgeDocRepository {
  get(id: string): Promise<KnowledgeDoc | null>;
  /** createdAt 降順、同値なら id 昇順。normalizeKnowledgeDoc 済み。 */
  list(filter?: ByAreaFilter): Promise<KnowledgeDoc[]>;
  save(doc: KnowledgeDoc): Promise<void>;
  update(id: string, patch: KnowledgeDocPatch): Promise<KnowledgeDoc>;
  delete(id: string): Promise<void>;
}

/**
 * ハイブリッド検索の索引レコードの保存先。形（レコード・メソッド）は search/types.ts が定める。
 * ここでは型を複製せず、そのまま Repositories に載せる。
 * 保存先は KnowledgeDoc とは別のコレクション（ベクトルを管理画面の一覧に載せないため）。
 */
export type KnowledgeIndexRepository = KnowledgeIndexStore;
export type { KnowledgeIndexRecord };

/**
 * チャットの切り替え（期限つきのオン）と 1 日の受付数を持つ文書の、正しい形。
 * 書き込みはこの形だけを使う。意味と判定の決まりは lib/chatControl/policy.ts が持つ。
 */
export interface ChatControlRecord {
  /** この時刻（ミリ秒）までオン。オフにするときは 0 を書く（項目は消さない）。 */
  enabledUntil?: number;
  /** 最後にオンにした時刻（表示用）。 */
  enabledAt?: number;
  /** 最後に切り替えた時刻（表示用）。 */
  updatedAt?: number;
  /** usageCount がどの日の数か（日本時間の YYYY-MM-DD）。 */
  usageDate?: string;
  /** usageDate の日に受け付けた質問の数。 */
  usageCount?: number;
  /** 1 日の上限。無ければコードの既定値を使う。 */
  dailyLimit?: number;
}

/**
 * 保存されている生の文書。手で直された場合などに形が崩れていることがあるため、値は unknown として読む
 * （判定する側が型を確かめ、おかしければ閉じる側に倒す）。
 */
export type RawChatControlRecord = Record<string, unknown>;

/**
 * 来館者 1 人（Cookie の番号 1 つ）の、1 日の質問の数を持つ文書の正しい形。
 * 置き場所は来館者の番号ごとに 1 つ。意味と判定の決まりは lib/chatControl/policy.ts が持つ。
 */
export interface VisitorUsageRecord {
  /** usageCount がどの日の数か（日本時間の YYYY-MM-DD）。 */
  usageDate?: string;
  /** usageDate の日に受け付けた質問の数。 */
  usageCount?: number;
  /** 自動削除（Firestore の TTL）のための時刻。判定には使わない。 */
  expireAt?: Date;
}

/** 保存されている来館者の生の文書。チャットの切り替えの文書と同じく、値は unknown として読む。 */
export type RawVisitorUsageRecord = Record<string, unknown>;

/** transact の change が返す値。write に書いた項目だけを保存し、result をそのまま transact の戻り値にする。 */
export interface ChatControlChange<T> {
  /** 保存する項目（merge）。省略・空・undefined だけのときは何も書かない。項目を消す操作は持たない。 */
  write?: ChatControlRecord;
  /**
   * 来館者の文書に保存する項目（merge）。扱いは write と同じ。
   * 来館者の文書を change に渡したとき（visitor が undefined でないとき）だけ書ける。それ以外で書こうとしたら例外にする。
   */
  visitorWrite?: VisitorUsageRecord;
  result: T;
}

/** transact で、来館者の文書も同じトランザクションで読み書きするときの指定。 */
export interface VisitorUsageTarget {
  /** 来館者の番号（文書 ID）。呼び出し側が形を確かめた UUID だけを渡す。 */
  id: string;
  /**
   * この要求でサーバーが発行したばかりの番号か。true なら文書が無いと分かっているので、読まずに null として change に渡す。
   * 来館者が送ってきた番号には使わない（中身を確かめずに 0 から数えてしまうため）。
   */
  isNew: boolean;
  /**
   * チャットの切り替えの文書を見て、来館者の文書が要るかを決める。false なら来館者の文書は読まず、change には undefined を渡す。
   * change と同じく、競合のたびに呼び直されるので同期の純粋な関数にする。
   */
  shouldRead(current: RawChatControlRecord | null): boolean;
}

/** チャットの切り替えの文書（1 つだけ）と、来館者ごとの文書の保存先。 */
export interface ChatControlRepository {
  /** 無ければ null。正規化しない生の値の複製を返す。 */
  get(): Promise<RawChatControlRecord | null>;
  /**
   * 文書を読み、change が返した write の項目だけを書く。読みと書きの間に他の書き込みは入らない。
   * Firestore 実装では競合のたびに change が呼び直される（最初の 1 回を含めて最大 5 回）ため、
   * change は同期の純粋な関数にする（ログを出したり外の状態を変えたりしない）。
   * 読み書きに失敗したとき・change が投げたときは何も書かずに例外を投げる。
   *
   * visitor を渡すと、チャットの切り替えの文書を読んだ後、visitor.shouldRead が true のときだけ来館者の文書も読み、
   * change の 2 つ目の引数に渡す（文書が無ければ null、読まなかったときは undefined）。
   * 来館者の文書への書き込み（visitorWrite）も同じトランザクションで確定する。
   */
  transact<T>(
    change: (current: RawChatControlRecord | null, visitor?: RawVisitorUsageRecord | null) => ChatControlChange<T>,
    visitor?: VisitorUsageTarget,
  ): Promise<T>;
}

/**
 * 管理画面で足した定番のラベルの、保存されている生の文書。手で直された場合などに形が崩れていることがあるため、
 * 値は unknown として読む（読み方の決まりは lib/labelCatalog.ts が持つ）。
 */
export type RawAddedLabelsRecord = Record<string, unknown>;

/** 足したラベルの transact の change が返す値。result をそのまま transact の戻り値にする。 */
export interface LabelCatalogChange<T> {
  /** 次に保存する一覧の全体と更新日時。items は丸ごと置き換わる。省略したときは何も書かない（文書も作らない）。 */
  write?: AddedLabelsDocument;
  result: T;
}

/** 管理画面で足した定番のラベルの文書（全エリア共通で 1 つだけ）の保存先。 */
export interface LabelCatalogRepository {
  /** 無ければ null。正規化しない生の値の複製を返す。 */
  get(): Promise<RawAddedLabelsRecord | null>;
  /**
   * 文書を読み（無ければ null）、change が write を返したときだけ書く。読みと書きの間に他の書き込みは入らない。
   * Firestore 実装では競合のたびに change が呼び直される（最初の 1 回を含めて最大 5 回）ため、
   * change は同期の純粋な関数にする（ログを出したり、番号や時刻を作ったりしない）。
   * 読み書きに失敗したとき・change が投げたときは何も書かずに例外を投げる。
   */
  transact<T>(change: (current: RawAddedLabelsRecord | null) => LabelCatalogChange<T>): Promise<T>;
}

export interface Repositories {
  areas: AreaRepository;
  spots: SpotRepository;
  anchorPoints: AnchorPointRepository;
  knowledgeDocs: KnowledgeDocRepository;
  knowledgeIndex: KnowledgeIndexRepository;
  chatControl: ChatControlRepository;
  labelCatalog: LabelCatalogRepository;
}
