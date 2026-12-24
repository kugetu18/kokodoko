/**
 * 定番のラベルの画面の、文言と送る内容を組み立てる純粋な関数。
 */
import type { AddedLabel, LabelPatch } from '@/lib/labelCatalog';
import type { SpotLabelDomain, SpotLabelLayer } from '@/lib/types';
import type { AddedLabelEntry, LabelsView } from './loadLabelsView';

/** フォームの、名前を除く入力の値。選んでいない選択欄は空文字。 */
export interface LabelFieldValues {
  layer: SpotLabelLayer | '';
  domain: SpotLabelDomain | '';
  description: string;
}

/** 何も選んでいない・入れていない状態。 */
export const EMPTY_LABEL_FIELDS: LabelFieldValues = { layer: '', domain: '', description: '' };

/** 今のラベルの値を、フォームの値にする。 */
export function toFieldValues({ layer, domain, description }: AddedLabel): LabelFieldValues {
  return { layer, domain: domain ?? '', description: description ?? '' };
}

/**
 * 変更できないときに画面の上に出す文言。変更できるなら null。
 * これが null でない間は、足す・直す・消すのボタンをどれも押せなくする。
 */
export function describeBlockedReason({ catalogFailed, invalidCount }: LabelsView): string | null {
  if (catalogFailed) {
    return '足した定番を読めませんでした。足す・直す・消すは、どれもできません。画面を読み込み直してください。';
  }
  if (invalidCount > 0) return `読めない項目が ${invalidCount} 個あります。直るまで変更できません`;
  return null;
}

/** 付いているスポットの数の文言。 */
export function describeSpotCount(spotCount: number | null): string {
  return spotCount === null ? 'スポットの数は不明' : `スポット ${spotCount} か所`;
}

/** 消す前の確かめの文言。付いている数と、消した後にスポットのラベルがどう見えるかを伝える。 */
export function deleteConfirmMessage(entry: AddedLabelEntry, spotCount: number): string {
  const question = `「${entry.label.value}」を消しますか？`;
  if (spotCount === 0) return `${question}\nこのラベルが付いているスポットはありません。`;
  const after = entry.staysInCatalog
    ? '同じ語が定番に残るので、スポットのラベルの見え方は変わりません。'
    : 'スポットのラベルは消えずに残り、「自由」の印が付きます。';
  return `${question}\nこのラベルは、${spotCount} か所のスポットに付いています。${after}`;
}

/**
 * 直すときに送る内容。変えた項目だけを入れる（ほかの画面で同時に直した項目を、古い値で戻さないため）。
 * 何も変えていなければ null。組み合わせの誤りは保存する側が断るので、ここでは見ない。
 */
export function buildLabelPatch(label: AddedLabel, fields: LabelFieldValues): LabelPatch | null {
  const before = toFieldValues(label);
  const patch: LabelPatch = {};
  if (fields.layer !== '' && fields.layer !== before.layer) patch.layer = fields.layer;
  // 施設タイプは、施設タイプ別のときだけ送る（ほかのタブへ移すと、保存する側で自動で消える）。
  if (fields.layer === 'domain' && fields.domain !== '' && fields.domain !== before.domain) patch.domain = fields.domain;
  const description = fields.description.trim();
  if (description !== before.description) patch.description = description || null;
  return Object.keys(patch).length > 0 ? patch : null;
}
