'use client';

/**
 * 定番のラベルを足すフォーム。
 * 入力の検査は保存する側（API）が行い、断られたときはその文言を出して、入力した内容を残す。
 */
import { useId, useState } from 'react';
import { MAX_LABEL_CHARS } from '@/lib/adminLimits';
import LabelFields from './LabelFields';
import { EMPTY_LABEL_FIELDS } from './labelsDisplay';
import { useLabelRequest } from './useLabelRequest';

interface Props {
  /** 最初から入れておく名前（運用モニタリングの「定番に足す」から来たとき）。無ければ空文字。 */
  initialName: string;
  /** 一覧を変えてよい状態か。false の間はフォームを使えなくする。 */
  canChange: boolean;
}

export default function AddLabelForm({ initialName, canChange }: Props) {
  // 見出しと入力欄を結び付ける id。name は付けない（画面の準備前に送信されると、入力内容が URL に載ってしまうため）。
  const nameId = useId();
  const [name, setName] = useState(initialName);
  const [fields, setFields] = useState(EMPTY_LABEL_FIELDS);
  const [addedName, setAddedName] = useState<string | null>(null);
  const { busy, ownBusy, error, send } = useLabelRequest();
  const disabled = busy || !canChange;
  const fieldsDisabled = ownBusy || !canChange;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (disabled) return;
    setAddedName(null);
    const ok = await send({
      method: 'POST',
      body: {
        value: name,
        layer: fields.layer,
        description: fields.description,
        // 施設タイプは、施設タイプ別のときだけ送る（タブを選び直した後に、前の選択が残っていることがあるため）。
        ...(fields.layer === 'domain' ? { domain: fields.domain || null } : {}),
      },
    });
    if (!ok) return;
    setAddedName(name.trim());
    setName('');
    setFields(EMPTY_LABEL_FIELDS);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-2 text-sm">
      <div>
        {/* 必須の印は見た目だけに残し、読み上げには aria-required で伝える */}
        <label htmlFor={nameId} className="block text-xs text-gray-600 mb-0.5">
          名前（{MAX_LABEL_CHARS} 文字まで） <span aria-hidden="true">*</span>
        </label>
        <input
          id={nameId}
          type="text"
          aria-required="true"
          className="w-full border border-gray-300 rounded-md px-2 py-1 disabled:opacity-50"
          value={name}
          maxLength={MAX_LABEL_CHARS}
          onChange={(e) => setName(e.target.value)}
          disabled={fieldsDisabled}
          placeholder="例: 夜の写真映え"
        />
      </div>
      <LabelFields value={fields} onChange={setFields} disabled={fieldsDisabled} />
      {error && (
        <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
          {error}
        </div>
      )}
      {addedName !== null && (
        <div role="status" className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-md p-2">
          「{addedName}」を足しました。スポットの編集画面で選べます（開いたままの編集画面には、読み込み直すと出ます）。
        </div>
      )}
      <button
        type="submit"
        disabled={disabled}
        className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md disabled:opacity-50"
      >
        足す
      </button>
    </form>
  );
}
