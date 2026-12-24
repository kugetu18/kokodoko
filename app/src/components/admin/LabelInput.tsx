'use client';

/**
 * スポット編集フォーム用のラベル入力 UI。
 *
 * 定番のラベルのクリック選択と自由ラベル入力を 1 つのフォームにまとめた入力 UI。
 *
 * 構成:
 *   1. 上部: 選択中チップ（× で即削除）
 *   2. 中央: 4 つのタブ（設備・対象者・雰囲気・施設タイプ別）。タブ切替で定番のラベルをクリック選択
 *   3. 下部: 自由ラベル入力（Enter で追加）
 *   4. ガイダンス: ラベル件数・タブごとのバランスの簡易チェック
 *
 * 未実装の拡張候補:
 *   - Alt+1〜5 のタブ直接ジャンプ、矢印キーグリッド移動
 *   - 似た定番ラベルのリアルタイム警告
 *   - 「最近使ったラベル」サジェストバー
 *   - 「前のスポットと同じラベル一式をコピー」ボタン
 *   - 選択中チップの D&D 並び替え
 */

import { useMemo, useState } from 'react';
import { getLabelChipView } from '@/components/admin/labelChip';
import {
  addSelectedLabel,
  isLabelSelected,
  removeSelectedLabel,
  toggleSelectedLabel,
} from '@/components/admin/labelSelection';
import { createLabelIndex, LABEL_DOMAIN_NAMES, LABEL_LAYERS, type LabelIndex } from '@/lib/labelCatalog';
import type { SpotLabelDefinition, SpotLabelDomain, SpotLabelLayer } from '@/lib/types';

/** 推奨ラベル件数の下限・上限。ラベルはチャット検索の主な手がかりなので、少なすぎる・多すぎるを警告する。 */
const RECOMMENDED_MIN = 3;
const RECOMMENDED_MAX = 5;
const TOO_MANY_THRESHOLD = 6;

interface Props {
  /** 現在の labels 値（カタログ語と自由ラベルが混在可能） */
  value: string[];
  /** 親フォームへ次の labels を通知 */
  onChange: (next: string[]) => void;
  /** 定番のラベルの一覧。タブのボタンに並べ、「自由」の印と助言の判定にも使う */
  labelCatalog: readonly SpotLabelDefinition[];
  /** 編集中エリアの施設タイプ。指定すれば「施設タイプ別」タブはこの値のラベルのみ表示 */
  domain?: SpotLabelDomain;
  /** フォーム全体の disabled 状態を伝搬 */
  disabled?: boolean;
}

/**
 * 定番の一覧を layer/domain で絞って返す。
 * domain タブで area.domain が未設定なら全ドメインの語彙を表示する（汎用施設扱い）。
 */
function filterCatalog(
  labelCatalog: readonly SpotLabelDefinition[],
  layer: SpotLabelLayer,
  domain: SpotLabelDomain | undefined
): readonly SpotLabelDefinition[] {
  if (layer !== 'domain') {
    return labelCatalog.filter((c) => c.layer === layer);
  }
  return labelCatalog.filter(
    (c) => c.layer === 'domain' && (domain === undefined || c.domain === domain)
  );
}

export default function LabelInput({
  value,
  onChange,
  labelCatalog,
  domain,
  disabled = false,
}: Props) {
  const [activeLayer, setActiveLayer] = useState<SpotLabelLayer>('equipment');
  const [freeInput, setFreeInput] = useState('');

  // 付いている文字のまま定番の一覧を引くための補助（定番かどうか・どの層か）
  const catalogIndex = useMemo(() => createLabelIndex(labelCatalog), [labelCatalog]);

  // 各層のラベル数バッジ用カウント（タブ表示）
  const layerCounts = useMemo<Record<SpotLabelLayer, number>>(() => {
    return {
      equipment: filterCatalog(labelCatalog, 'equipment', domain).length,
      audience: filterCatalog(labelCatalog, 'audience', domain).length,
      atmosphere: filterCatalog(labelCatalog, 'atmosphere', domain).length,
      domain: filterCatalog(labelCatalog, 'domain', domain).length,
    };
  }, [labelCatalog, domain]);

  // 現在表示中のタブの定番のラベル
  const visibleCatalog = useMemo(
    () => filterCatalog(labelCatalog, activeLayer, domain),
    [labelCatalog, activeLayer, domain]
  );

  /** 定番のラベルのボタン。同じ語が付いていれば全部外し、無ければ足す。 */
  function toggle(label: string) {
    if (disabled) return;
    onChange(toggleSelectedLabel(value, label));
  }

  /** 選択中チップの「×」。押した 1 個だけを外す。 */
  function remove(label: string) {
    if (disabled) return;
    onChange(removeSelectedLabel(value, label));
  }

  /** 自由ラベル入力欄からの追加。Enter / [+ 追加] ボタン共通。 */
  function addFreeLabel(input: string) {
    if (disabled) return;
    // 空の入力や、同じ語がもう付いているときは変わらないので、親へは通知せず入力欄だけ空にする
    const next = addSelectedLabel(value, input);
    if (next !== value) onChange(next);
    setFreeInput('');
  }

  // ガイダンスメッセージの組み立て
  const guidance = buildGuidance(value, catalogIndex);

  return (
    <div className="space-y-2">
      {/* 件数カウンタ */}
      <div className="flex items-center justify-between text-xs text-gray-600">
        <span>
          選択中: <span className="font-semibold">{value.length}</span> /{' '}
          おすすめ {RECOMMENDED_MIN}〜{RECOMMENDED_MAX} 個
        </span>
        {domain && (
          <span className="text-gray-500">
            施設タイプ: <span className="font-medium">{LABEL_DOMAIN_NAMES[domain]}</span>
          </span>
        )}
      </div>

      {/* 選択中チップ表示 */}
      <SelectedChips value={value} catalogIndex={catalogIndex} onRemove={remove} disabled={disabled} />

      {/* 定番のラベルの選択（4 つのタブ） */}
      <div className="border border-gray-200 rounded-md">
        <div role="tablist" className="flex border-b border-gray-200 bg-gray-50">
          {LABEL_LAYERS.map((tab) => {
            const isActive = activeLayer === tab.key;
            const count = layerCounts[tab.key];
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveLayer(tab.key)}
                disabled={disabled}
                className={`px-3 py-1.5 text-xs border-r border-gray-200 last:border-r-0 ${
                  isActive
                    ? 'bg-white font-semibold text-gray-900'
                    : 'text-gray-600 hover:bg-white'
                }`}
              >
                {tab.label}{' '}
                <span className="text-[10px] text-gray-500">[{count}]</span>
              </button>
            );
          })}
        </div>
        <div className="p-2 flex flex-wrap gap-1.5">
          {visibleCatalog.length === 0 ? (
            <p className="text-xs text-gray-500">このタブのラベルはありません。</p>
          ) : (
            visibleCatalog.map((def) => {
              const selected = isLabelSelected(value, def.value);
              return (
                <button
                  key={def.value}
                  type="button"
                  title={def.description}
                  onClick={() => toggle(def.value)}
                  disabled={disabled}
                  className={`px-2 py-1 text-xs rounded-md border transition-colors ${
                    selected
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-white border-gray-300 text-gray-700 hover:border-blue-400'
                  }`}
                >
                  {selected ? '✓ ' : ''}
                  {def.label}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* 自由ラベル入力 */}
      <div className="space-y-1">
        <label className="block text-xs text-gray-600">
          自由ラベル（一覧に無い語を追加）
        </label>
        <div className="flex gap-1">
          <input
            type="text"
            className="flex-1 border border-gray-300 rounded-md px-2 py-1 text-sm"
            value={freeInput}
            onChange={(e) => setFreeInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && freeInput.trim().length > 0) {
                e.preventDefault();
                addFreeLabel(freeInput);
              }
            }}
            disabled={disabled}
            placeholder="例: ○○祭限定、キリン、夜の写真映え"
          />
          <button
            type="button"
            onClick={() => addFreeLabel(freeInput)}
            disabled={disabled || freeInput.trim().length === 0}
            className="px-3 py-1 text-xs border border-gray-300 rounded-md bg-white hover:bg-gray-50 disabled:opacity-50"
          >
            + 追加
          </button>
        </div>
      </div>

      {/* ガイダンス（recall 低下リスクの可視化） */}
      {guidance.length > 0 && (
        <ul className="text-[11px] space-y-0.5">
          {guidance.map((g, idx) => (
            <li
              key={idx}
              className={g.severity === 'warn' ? 'text-amber-700' : 'text-gray-500'}
            >
              {g.severity === 'warn' ? '⚠️' : 'ℹ️'} {g.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 選択中チップ表示。定番のラベルと自由ラベルを区別表示する。
 * 並び順は選択順（onChange 配列の順）を保つ。
 */
function SelectedChips({
  value,
  catalogIndex,
  onRemove,
  disabled,
}: {
  value: string[];
  catalogIndex: LabelIndex;
  onRemove: (label: string) => void;
  disabled: boolean;
}) {
  if (value.length === 0) {
    return (
      <div className="text-xs text-gray-500 border border-dashed border-gray-300 rounded-md px-2 py-2">
        まだラベルが付いていません。一覧から選ぶか、自由ラベルを追加してください。
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-1 border border-gray-200 rounded-md p-2">
      {value.map((v) => {
        const { isCatalog, display, badge } = getLabelChipView(v, catalogIndex);
        return (
          <span
            key={v}
            className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded ${
              isCatalog
                ? 'bg-blue-50 border border-blue-200 text-blue-900'
                : 'bg-gray-100 border border-gray-300 text-gray-700'
            }`}
          >
            {badge !== null && (
              <span className="text-[10px] leading-none px-1 py-0.5 rounded bg-gray-300 text-gray-700">
                {badge}
              </span>
            )}
            {display}
            <button
              type="button"
              onClick={() => onRemove(v)}
              disabled={disabled}
              aria-label={`${display} を削除`}
              className="text-gray-500 hover:text-red-600 leading-none"
            >
              ×
            </button>
          </span>
        );
      })}
    </div>
  );
}

interface GuidanceEntry {
  severity: 'info' | 'warn';
  message: string;
}

/**
 * ラベルの件数と層バランスから、運用者へのガイダンスを簡易判定する。
 * 警告 = recall 低下リスクが構造的にあるケース、info = 行き過ぎ注意のみ。
 */
function buildGuidance(value: string[], catalogIndex: LabelIndex): GuidanceEntry[] {
  const entries: GuidanceEntry[] = [];
  if (value.length === 0) {
    entries.push({
      severity: 'warn',
      message:
        'ラベルが無いと、名前で聞かれたとき以外はチャットで見つかりません。一覧に合う語が無ければ、自由ラベルで特徴を 1 つ以上付けてください。',
    });
    return entries;
  }
  if (value.length < RECOMMENDED_MIN) {
    entries.push({
      severity: 'warn',
      message: `${RECOMMENDED_MIN} 個以上がおすすめです（チャットで見つかりやすくなります）`,
    });
  } else if (value.length >= TOO_MANY_THRESHOLD) {
    entries.push({
      severity: 'info',
      message: '多めです。本当に全部関連するか見直してください。',
    });
  }

  // 層分布チェック（設備系のみで対象者/雰囲気が空なら recall を落とす典型）
  let hasEquipment = false;
  let hasAudience = false;
  let hasAtmosphere = false;
  let domainCount = 0;
  for (const v of value) {
    const layer = catalogIndex.find(v)?.layer;
    if (layer === 'equipment') hasEquipment = true;
    else if (layer === 'audience') hasAudience = true;
    else if (layer === 'atmosphere') hasAtmosphere = true;
    else if (layer === 'domain') domainCount += 1;
  }
  if (hasEquipment && !hasAudience && !hasAtmosphere) {
    entries.push({
      severity: 'warn',
      message:
        '「対象者」か「雰囲気」のラベルも 1 つ以上付けるのがおすすめです（チャットで見つかりやすくなります）',
    });
  }
  if (domainCount >= 3) {
    entries.push({
      severity: 'info',
      message: '「施設タイプ別」のラベルは、主なものだけに絞ってください（多すぎると案内がぶれます）。',
    });
  }
  return entries;
}
