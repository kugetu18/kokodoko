'use client';

/**
 * 来館者画面。
 *
 *  - マップ描画 / パン / ピンチ: MapCanvas
 *  - 番号付きピン（spots 配列順 = ① ② ③ …）: NumberedPin
 *  - 検索結果はボトムシート（AnswerSheet）で表示: 3 スナップ
 *  - 検索送信時に hidden → peek 自動上昇、スケルトンで応答を待つ
 *  - マップ背景タップで expanded → peek にスナップ
 *  - 詳細カード表示中はシート操作を無効化
 *  - 検索バーは上部のクリーム色の帯（ヘッダ）内に格納される SearchBar。入力モード ↔ 結果モード
 *    の 2 段切替。帯はマップ領域とは分離されたヘッダで、浮遊カードではない。
 *  - 番号付きチップ ↔ ピンの双方向リンク: チップタップで pan + 強発光、
 *    ピンタップでチップに smooth scroll + 短時間フラッシュ
 *  - ボトムシート: AnswerSheet の中身を単一ツリー化し、peek でも本文の冒頭を
 *    チラ見せ（下端フェード）して「開けば続きが読める」と直感的に伝える。ヘッダの開閉
 *    ボタン（∧/∨）で peek ⇔ expanded ⇔ hidden を確実に切り替え。hidden は「最小化」
 *    （検索結果は保持）で、結果の破棄は SearchBar の戻る矢印 / × に集約している。
 *  - マップ可視領域: マップは画面全体に大きく描画し（横長マップは初期 cover zoom）、
 *    SearchBar / AnswerSheet に隠れた端はユーザーが全方向ドラッグで覗ける（MapCanvas の
 *    scroll content 上下左右に「画面半分」の透明スペーサーで余地を作る）。自動でマップを
 *    動かすのは「初期マウント / 検索クリア時のアンカー中央配置」と「チップタップ時のピン
 *    中央 pan」のみで、検索結果の非同期到着では動かさない。
 *    シート hidden 時は検索結果保持中に左下へ復活ピルを出して peek へ戻せるようにする。
 *  - 詳細カード予告: 詳細カードを開ける（画像 or URL あり）スポットは、ピン右上 ⓘ
 *    サブバッジ + チップ末尾 ⓘ マークで予告。詳細カードはピンタップ専用に統一し、
 *    チップタップは pan + 強発光のみ（操作モデル: ピンタップ = 詳細を開く唯一の入口）。
 *  - 言語: 日本語と英語。最初の言語はサーバーが端末の設定から決めて initialLocale で渡す（サーバーと
 *    ブラウザーの描画をそろえる）。切り替えは画面の中の状態だけで、保存しない（Cookie・localStorage・URL を使わない）。
 *    切り替えでは辞書（Context）と lang を差し替えるだけで、部品を作り直さない。入力中の文字・検索結果・
 *    シートの開き具合・地図の位置・ロゴの最初の動きは、そのまま残る。
 *    スポット名・ラベル・現在地の名前などの登録した文字は、登録した日本語のまま出す（名前だけを出す所には lang="ja" を付ける）。
 *    回答の言語は、質問の言語に合わせるサーバーの仕組みのままで、画面の言語では変えない。
 *
 * area の自己同定は CurrentLocationPin のラベル（「いま: {anchor.label}」）に集約し、
 * 上部ヘッダ（area.name の帯）は設けない。
 */

import { useMemo, useRef, useState } from 'react';
import {
  SPOT_CATEGORIES,
  type AnchorPoint,
  type Area,
  type Spot,
} from '@/lib/types';
import { blobProxyPath } from '@/lib/blob/http';
import type { ChatRequestAnchor } from '@/lib/chat/types';
import MapCanvas from './visitor/MapCanvas';
import AnswerSheet, { AnswerSkeleton } from './visitor/AnswerSheet';
import SearchBar from './visitor/SearchBar';
import LogoIntro from './visitor/LogoIntro';
import SpotChip from './visitor/SpotChip';
import { useBottomSheet, SNAP_HEIGHT_VH } from './visitor/hooks/useBottomSheet';
import { VISITOR_TEXT, type VisitorLocale } from './visitor/i18n/visitorText';
import { VisitorTextProvider, useVisitorText } from './visitor/i18n/visitorTextContext';
import { chatFailureText, isChatClosedNotice, readChatResponse, type ChatFailure } from './visitor/chatResponse';

// ZoomControls FAB の基本下端マージン。シート展開中は peek/expanded 高さ分上に押し上げる
const FAB_BASE_BOTTOM_PX = 24;

// ラベル value → 表示ラベル（4 層カタログから生成）。
// labels にはカタログの日本語 value が入る。カタログに無い自由ラベルは生値で表示する。
const CATEGORY_LABEL = new Map<string, string>(
  SPOT_CATEGORIES.map((c) => [c.value, c.label])
);

// 詳細カードを開く条件: 画像 or 公式 URL の少なくとも一方がある
function spotHasCard(s: Spot): boolean {
  return Boolean(s.imagePath || s.url);
}

// ピン強発光（チップタップ起因）の発火時間。CSS の `.animate-pin-highlight` と合わせる
const PIN_HIGHLIGHT_DURATION_MS = 400;
// チップ背景フラッシュ（ピンタップ起因）の発火時間。CSS の `.animate-chip-highlight` と合わせる
const CHIP_HIGHLIGHT_DURATION_MS = 750;

interface ChatTurn {
  role: 'user' | 'model';
  text: string;
  citations?: { title: string }[];
  spotIds?: string[];
  // 該当なし応答時にエリア設定で指定された「案内窓口」スポットの id
  fallbackSpotId?: string;
}

interface Props {
  area: Area;
  anchor: AnchorPoint;
  spots: Spot[];
  // 最初の言語（サーバーが端末の言語の設定から決める）
  initialLocale: VisitorLocale;
}

export default function VisitorView({ area, anchor, spots, initialLocale }: Props) {
  const [locale, setLocale] = useState<VisitorLocale>(initialLocale);
  // この部品は自分で辞書を配る側なので、Context ではなく辞書を直接引く
  const text = VISITOR_TEXT[locale];
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  // 失敗は文ではなく種類で持ち、表示のときに今の言語の文にする（表示中に切り替えても、新しい言語になる）
  const [error, setError] = useState<ChatFailure | null>(null);
  // 結果モードに表示する「最後に送信した検索語」。null のときは入力モード
  const [resultQuery, setResultQuery] = useState<string | null>(null);
  // タップで詳細カードを開いているスポット id
  const [selectedSpotId, setSelectedSpotId] = useState<string | null>(null);
  // チップタップ起因のピン強発光 + マップ pan 対象。
  // 同 id の連続タップでも再発火させるため、nonce を更新する（MapCanvas で React の key に効かせる）。
  const [pinHighlight, setPinHighlight] = useState<{ spotId: string; nonce: number } | null>(null);
  // ピンタップ起因のチップ短時間フラッシュ + scrollIntoView 対象。同様に nonce 付き
  const [chipHighlight, setChipHighlight] = useState<{ spotId: string; nonce: number } | null>(null);
  // ハイライト自動解除タイマー（連続タップで上書き）
  const pinHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chipHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 初期マウント / 検索クリア時にマップをアンカー中央へ戻すためのトリガ。
  // インクリメントで useCenterOnAnchor の signature を変化させ、再センタリングを発火させる。
  const [centerNonce, setCenterNonce] = useState(0);
  // 初期状態は hidden（シートを出さない）。ユーザーは上部の検索帯に集中して入力でき、
  // 検索送信時に handleSubmit が sheet.open() で peek に上昇させる。
  const sheet = useBottomSheet('hidden');

  // 直近のモデル応答（マップ上のピン表示 + シート表示用）
  const latestModelTurn = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].role === 'model') return turns[i];
    }
    return null;
  }, [turns]);

  // マップ表示対象スポット。配列順がそのまま番号（インデックス + 1）になる。
  // spotIds の順序を維持しつつ、末尾に fallbackSpotId を追加（重複は除外）。
  const matchedSpots = useMemo<Spot[]>(() => {
    if (!latestModelTurn) return [];
    const spotById = new Map<string, Spot>(spots.map((s) => [s.id, s]));
    const out: Spot[] = [];
    for (const id of latestModelTurn.spotIds ?? []) {
      const s = spotById.get(id);
      if (s) out.push(s);
    }
    if (latestModelTurn.fallbackSpotId) {
      const s = spotById.get(latestModelTurn.fallbackSpotId);
      if (s && !out.some((existing) => existing.id === s.id)) out.push(s);
    }
    return out;
  }, [latestModelTurn, spots]);

  const matchedCount = matchedSpots.length;

  // 詳細カード表示対象。「現在マップに出ているピン」かつ「画像 or URL を持つ」場合のみ有効
  const selectedSpot = useMemo(() => {
    if (!selectedSpotId) return null;
    const s = matchedSpots.find((sp) => sp.id === selectedSpotId);
    if (!s || !spotHasCard(s)) return null;
    return s;
  }, [selectedSpotId, matchedSpots]);

  async function handleSubmit(message: string) {
    if (!message || busy) return;
    setTurns((prev) => [...prev, { role: 'user', text: message }]);
    setInput('');
    setResultQuery(message);
    setBusy(true);
    setError(null);
    // 検索送信と同時にシートを peek に上昇させ、スケルトンを露出
    sheet.open();
    try {
      let res: Response;
      try {
        // history は送らない（chat API 側で直前ターンの引きずりを防ぐ）
        res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message,
            areaId: area.id,
            // 現在地はアンカーの id だけを送る（サーバーが id でエリアのアンカーと照合する）
            anchor: { id: anchor.id } satisfies ChatRequestAnchor,
          }),
        });
      } catch {
        // 通信の失敗。ブラウザーの生のエラー文は出さない
        setError({ kind: 'network' });
        return;
      }
      const result = await readChatResponse(res);
      if (!result.ok) {
        setError(result.failure);
        return;
      }
      const data = result.body;
      setTurns((prev) => [
        ...prev,
        {
          role: 'model',
          text: data.text,
          citations: data.citations ?? [],
          spotIds: data.spotIds ?? [],
          ...(typeof data.fallbackSpotId === 'string' && data.fallbackSpotId.length > 0
            ? { fallbackSpotId: data.fallbackSpotId }
            : {}),
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  // SearchBar 結果モード ← 戻る矢印: 検索結果を捨てて入力モードに戻す（入力欄は空のまま）。
  // ユーザーが押したクリア操作の直接の結果としてマップをアンカー中央へ戻す（centerNonce 更新）。
  function backToInput() {
    setTurns([]);
    setError(null);
    setResultQuery(null);
    setSelectedSpotId(null);
    setPinHighlight(null);
    setChipHighlight(null);
    setCenterNonce((n) => n + 1);
    // 検索クリアでシートも閉じる。初期状態（hidden）に戻して上部の検索帯を主役にする。
    sheet.close();
  }

  // SearchBar × ボタン: 入力欄を含めて完全クリア
  function clearAll() {
    setInput('');
    backToInput();
  }

  // マップ背景タップ: expanded のときだけ peek に戻す（hidden の状態は維持し、空のシートを出さない）
  function handleMapBackgroundTap() {
    if (sheet.state === 'expanded') {
      sheet.snapTo('peek');
    }
  }

  // チップタップ → マップが該当ピンへ pan + ピン強発光のみ。
  // 詳細カードの起動はピンタップ専用に統一し、操作モデルを「ピン = 詳細を開く唯一の入口」にする。
  function handleChipTap(spot: Spot) {
    const nonce = Date.now();
    if (pinHighlightTimerRef.current) clearTimeout(pinHighlightTimerRef.current);
    setPinHighlight({ spotId: spot.id, nonce });
    pinHighlightTimerRef.current = setTimeout(() => {
      // 同じ nonce のときだけクリア（次のタップで上書きされていたら何もしない）
      setPinHighlight((prev) => (prev?.nonce === nonce ? null : prev));
      pinHighlightTimerRef.current = null;
    }, PIN_HIGHLIGHT_DURATION_MS);
  }

  // ピンタップ → 該当チップに scrollIntoView + 背景フラッシュ + 詳細カード起動（条件付き）
  function handlePinTap(spotId: string) {
    const spot = matchedSpots.find((s) => s.id === spotId);
    if (!spot) return;
    const nonce = Date.now();
    if (chipHighlightTimerRef.current) clearTimeout(chipHighlightTimerRef.current);
    setChipHighlight({ spotId: spot.id, nonce });
    chipHighlightTimerRef.current = setTimeout(() => {
      setChipHighlight((prev) => (prev?.nonce === nonce ? null : prev));
      chipHighlightTimerRef.current = null;
    }, CHIP_HIGHLIGHT_DURATION_MS);
    if (spotHasCard(spot)) setSelectedSpotId(spot.id);
  }

  return (
    <VisitorTextProvider value={text}>
      {/* lang は画面の言語。全体の layout の html の lang（ja）は変えない */}
      <div className="relative flex flex-col flex-1 min-h-0" lang={locale}>
        {/* 画面上部のクリーム色の帯（ヘッダ）。検索ピルは帯の中に格納される（浮遊しない）。 */}
        <SearchBar
          value={input}
          onChange={setInput}
          onSubmit={handleSubmit}
          resultQuery={resultQuery}
          onBack={backToInput}
          onClear={clearAll}
          busy={busy}
          locale={locale}
          onLocaleChange={setLocale}
        />

        {/* マップ領域（flex-1 で残り高さを占有） */}
        <div className="flex-1 min-h-0 relative">
          <MapCanvas
            area={area}
            anchor={anchor}
            matchedSpots={matchedSpots}
            onSelectSpot={handlePinTap}
            onBackgroundTap={handleMapBackgroundTap}
            // 検索バーは上部の帯に格納され、マップキャンバスは帯の下から始まる（浮遊して
            // マップを覆わない）。したがって visible 中央の算出に上端 inset は不要。
            topInsetPx={0}
            // シートが覆う高さ vh。マップの visible 中央算出に使う。
            // - シート hidden: 0
            // - シート peek/expanded: peek 高さ。expanded でも peek 同等にして
            //   visible 中央が頻繁に動かないようにする（マップ位置を安定させる）。
            bottomInsetVh={sheet.state === 'hidden' ? 0 : SNAP_HEIGHT_VH.peek}
            // 初期マウント + 検索クリアのたびに変化させ、アンカー中央配置を再発火させる
            anchorCenterSignature={`anchor:${centerNonce}`}
            highlight={pinHighlight}
            // シート peek/expanded で FAB をシート上端まで押し上げる（hidden では基本位置）
            zoomFabBottomCss={
              sheet.state === 'hidden'
                ? `${FAB_BASE_BOTTOM_PX}px`
                : `calc(${FAB_BASE_BOTTOM_PX}px + ${SNAP_HEIGHT_VH[sheet.state]}vh)`
            }
          />
          {/* 開いた直後だけ地図の上寄りに出るロゴ。CSS だけで動いて消える。
              条件での出し分けや key を付けると、描き直しで動きが最初からやり直しになるので付けない */}
          <LogoIntro />
        </div>

        <AnswerSheet controller={sheet} disabled={Boolean(selectedSpot)}>
          <h2 className="text-sm font-semibold pt-1 text-brand-green">
            {busy
              ? text.generatingHeading
              : latestModelTurn
              ? matchedCount > 0
                ? text.foundSpotsHeading(matchedCount)
                : text.noSpotsHeading
              : text.askPromptHeading}
          </h2>
          {busy && <AnswerSkeleton />}
          {error &&
            (isChatClosedNotice(error) ? (
              // 休止中は来館者の操作の失敗ではないので、赤ではなく製品の色のお知らせにする。
              // 読み上げは、まわりのシート（aria-live="polite"）の指定で控えめに通知されるので、ここでは role を付けない
              <div
                className="flex items-start gap-1.5 text-xs text-brand-green bg-brand-cream border border-brand-green rounded-md p-2"
              >
                <svg
                  className="mt-px shrink-0"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="10" />
                  <path d="M12 16v-4" />
                  <path d="M12 8h.01" />
                </svg>
                <span>{chatFailureText(error, text)}</span>
              </div>
            ) : (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md p-2">
                {chatFailureText(error, text)}
              </div>
            ))}
          {!busy && matchedCount > 0 && (
            // 件数の下に番号付きチップを並べる。横方向に流して折り返し
            <div className="flex flex-wrap gap-1.5">
              {matchedSpots.map((s, idx) => {
                // chipHighlight 自体の存在チェックを三項条件に組み込んで TS の絞り込みを通す
                const isHighlighted = chipHighlight != null && chipHighlight.spotId === s.id;
                const chipKey = isHighlighted ? `${s.id}#${chipHighlight.nonce}` : s.id;
                // ピン右上 ⓘ サブバッジと対応する詳細あり予告マーク
                const hasDetail = spotHasCard(s);
                return (
                  <SpotChip
                    key={chipKey}
                    number={idx + 1}
                    label={s.name}
                    hasDetail={hasDetail}
                    highlighted={isHighlighted}
                    onSelect={() => handleChipTap(s)}
                  />
                );
              })}
            </div>
          )}
          {/* 本文は peek でもチラ見せ（AnswerSheet が下端フェード）、expanded で全文。
              チップ群と視覚的に区切るため上に境界線を入れる。 */}
          {!busy && latestModelTurn && (
            <div className="space-y-3 pt-2 border-t border-gray-100">
              <p className="text-sm text-gray-800 whitespace-pre-wrap leading-relaxed">
                {latestModelTurn.text}
              </p>
              {latestModelTurn.citations && latestModelTurn.citations.length > 0 && (
                <div className="text-[11px] text-gray-500 pt-2 border-t border-gray-100">
                  {text.citationsPrefix}{' '}
                  {/* 出典の題は登録した文字なので、日本語のまま */}
                  <span lang="ja">
                    {latestModelTurn.citations
                      .map((c) => c.title)
                      .filter(Boolean)
                      .join(' / ')}
                  </span>
                </div>
              )}
            </div>
          )}
        </AnswerSheet>

        {/* 検索結果保持中にユーザーがシートを hidden まで下げた後、
            結果を再表示するための復活ピル（hidden → peek）。ZoomControls (右下) と被らない
            よう左下に配置し、SafeArea を加算してホームインジケータと重ならない位置に置く。 */}
        {latestModelTurn && sheet.state === 'hidden' && !selectedSpot && (
          <button
            type="button"
            onClick={() => sheet.snapTo('peek')}
            className="fixed left-3 z-30 px-3 py-2 bg-white/95 backdrop-blur shadow-md rounded-full border border-black/5 flex items-center gap-1.5 text-sm text-gray-800 active:scale-95 transition-transform"
            style={{ bottom: `calc(${FAB_BASE_BOTTOM_PX}px + env(safe-area-inset-bottom))` }}
            aria-label={
              matchedCount > 0
                ? text.reopenResultsWithCountLabel(matchedCount)
                : text.reopenResultsLabel
            }
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M18 15l-6-6-6 6" />
            </svg>
            <span>
              {matchedCount > 0 ? text.reopenResultsWithCountButton(matchedCount) : text.reopenResultsButton}
            </span>
          </button>
        )}

        {selectedSpot && (
          <SpotDetailCard
            spot={selectedSpot}
            onClose={() => setSelectedSpotId(null)}
          />
        )}
      </div>
    </VisitorTextProvider>
  );
}

/**
 * ピンタップで開くスポット詳細カード。
 * 画像があれば上に表示、無ければ画像枠ごと省略して「公式ページ誘導 CTA」を主役に置く。
 * 背景タップ / × で閉じる。
 */
function SpotDetailCard({ spot, onClose }: { spot: Spot; onClose: () => void }) {
  const text = useVisitorText();
  // labels の全ラベル（設備・対象者・雰囲気・ドメイン・自由）を表示する。labels 自体が空なら categoryLabel も空。
  const categoryLabel = spot.labels
    .map((v) => CATEGORY_LABEL.get(v) ?? v)
    .filter(Boolean)
    .join(' / ');
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={text.spotDetailLabel(spot.name)}
    >
      <div
        className="bg-white rounded-lg shadow-xl max-w-sm w-full overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {spot.imagePath && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={blobProxyPath(spot.imagePath)}
            alt={spot.name}
            // スポット名は登録した日本語のまま読み上げる
            lang="ja"
            className="w-full max-h-60 object-contain bg-gray-50"
          />
        )}
        <div className="p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            {/* スポット名とラベルは登録した文字なので、日本語のまま */}
            <div lang="ja">
              <h3 className="text-base font-semibold">{spot.name}</h3>
              {categoryLabel && (
                <p className="text-xs text-gray-500 mt-0.5">{categoryLabel}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              // 白地との比を 4.5:1 以上にするため gray-500（gray-400 では足りない）
              className="text-gray-500 hover:text-gray-700 text-xl leading-none -mt-1"
              aria-label={text.closeLabel}
            >
              ×
            </button>
          </div>
          {spot.url && (
            <a
              href={spot.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-1.5 w-full bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold py-2.5 rounded-md"
            >
              {text.officialSiteLink}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
