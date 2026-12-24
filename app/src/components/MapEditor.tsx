'use client';

/**
 * 管理画面用のマップエディタ。
 *
 * - マップ画像を表示し、上にスポット・アンカーポイントのピンをオーバーレイする
 * - 右サイドのフォーム＋マップクリックで新規スポット／アンカーを作成
 * - 既存ピンクリックで編集パネルを開き、削除可能
 *
 * すべての座標は内部で px ↔ 正規化座標を相互変換し、保存は正規化（0.0〜1.0）。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  isSpotLabelShown,
  type AnchorPoint,
  type Area,
  type Spot,
  type SpotLabelDefinition,
} from '@/lib/types';
import { createLabelIndex, type LabelIndex } from '@/lib/labelCatalog';
import LabelInput from '@/components/admin/LabelInput';
import { MAX_URL_CHARS } from '@/lib/adminLimits';
import { blobProxyPath } from '@/lib/blob/http';
import AnchorQrModal from '@/components/admin/AnchorQrModal';
import { resolveMapAspectRatio } from '@/components/visitor/hooks/mapGeometry';

type Mode = 'spot' | 'anchor';
type Visibility = 'visible' | 'dim' | 'hidden';

const ZOOM_LEVELS = [1, 1.5, 2, 3] as const;
const DIM_OPACITY = 0.25;

// スポット画像のクライアント事前検証（サーバー /api/spots/[spotId]/image と同条件）。
// 往復前に弾くことで「スポットだけ作成され画像が失敗」する確率を下げる。
const SPOT_IMAGE_ALLOWED_MIME = ['image/png', 'image/jpeg', 'image/webp'];
const SPOT_IMAGE_MAX_BYTES = 10 * 1024 * 1024; // 10 MB

interface SpotFormState {
  name: string;
  // 定番のラベルと自由ラベルが混在する文字列配列。空配列も保存可（任意項目）。
  labels: string[];
  description: string;
  url: string;            // 公式ページ等の外部リンク（任意。空なら保存しない）
  labelVisibility: 'inherit' | 'show' | 'hide'; // ピンの名前の表示（スポットごとの設定）
}

// ピンの名前の表示（スポットごとの設定）の選択肢（フォーム / 一覧行で共用）
const LABEL_VISIBILITY_OPTIONS: {
  value: 'inherit' | 'show' | 'hide';
  label: string;
}[] = [
  { value: 'inherit', label: 'エリアの設定に合わせる' },
  { value: 'show', label: '表示' },
  { value: 'hide', label: '非表示' },
];

// 登録済みスポット一覧の並び替えキー。一覧表示のみに作用し、データ・APIには非影響。
// 'label' は定番の一覧の並び順を「代表ラベル」の基準にし、
// labels の入力順に依存しない安定したソートにする（同じ機能のスポットをまとめて編集できる）。
type SpotSort = 'created' | 'name' | 'label' | 'unset-first';
const SPOT_SORT_OPTIONS: { value: SpotSort; label: string }[] = [
  { value: 'created', label: '登録順' },
  { value: 'name', label: '名前順' },
  { value: 'label', label: 'ラベル順' },
  { value: 'unset-first', label: '画像/URL 未設定を先頭' },
];

/**
 * spot.labels の中で最も若い、定番の一覧の中の順番を返す。'ラベル順' ソートで「代表ラベル」を決める基準。
 * 設備系（トイレ・カフェ…）が若い。定番のラベルが一つも無ければ Infinity（自由ラベルだけのスポットは末尾に寄る）。
 * 書き方だけが違う語は、定番の語と同じ順番になる。
 */
function representativeLabelOrder(labels: readonly string[], catalogIndex: LabelIndex): number {
  return Math.min(...labels.map((label) => catalogIndex.orderOf(label)));
}

interface AnchorFormState {
  label: string;
}

interface Props {
  area: Area;
  initialSpots: Spot[];
  initialAnchors: AnchorPoint[];
  /** 定番のラベルの一覧（並び順どおり）。ラベルの入力欄と「ラベル順」に使う。 */
  labelCatalog: readonly SpotLabelDefinition[];
}

const EMPTY_SPOT_FORM: SpotFormState = {
  name: '',
  labels: [],
  description: '',
  url: '',
  labelVisibility: 'inherit',
};
const EMPTY_ANCHOR_FORM: AnchorFormState = { label: '' };

export default function MapEditor({ area, initialSpots, initialAnchors, labelCatalog }: Props) {
  const [mode, setMode] = useState<Mode>('spot');
  const [spots, setSpots] = useState<Spot[]>(initialSpots);
  const [anchors, setAnchors] = useState<AnchorPoint[]>(initialAnchors);
  const [spotForm, setSpotForm] = useState<SpotFormState>(EMPTY_SPOT_FORM);
  const [anchorForm, setAnchorForm] = useState<AnchorFormState>(EMPTY_ANCHOR_FORM);
  // 直近にマップ上でクリックして「未保存」の位置（赤マーカー）。編集中は当該スポットの現在地を初期値とする
  const [pendingPos, setPendingPos] = useState<{ x: number; y: number } | null>(null);
  // 編集中のスポット ID。null の場合は新規作成モード
  const [editingSpotId, setEditingSpotId] = useState<string | null>(null);
  // 新規作成時に添付する画像。保存ボタン押下 → spotId 確定後に続けてアップロードする。
  // 編集モードは従来どおり SpotImageControl の即アップロードを使うため非対象。
  const [newSpotImage, setNewSpotImage] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // マップ操作補助
  const [zoom, setZoom] = useState<(typeof ZOOM_LEVELS)[number]>(1);
  const [spotVisibility, setSpotVisibility] = useState<Visibility>('visible');
  const [anchorVisibility, setAnchorVisibility] = useState<Visibility>('visible');
  const [spotSort, setSpotSort] = useState<SpotSort>('created');
  // 一覧の名前フィルタ（E）。表示のみに作用し、データ・API には非影響。空なら全件。
  const [spotFilter, setSpotFilter] = useState('');
  // QR モーダルで表示中のアンカー。null のときは非表示。
  const [qrTargetAnchor, setQrTargetAnchor] = useState<AnchorPoint | null>(null);

  // 「ラベル順」で、付いている文字のまま定番の順番を引くための補助
  const catalogIndex = useMemo(() => createLabelIndex(labelCatalog), [labelCatalog]);

  // 登録済みスポット一覧の表示順（一覧のみ。マップ上のピン描画順には影響しない）。
  const sortedSpots = useMemo(() => {
    const list = [...spots];
    switch (spotSort) {
      case 'name':
        return list.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
      case 'label':
        // カタログ順位（代表ラベル）→ 名前 の二段ソート。
        // 同じ機能のスポット（例: トイレを含む全スポット）を連続させ、
        // 「○○ラベルが付いた全部を一気に編集」できるようにする。
        // 自由ラベルのみのスポットは代表順位 Infinity で末尾に寄る。
        return list.sort(
          (a, b) =>
            // 両方とも Infinity だと差は NaN になり、|| の右の名前順に進む
            representativeLabelOrder(a.labels, catalogIndex) -
              representativeLabelOrder(b.labels, catalogIndex) ||
            a.name.localeCompare(b.name, 'ja')
        );
      case 'unset-first':
        // 画像も URL も無い（＝詳細カードが出ない）スポットを先頭に集めて補完を促す。
        // 同グループ内は登録順を維持。
        return list.sort((a, b) => {
          const aUnset = !a.imagePath && !a.url ? 0 : 1;
          const bUnset = !b.imagePath && !b.url ? 0 : 1;
          return aUnset - bUnset || a.createdAt - b.createdAt;
        });
      default:
        return list.sort((a, b) => a.createdAt - b.createdAt);
    }
  }, [spots, spotSort, catalogIndex]);

  // 名前フィルタ適用後の表示リスト（E）。並び替え結果に対して name 部分一致で絞り込む。
  // 表示専用。マップのピン描画は従来どおり全 spots を使うため非影響。
  const visibleSpots = useMemo(() => {
    const q = spotFilter.trim().toLowerCase();
    if (!q) return sortedSpots;
    return sortedSpots.filter((s) => s.name.toLowerCase().includes(q));
  }, [sortedSpots, spotFilter]);

  // ピンの名前の表示のエリア全体の設定は area prop 直参照（編集 UI は外側のページに移動）。
  // 'hide' 以外は undefined ＝ 表示既定として isSpotLabelShown に渡す。
  const areaForLabel = useMemo(
    () => ({ spotLabelDefault: area.spotLabelDefault === 'hide' ? ('hide' as const) : undefined }),
    [area.spotLabelDefault]
  );

  const mapImageUrl = useMemo(
    () => (area.mapImagePath ? blobProxyPath(area.mapImagePath) : null),
    [area.mapImagePath]
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  // マップのスクロール枠（A: 編集開始時に「編集中ピン」を表示域へスクロールする対象）
  const mapScrollRef = useRef<HTMLDivElement | null>(null);
  // スポット名入力（A: 編集開始時にフォーカス。デスクトップではフォーム可視化も兼ねる）
  const nameInputRef = useRef<HTMLInputElement>(null);
  // 右サイド編集パネル（A: モバイル1カラム時に編集開始でフォームを画面内へ）
  const editPanelRef = useRef<HTMLDivElement | null>(null);

  // マップ上のクリック → 正規化座標として記録
  function handleMapClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    setPendingPos({ x, y });
    setError(null);
  }

  async function submitSpot() {
    if (!pendingPos) {
      setError('マップ上をクリックして配置位置を指定してください');
      return;
    }
    if (!spotForm.name.trim()) {
      setError('スポット名は必須です');
      return;
    }
    // labels は任意項目で、空のままでも保存可能。
    // 空だとチャット検索の 1 段目（ラベルでのスポット絞り込み）で拾われない点は LabelInput の警告で運用者に伝えており、
    // 「保存自体は許可、警告のみ」の挙動に揃える。
    setBusy(true);
    setError(null);
    try {
      const payload = {
        name: spotForm.name,
        labels: spotForm.labels,
        description: spotForm.description,
        // 空文字も送る: PATCH 側で空なら url を削除（運用者が外せる）。POST 側は空なら無視。
        url: spotForm.url.trim(),
        labelVisibility: spotForm.labelVisibility,
        position: pendingPos,
      };
      const res = editingSpotId
        ? await fetch(`/api/spots/${editingSpotId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
        : await fetch('/api/spots', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, areaId: area.id }),
          });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'スポット保存に失敗しました');

      if (editingSpotId) {
        setSpots((prev) => prev.map((s) => (s.id === editingSpotId ? data.spot : s)));
      } else {
        // 新規作成成功。画像が選択されていれば spotId 確定後に続けてアップロード。
        // 画像のみ失敗してもスポット作成は成功として扱い（データ損失なし）、警告のみ
        // 表示して一覧の「編集」からの再添付に委ねる。
        let createdSpot: Spot = data.spot;
        let imageWarning: string | null = null;
        if (newSpotImage) {
          try {
            const fd = new FormData();
            fd.append('file', newSpotImage);
            const imgRes = await fetch(`/api/spots/${createdSpot.id}/image`, {
              method: 'POST',
              body: fd,
            });
            const imgData = await imgRes.json();
            if (!imgData.success) {
              throw new Error(imgData.error || '画像のアップロードに失敗しました');
            }
            createdSpot = { ...createdSpot, imagePath: imgData.imagePath as string };
          } catch (e) {
            imageWarning =
              (e instanceof Error ? e.message : '画像のアップロードに失敗しました') +
              '（スポットは作成済みです。一覧の「編集」から画像を再添付できます）';
          }
        }
        setSpots((prev) => [...prev, createdSpot]);
        setNewSpotImage(null);
        if (imageWarning) setError(imageWarning);
      }
      setSpotForm(EMPTY_SPOT_FORM);
      setPendingPos(null);
      setEditingSpotId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  // 既存スポットを編集モードに切り替え。フォームと位置を当該スポットの値で初期化する。
  function startEditSpot(spot: Spot) {
    setMode('spot');
    setEditingSpotId(spot.id);
    setSpotForm({
      name: spot.name,
      labels: spot.labels,
      description: spot.description,
      url: spot.url ?? '',
      labelVisibility: spot.labelVisibility ?? 'inherit',
    });
    setPendingPos(spot.position);
    setError(null);

    // レイアウト確定後に ① 名前欄フォーカス（デスクトップでは
    // フォーム領域内スクロールも兼ねる）② マップの編集中ピンを表示域へ
    // ③ モバイル1カラム時のみ編集パネルを画面内へ。
    requestAnimationFrame(() => {
      nameInputRef.current?.focus();
      const wrap = mapScrollRef.current;
      const content = containerRef.current;
      if (wrap && content) {
        // 正規化座標 → スクロール枠内のピクセル位置。枠の中央に来るよう寄せる。
        wrap.scrollTo({
          left: spot.position.x * content.clientWidth - wrap.clientWidth / 2,
          top: spot.position.y * content.clientHeight - wrap.clientHeight / 2,
          behavior: 'smooth',
        });
      }
      if (window.matchMedia('(max-width: 767px)').matches) {
        editPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }

  function cancelEditSpot() {
    setEditingSpotId(null);
    setSpotForm(EMPTY_SPOT_FORM);
    setPendingPos(null);
    setNewSpotImage(null);
    setError(null);
  }

  async function submitAnchor() {
    if (!pendingPos) {
      setError('マップ上をクリックして配置位置を指定してください');
      return;
    }
    if (!anchorForm.label.trim()) {
      setError('名前を入力してください');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/anchors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          areaId: area.id,
          label: anchorForm.label,
          position: pendingPos,
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'QR アンカーの保存に失敗しました');
      setAnchors((prev) => [...prev, data.anchor]);
      setAnchorForm(EMPTY_ANCHOR_FORM);
      setPendingPos(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  async function deleteSpot(id: string) {
    if (!confirm('このスポットを削除しますか？')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/spots/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      setSpots((prev) => prev.filter((s) => s.id !== id));
      // 編集中のスポットを削除した場合は編集状態を解除
      if (editingSpotId === id) {
        cancelEditSpot();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '削除に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  async function deleteAnchor(id: string) {
    if (!confirm('この QR アンカーを削除しますか？')) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/anchors/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error);
      setAnchors((prev) => prev.filter((a) => a.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : '削除に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  // スポット個別のラベル設定変更（一覧行のクイックトグル）。
  async function setSpotLabelVisibility(id: string, value: 'inherit' | 'show' | 'hide') {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/spots/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ labelVisibility: value }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'ピンの名前の表示の保存に失敗しました');
      setSpots((prev) => prev.map((s) => (s.id === id ? data.spot : s)));
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  // モード切替ボタンが押されたときの状態クリア。useEffect で副作用にすると
  // startEditSpot の更新と競合するため、明示的なハンドラ経由にする。
  function switchMode(next: Mode) {
    setMode(next);
    setPendingPos(null);
    setEditingSpotId(null);
    setSpotForm(EMPTY_SPOT_FORM);
    setAnchorForm(EMPTY_ANCHOR_FORM);
    setNewSpotImage(null);
    setError(null);
  }

  if (!mapImageUrl) {
    return <p className="text-sm text-red-600">マップ画像がアップロードされていません。</p>;
  }

  return (
    <div className="grid gap-6 md:grid-cols-[2fr_1fr]">
      {/* マップ */}
      <div>
        {/* マップ操作バー: 倍率 + 表示・非表示 */}
        <div className="flex flex-wrap gap-x-4 gap-y-2 items-center mb-2 text-xs">
          <div className="flex items-center gap-1">
            <span className="text-gray-600">倍率:</span>
            {ZOOM_LEVELS.map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => setZoom(z)}
                className={`px-2 py-0.5 rounded border ${
                  zoom === z
                    ? 'bg-gray-800 text-white border-gray-800'
                    : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                }`}
              >
                {z}x
              </button>
            ))}
          </div>
          <VisibilityToggle
            label="スポット"
            value={spotVisibility}
            onChange={setSpotVisibility}
            accentColor="#1d4ed8"
          />
          <VisibilityToggle
            label="QR アンカー"
            value={anchorVisibility}
            onChange={setAnchorVisibility}
            accentColor="#15803d"
            shape="square"
          />
        </div>

        {/* スクロール可能ラッパー（拡大時に scrollbar で移動。ドラッグパンは行わない） */}
        <div
          ref={mapScrollRef}
          className="w-full border border-gray-300 rounded-md overflow-auto"
        >
          <div
            ref={containerRef}
            onClick={handleMapClick}
            className="relative select-none cursor-crosshair"
            style={{
              // mapAspectRatio が有効な値なら同じ縦横比、そうでなければ来館者画面と同じ既定値でレイアウト
              aspectRatio: `${resolveMapAspectRatio(area.mapAspectRatio)}`,
              width: `${zoom * 100}%`,
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={mapImageUrl}
              alt={area.name}
              className="absolute inset-0 w-full h-full object-contain pointer-events-none"
              draggable={false}
            />
            {/* スポットピン（編集中のものは表示せず、pendingPos の編集中マーカーで代替） */}
            {spotVisibility !== 'hidden' &&
              spots
                .filter((s) => s.id !== editingSpotId)
                .map((s) => (
                  <Pin
                    key={s.id}
                    x={s.position.x}
                    y={s.position.y}
                    color="#1d4ed8"
                    label={s.name}
                    opacity={spotVisibility === 'dim' ? DIM_OPACITY : 1}
                  />
                ))}
            {/* アンカーピン */}
            {anchorVisibility !== 'hidden' &&
              anchors.map((a) => (
                <Pin
                  key={a.id}
                  x={a.position.x}
                  y={a.position.y}
                  color="#15803d"
                  label={a.label}
                  shape="square"
                  opacity={anchorVisibility === 'dim' ? DIM_OPACITY : 1}
                />
              ))}
            {/* 未保存／編集中ピン（表示・非表示トグルとは独立して常時表示） */}
            {pendingPos && (
              <Pin
                x={pendingPos.x}
                y={pendingPos.y}
                color="#dc2626"
                label={editingSpotId ? '編集中' : '新規（未保存）'}
              />
            )}
          </div>
        </div>
        <p className="text-xs text-gray-600 mt-2">
          {mode === 'spot'
            ? editingSpotId
              ? 'マップ上をクリックして位置を変更（任意）→ 右の「保存」で確定'
              : 'マップ上をクリックしてスポット配置位置を指定 → 右の「保存」で確定'
            : 'マップ上をクリックして QR 設置位置を指定 → 右の「保存」で確定'}
          {zoom > 1 ? '（拡大中：はみ出た部分はスクロールで移動）' : ''}
        </p>
      </div>

      {/* サイド：モード切替 + フォーム + 一覧。
          md 以上は sticky なビューポート高パネルにし、フォーム領域と一覧領域を
          それぞれ独立スクロールにする（D: 保存してもページが動かず、連続編集で
          視点が上下にヨーヨーしない）。md 未満は従来どおり縦積み＋ページスクロール。 */}
      <div
        ref={editPanelRef}
        className="flex flex-col gap-4 md:sticky md:top-4 md:max-h-[calc(100vh-2rem)] md:overflow-hidden"
      >
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => switchMode('spot')}
            className={`flex-1 px-3 py-2 rounded-md text-sm border ${
              mode === 'spot'
                ? 'bg-blue-600 text-white border-blue-600'
                : 'bg-white text-gray-700 border-gray-300'
            }`}
          >
            スポット
          </button>
          <button
            type="button"
            onClick={() => switchMode('anchor')}
            className={`flex-1 px-3 py-2 rounded-md text-sm border ${
              mode === 'anchor'
                ? 'bg-green-700 text-white border-green-700'
                : 'bg-white text-gray-700 border-gray-300'
            }`}
          >
            QR アンカー
          </button>
        </div>

        {error && (
          <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
            {error}
          </div>
        )}

        {/* フォーム領域（D）: SpotForm／画像／エリア全体の設定を含む。md 以上は一覧と
            独立した内部スクロールにし、常に可視。デスクトップでは編集開始時の
            ページ移動が不要になる（名前欄フォーカスでこの領域内のみ調整）。 */}
        <div className="space-y-4 md:flex-[3_1_0%] md:min-h-0 md:overflow-y-auto md:pr-1 pb-2">
        {mode === 'spot' ? (
          <SpotForm
            nameRef={nameInputRef}
            value={spotForm}
            onChange={setSpotForm}
            onSubmit={submitSpot}
            onCancel={editingSpotId ? cancelEditSpot : undefined}
            disabled={busy}
            pending={pendingPos}
            editingName={editingSpotId ? spots.find((s) => s.id === editingSpotId)?.name ?? null : null}
            domain={area.domain}
            labelCatalog={labelCatalog}
          />
        ) : (
          <AnchorForm
            value={anchorForm}
            onChange={setAnchorForm}
            onSubmit={submitAnchor}
            disabled={busy}
            pending={pendingPos}
          />
        )}

        {/* 編集中スポット: 即アップロード（spotId 確定済み）。 */}
        {mode === 'spot' && editingSpotId && (
          <SpotImageControl
            spotId={editingSpotId}
            imagePath={spots.find((s) => s.id === editingSpotId)?.imagePath}
            disabled={busy}
            onChanged={(imagePath) =>
              setSpots((prev) =>
                prev.map((s) => (s.id === editingSpotId ? { ...s, imagePath } : s))
              )
            }
          />
        )}

        {/* 新規作成中: spotId 未確定のため選択のみ保持し、保存後に submitSpot が
            続けてアップロードする（編集時の即アップロードとは別フロー）。 */}
        {mode === 'spot' && !editingSpotId && (
          <NewSpotImageField
            file={newSpotImage}
            onChange={setNewSpotImage}
            disabled={busy}
          />
        )}

        {/* 保存ボタン: SpotForm + 画像欄を一括コミット。
            画像欄の下に置くことで「画像も含めて最終確認 → 保存」の自然な動線にする。
            sticky bottom-0 でフォーム領域の底に張り付け、長いフォーム途中の編集でも
            スクロール不要で保存できるようにする。
            上方向にグラデ背景を敷き、スクロール中に下方のコンテンツが
            ボタン裏に隠れていることを視覚的に伝える。
            最下端までスクロールしたときは通常配置に戻り、画像欄と重ならない
            （フォーム領域コンテナの pb-2 で余白を確保）。 */}
        {mode === 'spot' && (
          <div className="sticky bottom-0 -mx-1 px-1 pt-3 pb-1 bg-gradient-to-t from-white via-white to-transparent">
            <button
              type="button"
              onClick={submitSpot}
              disabled={busy}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white py-2 rounded-md disabled:opacity-50 shadow-md"
            >
              {busy ? '保存中…' : editingSpotId ? '変更を保存' : 'スポットを保存'}
            </button>
          </div>
        )}
        </div>

        {/* 一覧領域（D）: 見出し・並び替え・名前フィルタは固定し、リスト本体のみ
            md 以上で内部スクロール。ページが動かないので連続編集でヨーヨーしない。 */}
        <div className="flex flex-col gap-2 border-t pt-3 md:flex-[2_1_0%] md:min-h-0">
          <div className="flex-none space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                登録済みスポット (
                {spotFilter.trim()
                  ? `${visibleSpots.length} / ${spots.length}`
                  : spots.length}
                )
              </h3>
              <label className="flex items-center gap-1 text-xs text-gray-600">
                並び替え
                <select
                  value={spotSort}
                  onChange={(e) => setSpotSort(e.target.value as SpotSort)}
                  className="border border-gray-300 rounded px-1 py-0.5 text-xs"
                >
                  {SPOT_SORT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {/* E: 名前で絞り込み。表示のみに作用しデータ・API には非影響 */}
            <input
              type="search"
              value={spotFilter}
              onChange={(e) => setSpotFilter(e.target.value)}
              placeholder="名前で絞り込み"
              className="w-full border border-gray-300 rounded px-2 py-1 text-xs"
            />
          </div>
          <div className="md:flex-1 md:min-h-0 md:overflow-y-auto md:pr-1">
          <ul className="space-y-1 text-sm">
            {spots.length === 0 && <li className="text-gray-500">まだありません</li>}
            {spots.length > 0 && visibleSpots.length === 0 && (
              <li className="text-gray-500">
                「{spotFilter.trim()}」に一致するスポットがありません
              </li>
            )}
            {visibleSpots.map((s) => {
              // 現在の実効的な名前の表示（スポットごとの設定→無ければエリア全体の設定）。行のドット色で即判別。
              const labelShown = isSpotLabelShown(s, areaForLabel);
              return (
                <li
                  key={s.id}
                  className={`flex justify-between items-center gap-2 px-1 -mx-1 rounded ${
                    editingSpotId === s.id ? 'bg-amber-50' : ''
                  }`}
                >
                  <span className="truncate">
                    <span
                      className={`inline-block w-2 h-2 rounded-full mr-1 ${
                        labelShown ? 'bg-blue-700' : 'bg-gray-300'
                      }`}
                      title={labelShown ? '名前を表示中' : '名前を非表示'}
                    />
                    {s.name}
                    <span className="text-xs text-gray-500 ml-1">
                      [{s.labels.join(', ') || '-'}]
                    </span>
                  </span>
                  <span className="flex gap-1.5 items-center whitespace-nowrap">
                    <select
                      value={s.labelVisibility ?? 'inherit'}
                      onChange={(e) =>
                        setSpotLabelVisibility(
                          s.id,
                          e.target.value as 'inherit' | 'show' | 'hide'
                        )
                      }
                      disabled={busy}
                      title="ピンの名前の表示（このスポット）"
                      className="border border-gray-300 rounded px-1 py-0.5 text-[11px] bg-white disabled:opacity-50"
                    >
                      <option value="inherit">名前:エリアの設定</option>
                      <option value="show">名前:表示</option>
                      <option value="hide">名前:非表示</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => startEditSpot(s)}
                      className="text-xs text-blue-600 hover:underline"
                      disabled={busy}
                    >
                      編集
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteSpot(s.id)}
                      className="text-xs text-red-600 hover:underline"
                      disabled={busy}
                    >
                      削除
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
          <h3 className="text-sm font-semibold mt-4 mb-2">登録済みの QR アンカー ({anchors.length})</h3>
          <ul className="space-y-1 text-sm">
            {anchors.length === 0 && <li className="text-gray-500">まだありません</li>}
            {anchors.map((a) => (
              <li key={a.id} className="flex justify-between items-center gap-2">
                <span className="truncate">
                  <span className="inline-block w-2 h-2 bg-green-700 mr-1" />
                  {a.label}
                </span>
                <span className="flex gap-2 items-center">
                  <button
                    type="button"
                    onClick={() => setQrTargetAnchor(a)}
                    className="text-xs text-blue-600 hover:underline"
                  >
                    QR表示
                  </button>
                  <a
                    href={`/g/${a.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-blue-600 hover:underline"
                  >
                    URLを開く
                  </a>
                  <button
                    type="button"
                    onClick={() => deleteAnchor(a.id)}
                    className="text-xs text-red-600 hover:underline"
                    disabled={busy}
                  >
                    削除
                  </button>
                </span>
              </li>
            ))}
          </ul>
          </div>
        </div>
      </div>
      {qrTargetAnchor && (
        <AnchorQrModal
          open
          onClose={() => setQrTargetAnchor(null)}
          anchorId={qrTargetAnchor.id}
          anchorLabel={qrTargetAnchor.label}
          url={
            typeof window !== 'undefined'
              ? `${window.location.origin}/g/${qrTargetAnchor.id}`
              : `/g/${qrTargetAnchor.id}`
          }
        />
      )}
    </div>
  );
}

function Pin({
  x,
  y,
  color,
  label,
  shape = 'circle',
  opacity = 1,
}: {
  x: number;
  y: number;
  color: string;
  label: string;
  shape?: 'circle' | 'square';
  opacity?: number;
}) {
  return (
    <div
      className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
      style={{ left: `${x * 100}%`, top: `${y * 100}%`, opacity }}
      aria-label={label}
    >
      <div
        className={`${
          shape === 'square' ? 'rounded-sm' : 'rounded-full'
        } w-3.5 h-3.5 border-2 border-white shadow`}
        style={{ background: color }}
      />
      <div
        className="text-[10px] mt-0.5 px-1 py-0.5 bg-white/90 border border-gray-200 rounded text-gray-800 whitespace-nowrap shadow-sm"
        style={{ transform: 'translateX(-50%)', position: 'absolute', left: '50%', top: '100%' }}
      >
        {label}
      </div>
    </div>
  );
}

/** スポット/アンカーの表示制御セグメンテッドコントロール（表示 / 薄表示 / 非表示） */
function VisibilityToggle({
  label,
  value,
  onChange,
  accentColor,
  shape = 'circle',
}: {
  label: string;
  value: Visibility;
  onChange: (v: Visibility) => void;
  accentColor: string;
  // 地図上の印（Pin）と同じ形にそろえる。スポットは丸、アンカーは四角。
  shape?: 'circle' | 'square';
}) {
  const options: { value: Visibility; label: string }[] = [
    { value: 'visible', label: '表示' },
    { value: 'dim', label: 'うすく表示' },
    { value: 'hidden', label: '非表示' },
  ];
  return (
    <div className="flex items-center gap-1">
      <span
        className={`inline-block w-2 h-2 ${shape === 'square' ? 'rounded-sm' : 'rounded-full'}`}
        style={{ background: accentColor }}
        aria-hidden
      />
      <span className="text-gray-600">{label}:</span>
      <div className="inline-flex rounded border border-gray-300 overflow-hidden">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            className={`px-2 py-0.5 ${
              value === o.value
                ? 'bg-gray-800 text-white'
                : 'bg-white text-gray-700 hover:bg-gray-50'
            } ${o.value !== 'visible' ? 'border-l border-gray-300' : ''}`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function SpotForm({
  value,
  onChange,
  onSubmit,
  onCancel,
  disabled,
  pending,
  editingName,
  nameRef,
  domain,
  labelCatalog,
}: {
  value: SpotFormState;
  onChange: (v: SpotFormState) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  disabled: boolean;
  pending: { x: number; y: number } | null;
  editingName: string | null;
  // A: 編集開始時のフォーカス先（親が保持する名前入力 ref）
  nameRef?: React.RefObject<HTMLInputElement>;
  // ラベル入力 UI の「施設タイプ別」タブの絞り込みに使う（Area.domain）。未設定なら全施設タイプ分を表示。
  domain?: Area['domain'];
  // 定番のラベルの一覧。ラベル入力 UI にそのまま渡す。
  labelCatalog: readonly SpotLabelDefinition[];
}) {
  const isEdit = !!editingName;
  // 単行入力での Enter キー送信（保存ボタンを SpotForm 外へ出した分の代替）。
  // textarea は改行を許すため対象外。
  const handleEnterSubmit = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !disabled) {
      e.preventDefault();
      onSubmit();
    }
  };
  return (
    <div
      className={`space-y-2 text-sm ${isEdit ? 'border-2 border-amber-300 rounded-md p-3 -mx-3 bg-amber-50/50' : ''}`}
    >
      {isEdit && (
        <div className="flex justify-between items-center">
          <span className="text-xs font-semibold text-amber-800">編集中: {editingName}</span>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="text-xs text-gray-600 hover:underline"
              disabled={disabled}
            >
              キャンセル
            </button>
          )}
        </div>
      )}
      <div>
        <label className="block text-xs text-gray-600 mb-0.5">スポット名 *</label>
        <input
          ref={nameRef}
          className="w-full border border-gray-300 rounded-md px-2 py-1"
          value={value.name}
          onChange={(e) => onChange({ ...value, name: e.target.value })}
          onKeyDown={handleEnterSubmit}
        />
      </div>

      <div>
        <label className="block text-xs text-gray-600 mb-0.5">ラベル</label>
        <p className="text-[11px] text-gray-500 mb-1">
          下の一覧から選ぶか、一覧に無い語は自由ラベルで足してください。
          チャットで場所を探すときは、スポットの名前とこのラベルだけを見ます（説明は答えの文を作るときに使います）。
        </p>
        <LabelInput
          value={value.labels}
          onChange={(next) => onChange({ ...value, labels: next })}
          labelCatalog={labelCatalog}
          domain={domain}
          disabled={disabled}
        />
      </div>

      <div>
        <label className="block text-xs text-gray-600 mb-0.5">説明</label>
        <p className="text-[11px] text-gray-500 mb-1">
          AI が答えの文を作るときの材料として使います。営業時間・雰囲気・おすすめなど。
          場所を探すとき（候補に挙げるとき）には使われないので、探してほしい言葉は名前かラベルに入れてください。
        </p>
        <p className="text-[11px] text-amber-700 mb-1">
          ※ 公式ページの URL は、説明ではなく下の「公式ページ URL」欄に書いてください。
          説明に URL があると、AI の費用が増えたり、答えが乱れたりします。
        </p>
        <textarea
          className="w-full border border-gray-300 rounded-md px-2 py-1 h-20"
          value={value.description}
          onChange={(e) => onChange({ ...value, description: e.target.value })}
        />
      </div>

      <div>
        <label className="block text-xs text-gray-600 mb-0.5">公式ページ URL（任意）</label>
        <p className="text-[11px] text-gray-500 mb-1">
          メニュー表・料金など案内文に載せきれない情報の誘導先。来館者がこのスポットの
          ピンをタップした詳細カードに「公式ページ」リンクとして表示されます（http:// か https:// で始まるもの）。
        </p>
        <input
          type="url"
          inputMode="url"
          className="w-full border border-gray-300 rounded-md px-2 py-1"
          value={value.url}
          maxLength={MAX_URL_CHARS}
          onChange={(e) => onChange({ ...value, url: e.target.value })}
          onKeyDown={handleEnterSubmit}
          placeholder="https://example.com/restaurant"
        />
      </div>

      <div>
        <label className="block text-xs text-gray-600 mb-0.5">
          ピンの名前の表示
        </label>
        <p className="text-[11px] text-gray-500 mb-1">
          マップ画像に施設名が既に印字されている地点は「非表示」にすると二重表示を防げます
          （非表示でも、名前は AI の答えとピンをタップしたときの詳細に出ます）。
        </p>
        <select
          className="w-full border border-gray-300 rounded-md px-2 py-1 bg-white"
          value={value.labelVisibility}
          onChange={(e) =>
            onChange({
              ...value,
              labelVisibility: e.target.value as SpotFormState['labelVisibility'],
            })
          }
        >
          {LABEL_VISIBILITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      <div className="text-xs text-gray-600">
        位置: {pending ? '指定済み' : '未指定'}
      </div>
    </div>
  );
}

/**
 * スポット画像のアップロード / 差し替え / 削除（編集中スポット専用）。
 * 任意項目なので未設定状態も正常。配信プレビューは既存プロキシ /api/maps を流用。
 */
function SpotImageControl({
  spotId,
  imagePath,
  disabled,
  onChanged,
}: {
  spotId: string;
  imagePath?: string;
  disabled: boolean;
  onChanged: (imagePath: string | undefined) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 選択ファイルを即アップロード（保存済みスポット前提なので spotId は確定済み）
  async function upload(file: File) {
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`/api/spots/${spotId}/image`, { method: 'POST', body: fd });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'アップロードに失敗しました');
      onChanged(data.imagePath as string);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'アップロードに失敗しました');
    } finally {
      setBusy(false);
    }
  }

  // 画像を外す（詳細カード非表示条件に戻せるようにする）
  async function remove() {
    if (!confirm('この画像を削除しますか？')) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/spots/${spotId}/image`, { method: 'DELETE' });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || '削除に失敗しました');
      onChanged(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : '削除に失敗しました');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border border-gray-200 rounded-md p-3 space-y-2 text-sm">
      <div className="text-xs font-semibold text-gray-700">スポット画像（任意）</div>
      <p className="text-[11px] text-gray-500">
        来館者がこのスポットのピンをタップした詳細カードに表示されます。PNG / JPEG / WebP, 10MB まで（自動で WebP に変換します）。
      </p>
      {imagePath ? (
        <div className="space-y-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={blobProxyPath(imagePath)}
            alt="スポット画像プレビュー"
            className="max-h-32 rounded border border-gray-200 object-contain"
          />
          <button
            type="button"
            onClick={remove}
            disabled={disabled || busy}
            className="block text-xs text-red-600 hover:underline disabled:opacity-50"
          >
            画像を削除
          </button>
        </div>
      ) : (
        <p className="text-[11px] text-gray-500">未設定</p>
      )}
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp"
        disabled={disabled || busy}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void upload(f);
          e.target.value = '';
        }}
        className="block text-xs"
      />
      {busy && <p className="text-[11px] text-gray-500">処理中…</p>}
      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
          {error}
        </div>
      )}
    </div>
  );
}

/**
 * 新規スポット作成時の画像選択（保存ボタン押下後に spotId 確定 → アップロード）。
 * 編集モードの SpotImageControl（即アップロード）とは別フロー。ここでは選択した
 * File を親 State に保持するだけで、実アップロードは submitSpot が担う。
 * クライアント側で MIME / サイズを事前検証し、サーバー往復前に弾く。
 */
function NewSpotImageField({
  file,
  onChange,
  disabled,
}: {
  file: File | null;
  onChange: (f: File | null) => void;
  disabled: boolean;
}) {
  const [error, setError] = useState<string | null>(null);

  // 選択ファイルのローカルプレビュー URL。差し替え／アンマウント時に revoke しリーク防止。
  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  // クライアント事前検証（サーバー条件と同一）。NG はローカルエラー表示のみで親へ渡さない。
  function pick(f: File) {
    if (!SPOT_IMAGE_ALLOWED_MIME.includes(f.type)) {
      setError(`対応形式は PNG / JPEG / WebP です（選んだファイル: ${f.name}）`);
      return;
    }
    if (f.size > SPOT_IMAGE_MAX_BYTES) {
      setError(`ファイルサイズは ${SPOT_IMAGE_MAX_BYTES / 1024 / 1024}MB 以下にしてください`);
      return;
    }
    setError(null);
    onChange(f);
  }

  return (
    <div className="border border-gray-200 rounded-md p-3 space-y-2 text-sm">
      <div className="text-xs font-semibold text-gray-700">スポット画像（任意）</div>
      <p className="text-[11px] text-gray-500">
        保存ボタンを押すとスポット作成後に続けてアップロードされます。PNG / JPEG / WebP, 10MB まで（自動で WebP に変換します）。
      </p>
      {previewUrl ? (
        <div className="space-y-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={previewUrl}
            alt="選択した画像のプレビュー"
            className="max-h-32 rounded border border-gray-200 object-contain"
          />
          <button
            type="button"
            onClick={() => onChange(null)}
            disabled={disabled}
            className="block text-xs text-red-600 hover:underline disabled:opacity-50"
          >
            選択を解除
          </button>
        </div>
      ) : (
        <p className="text-[11px] text-gray-500">未選択</p>
      )}
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp"
        disabled={disabled}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) pick(f);
          e.target.value = '';
        }}
        className="block text-xs"
      />
      {error && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
          {error}
        </div>
      )}
    </div>
  );
}

function AnchorForm({
  value,
  onChange,
  onSubmit,
  disabled,
  pending,
}: {
  value: AnchorFormState;
  onChange: (v: AnchorFormState) => void;
  onSubmit: () => void;
  disabled: boolean;
  pending: { x: number; y: number } | null;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="space-y-2 text-sm"
    >
      <div>
        <label className="block text-xs text-gray-600 mb-0.5">名前 *</label>
        <input
          className="w-full border border-gray-300 rounded-md px-2 py-1"
          value={value.label}
          onChange={(e) => onChange({ label: e.target.value })}
          placeholder="例: 1F正面入口"
        />
      </div>
      <div className="text-xs text-gray-600">
        位置: {pending ? '指定済み' : '未指定'}
      </div>
      <button
        type="submit"
        disabled={disabled}
        className="w-full bg-green-700 hover:bg-green-800 text-white py-2 rounded-md disabled:opacity-50"
      >
        {disabled ? '保存中…' : 'QR アンカーを保存'}
      </button>
    </form>
  );
}
