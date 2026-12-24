'use client';

/**
 * 「足す」「直す」のフォームで共通の入力欄（タブ・施設タイプ・説明）。
 * 施設タイプは、タブが「施設タイプ別」のときだけ出す。「選んでください」には、一度選んだ後は戻せない。
 */
import { useId } from 'react';
import { MAX_LABEL_DESCRIPTION_CHARS } from '@/lib/adminLimits';
import { LABEL_DOMAINS, LABEL_LAYERS } from '@/lib/labelCatalog';
import type { LabelFieldValues } from './labelsDisplay';

interface Props {
  value: LabelFieldValues;
  onChange: (next: LabelFieldValues) => void;
  disabled: boolean;
}

const SELECT_CLASS = 'border border-gray-300 rounded-md px-2 py-1 bg-white disabled:opacity-50';

export default function LabelFields({ value, onChange, disabled }: Props) {
  // 見出しと入力欄を結び付ける id。フォームは同時にいくつも開けるので、部品ごとに別の値にする。
  const idPrefix = useId();
  const layerId = `${idPrefix}-layer`;
  const domainId = `${idPrefix}-domain`;
  const descriptionId = `${idPrefix}-description`;

  return (
    <>
      <div className="flex flex-wrap gap-4">
        <div>
          {/* 必須の印は見た目だけに残し、読み上げには aria-required で伝える */}
          <label htmlFor={layerId} className="block text-xs text-gray-600 mb-0.5">
            タブ <span aria-hidden="true">*</span>
          </label>
          <select
            id={layerId}
            aria-required="true"
            className={SELECT_CLASS}
            value={value.layer}
            onChange={(e) => onChange({ ...value, layer: e.target.value as LabelFieldValues['layer'] })}
            disabled={disabled}
          >
            <option value="" disabled>
              選んでください
            </option>
            {LABEL_LAYERS.map(({ key, label }) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {value.layer === 'domain' && (
          <div>
            <label htmlFor={domainId} className="block text-xs text-gray-600 mb-0.5">
              施設タイプ <span aria-hidden="true">*</span>
            </label>
            <select
              id={domainId}
              aria-required="true"
              className={SELECT_CLASS}
              value={value.domain}
              onChange={(e) => onChange({ ...value, domain: e.target.value as LabelFieldValues['domain'] })}
              disabled={disabled}
            >
              <option value="" disabled>
                選んでください
              </option>
              {LABEL_DOMAINS.map(({ key, label }) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div>
        <label htmlFor={descriptionId} className="block text-xs text-gray-600 mb-0.5">
          説明（任意）
        </label>
        <input
          id={descriptionId}
          type="text"
          className="w-full border border-gray-300 rounded-md px-2 py-1 disabled:opacity-50"
          value={value.description}
          maxLength={MAX_LABEL_DESCRIPTION_CHARS}
          onChange={(e) => onChange({ ...value, description: e.target.value })}
          disabled={disabled}
          placeholder="スポットの編集で、ボタンにマウスを乗せると出る短い説明"
        />
      </div>
    </>
  );
}
