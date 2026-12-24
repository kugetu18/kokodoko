'use client';

/**
 * 管理画面で足したラベル 1 個の行。付いているスポットの数と、「直す」「消す」を出す。
 * 名前は直せない（変えるとスポットのラベルとずれるので、消して足し直してもらう）。
 */
import { useState } from 'react';
import { LABEL_DOMAIN_NAMES, LABEL_LAYERS } from '@/lib/labelCatalog';
import LabelFields from './LabelFields';
import { buildLabelPatch, deleteConfirmMessage, describeSpotCount, toFieldValues } from './labelsDisplay';
import type { AddedLabelEntry } from './loadLabelsView';
import { useLabelRequest } from './useLabelRequest';

interface Props {
  entry: AddedLabelEntry;
  /** 一覧を変えてよい状態か。false の間は「直す」「消す」を押せなくする。 */
  canChange: boolean;
  /** 「直す」を出すか。コードに入った分は、消すことしかできない。 */
  editable: boolean;
  /** タブの名前も出すか（タブごとに分けていない一覧で使う）。 */
  showLayer: boolean;
}

export default function AddedLabelRow({ entry, canChange, editable, showLayer }: Props) {
  const { label, spotCount } = entry;
  // 編集中のフォームの値。編集していなければ null。
  const [fields, setFields] = useState<ReturnType<typeof toFieldValues> | null>(null);
  const { busy, ownBusy, error, clearError, send } = useLabelRequest();
  const disabled = busy || !canChange;

  // タブ（要るときだけ）と施設タイプの名前。
  const places = [
    ...(showLayer ? LABEL_LAYERS.filter(({ key }) => key === label.layer).map((layer) => layer.label) : []),
    ...(label.domain ? [LABEL_DOMAIN_NAMES[label.domain]] : []),
  ];

  // 変えた項目だけを送る。何も変えていなければ、送らずに閉じる。
  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (disabled || !fields) return;
    const patch = buildLabelPatch(label, fields);
    if (!patch || (await send({ method: 'PATCH', labelId: label.id, body: patch }))) closeEdit();
  }

  // 前の操作（消すなど）の失敗の文が残っていると、直すのに失敗したように見えるので消す。
  function openEdit() {
    clearError();
    setFields(toFieldValues(label));
  }

  function closeEdit() {
    setFields(null);
    clearError();
  }

  // 付いている数を見せて確かめてから消す。数が分からない間は、確かめられないので消せない。
  async function handleDelete() {
    if (disabled || spotCount === null) return;
    if (!confirm(deleteConfirmMessage(entry, spotCount))) return;
    await send({ method: 'DELETE', labelId: label.id });
  }

  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex flex-wrap justify-between items-baseline gap-x-4 gap-y-1">
        <div className="min-w-0">
          <span className="font-medium break-words">{label.value}</span>
          {places.length > 0 && <span className="ml-2 text-xs text-gray-500">{places.join('・')}</span>}
          {label.description && <p className="text-xs text-gray-500 break-words">{label.description}</p>}
        </div>
        <div className="flex items-center gap-3 whitespace-nowrap">
          <span className="text-xs text-gray-500">{describeSpotCount(spotCount)}</span>
          {/* ボタンの文言はどの行も同じなので、読み上げ用に名前を含める */}
          {editable && (
            <button
              type="button"
              onClick={openEdit}
              disabled={disabled || fields !== null}
              aria-label={`「${label.value}」を直す`}
              className="text-xs text-blue-600 hover:underline disabled:opacity-50"
            >
              直す
            </button>
          )}
          <button
            type="button"
            onClick={handleDelete}
            disabled={disabled || spotCount === null}
            aria-label={`「${label.value}」を消す`}
            className="text-xs text-red-600 hover:underline disabled:opacity-50"
          >
            消す
          </button>
        </div>
      </div>

      {fields && (
        <form onSubmit={handleSave} className="mt-3 border-t border-gray-100 pt-3 space-y-2">
          <LabelFields value={fields} onChange={setFields} disabled={ownBusy || !canChange} />
          <p className="text-xs text-gray-500">名前は変えられません。変えたいときは、消してから足し直してください。</p>
          <div className="flex gap-2 justify-end">
            <button
              type="button"
              onClick={closeEdit}
              disabled={ownBusy}
              className="text-xs px-3 py-1 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              キャンセル
            </button>
            <button
              type="submit"
              disabled={disabled}
              className="text-xs px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-md disabled:opacity-50"
            >
              変更を保存
            </button>
          </div>
        </form>
      )}
      {error && (
        <div role="alert" className="mt-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
          {error}
        </div>
      )}
    </li>
  );
}
