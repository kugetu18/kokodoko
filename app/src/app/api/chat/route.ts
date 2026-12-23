/**
 * 来館者向けチャットインフォメーション API（2 段ハイドレート + ナレッジ並走版）。
 *
 * 入力: { message, areaId, anchor? }（anchor は { id }。label・position などクライアント由来の値は使わない）
 * 出力: { success, text, citations[], spotIds[], fallbackSpotId? }
 *   fallbackSpotId は該当なしのときのピンだけ。同じスポットを答えの場所として案内したときは spotIds に入る。
 *
 *   [費用のかかる処理の前に弾く]（この順。断った質問の内容はログに書かない）
 *     本文の大きさ（Content-Length）が無い・大きすぎる → 411・413（回数に入れない。Cookie も発行しない）
 *     来館者の Cookie を読む。正しい番号が無ければこの要求で発行し、以降のすべての応答に Set-Cookie を付ける
 *     来館者の番号ごとの 1 分の連打止め → 429
 *     本文が JSON のオブジェクトでない・message が不正・areaId が無いか形式違い → 400（Firestore も読まない）
 *     受付（全体のオン・全体の 1 日の上限・来館者の 1 日の上限を 1 回のトランザクションで）→ 503・429
 *     エリアが存在しない → 404（スポット・アンカー・検索・LLM を呼ばない）
 *   応答にはすべて Cache-Control: no-store を付ける。
 *
 *   [Promise.all で並走起動]
 *     Stage1     : 軽量全スポット（id/name/labels/distance）+ 質問 → { spotIds, needsKnowledge, questionKind }
 *     ナレッジ検索: 質問 + areaId → KnowledgeHit[]（relevance score 付き）
 *           │              │
 *           └─────┬────────┘
 *                 ▼
 *   サーバー後処理: spotIds 説明文射影 + ナレッジを relevance score で足切り
 *                 ▼
 *   Stage2     : 選択スポット（説明文込み）+ ナレッジ本文（足切り後）+ needsKnowledge ヒント
 *               → { text, spots[{id,name}] }
 *                 ▼
 *   サーバー後処理: 答えの目印と内部の番号を登録名に置き換え、ピンを決めた後、渡したデータに無い
 *                時刻・金額・「無料」を含む文を外して、確かな情報が無いことを伝える文に差し替える
 *
 *   [応答時間の上限]（数値と組み立ては lib/chat/constants.ts の CHAT_DEADLINE_MS の注記）
 *     要求の受け取りから CHAT_DEADLINE_MS で期限を切り、エリア・スポット・アンカーの読み込み、
 *     Stage1・Stage2 の生成、ナレッジの取得は、それぞれの上限と期限までの残りの短い方で打ち切る。
 *     時間切れは他の失敗と同じ 500 の応答にし、ログ（chat.failed）には reason: 'timeout' と段階（stage）を書く。
 *     受付の数は戻さない。本文の読み取りと受付（トランザクション）には時間切れを付けない（理由と、そこで
 *     止まったときに Cloud Run の 504 になりログも出ないことは、同じ注記に書いてある）。
 *
 *   [所要時間のログ] 受け付けた後の成功・失敗（500）・時間切れのたびに chat.timing を 1 件出す（404 には出さない）。
 *     項目は outcome と、測れた段階の `${段階}Ms`、全体の totalMs。運用画面が読む chat.answer_generated に
 *     所要時間の項目を混ぜないため、そちらには足さず、別のイベントに出す。
 *
 * Function Calling は廃止。AI に検索ツールを選ばせる構造を取り除いた。
 * LLM 呼び出しは常に 2 回（Stage1 / Stage2）で固定。
 * LLM は `@/lib/llm`、ナレッジ検索は `@/lib/search`（lib/chat/knowledge.ts 経由）の境界だけを使う。
 * needsKnowledge はナレッジ発火制御には使わず、Stage2 への抑制ヒントとして渡す。
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { env, isInvalidEnvNumber, type OptionalEnvNumber } from '@/lib/env';
import { getRepositories } from '@/lib/data';
import { getLlmProvider, type GenerateTiming } from '@/lib/llm';
import { LlmProviderError } from '@/lib/llm/errors';
import { logger } from '@/lib/logger';
import { type AnchorPoint, type Area, type Spot } from '@/lib/types';
import {
  CHAT_DEADLINE_MS,
  FACT_CHECK_MODE,
  MAX_MESSAGE_LENGTH,
  MAX_STAGE1_OUTPUT_TOKENS,
  MAX_STAGE2_OUTPUT_TOKENS,
  MIN_STAGE_BUDGET_MS,
  PRE_LLM_LOAD_TIMEOUT_MS,
  STAGE1_TIMEOUT_MS,
  STAGE2_TIMEOUT_MS,
} from '@/lib/chat/constants';
import { resolveAnchor } from '@/lib/chat/anchor';
import { formatError } from '@/lib/chat/errors';
import { attachLocationHints } from '@/lib/chat/geometry';
import { checkAnswerFacts } from '@/lib/chat/groundedFacts';
import { replaceInternalIds } from '@/lib/chat/internalIds';
import {
  filterByRelevance,
  searchKnowledgeForArea,
  toCitations,
  type KnowledgeTiming,
} from '@/lib/chat/knowledge';
import { STAGE1_SCHEMA, STAGE2_SCHEMA, parseStage1, parseStage2 } from '@/lib/chat/parse';
import { filterValidSpotIds, pinsAfterReplacement, splitFallbackFromSpotIds } from '@/lib/chat/pins';
import { isValidAreaId, readChatBody } from '@/lib/chat/request';
import { admitChatRequest } from '@/lib/chat/admission';
import { checkChatBodySize, checkChatBurstLimit } from '@/lib/chat/requestGuard';
import {
  ChatTimeoutError,
  ChatTimer,
  chatClock,
  raceWithTimeout,
  type ChatTimeoutStage,
} from '@/lib/chat/timing';
import {
  applyVisitorCookie,
  resolveChatVisitor,
  visitorCookieSettings,
  type ChatVisitor,
} from '@/lib/chat/visitorCookie';
import {
  buildLightweightSpots,
  buildStage1CachedSpotsText,
  buildStage1Instruction,
  buildStage1QuestionText,
  buildStage2Instruction,
  buildStage2UserText,
  collectLabels,
  toHydratedSpot,
} from '@/lib/chat/prompts';
import type { QuestionKind } from '@/lib/chat/questionKind';
import { detectQuestionLanguage } from '@/lib/chat/questionLanguage';
import { resolveSpotMarkers, spotMentionsFromMarkers, usesSpotMarkers } from '@/lib/chat/spotMarkers';
import type { TokenPrices } from '@/lib/chat/types';
import { estimateCostJpy, summarizeUsage } from '@/lib/chat/usage';

// ---- 共通定義 ----

// 本文の各項目は検証前の値として unknown で受ける（型の保証は下の検査で付ける）。
// history は受け取っても無視する（直前ターン引きずり問題の解消）。
const INVALID_BODY_MESSAGE = '送信された内容の形式が正しくありません';
// ナレッジの API が areaId の不正に返す文面と合わせる。
const INVALID_AREA_ID_MESSAGE = 'invalid areaId';
// 来館者の画面は応答の error をそのまま表示するので、来館者が読んで分かる文面にする。
const AREA_NOT_FOUND_MESSAGE =
  'このエリアの案内が見つかりませんでした。QRコードを読み取り直してください。';

// コスト試算の単価・為替レートは任意の環境変数（デプロイ側で設定）で管理する。
// 入力・出力の単価が未設定、または不正なときは見積りを省く（応答は変えない）。

// ---- メインハンドラ ----

export async function POST(request: NextRequest) {
  // 所要時間と応答時間の期限は、要求を受け取ったこの時点から数える。
  const timer = new ChatTimer();
  // ---- 本文の大きさ（Cookie を読む前。回数にも入れない） ----
  const tooLarge = checkChatBodySize(request);
  if (tooLarge) return tooLarge;

  // ---- 来館者の Cookie（無い・形が違うときはこの要求で発行する） ----
  // 現在時刻はここで 1 回だけ取り、Cookie の期限と受付の判定の両方に使う。
  const now = Date.now();
  const cookieSettings = visitorCookieSettings(env.appOrigin);
  const visitor = resolveChatVisitor(request, cookieSettings);

  // ---- 本体。どの応答にも no-store と（発行したときは）Set-Cookie を付ける ----
  const response = await handleChat(request, visitor, now, timer);
  response.headers.set('Cache-Control', 'no-store');
  return applyVisitorCookie(response, visitor, cookieSettings, now);
}

async function handleChat(
  request: NextRequest,
  visitor: ChatVisitor,
  now: number,
  timer: ChatTimer
): Promise<NextResponse> {
  // 所要時間のログ（chat.timing）用。受け付けた後だけ出し、失敗のときはそこまでに測れた段階を出す。
  const timing: TimingContext = { admitted: false, knowledge: {}, stage1: {} };
  try {
    // ---- 来館者の番号ごとの 1 分の連打止め（本文を読む前。入力の誤りも回数に入る） ----
    const burstLimited = checkChatBurstLimit(visitor.id);
    if (burstLimited) return burstLimited;
    // しきい値（KNOWLEDGE_MIN_SCORE）は、設定の誤りで LLM の費用を払ってから 500 にならないよう、Stage1 の前に 1 回だけ読む。
    const knowledgeThreshold = env.knowledgeMinScore;
    // 来館者の 1 日の上限も、設定の誤りを受付の数を増やす前に 500 にするため、ここで読む。
    const visitorDailyLimit = env.chatRateLimitPerDay;
    // ---- 本文の読み取り（JSON のオブジェクトでなければ 400） ----
    const read = await readChatBody(request);
    if (!read.ok) {
      await logger.warn({ event: 'chat.invalid_request', reason: read.reason });
      return NextResponse.json({ success: false, error: INVALID_BODY_MESSAGE }, { status: 400 });
    }
    const { message, areaId, anchor: rawAnchor } = read.body;

    if (!message || typeof message !== 'string' || message.trim().length === 0) {
      return NextResponse.json(
        { success: false, error: 'メッセージを入力してください' },
        { status: 400 }
      );
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json(
        { success: false, error: `メッセージは${MAX_MESSAGE_LENGTH}文字以内で入力してください` },
        { status: 400 }
      );
    }

    // ---- areaId の検査（Firestore を読む前） ----
    // 無い・null・空文字も形式違いと同じく 400（全エリア横断の検索はこの API では行わない）。
    // 不正な値そのものは任意の型・長さになり得るのでログに出さず、型と文字数だけを残す。
    if (!isValidAreaId(areaId)) {
      const missing = areaId === undefined || areaId === null || areaId === '';
      await logger.warn({
        event: 'chat.invalid_request',
        reason: missing ? 'missing_area_id' : 'invalid_area_id',
        areaIdType: Array.isArray(areaId) ? 'array' : areaId === null ? 'null' : typeof areaId,
        ...(typeof areaId === 'string' ? { areaIdLength: areaId.length } : {}),
      });
      return NextResponse.json({ success: false, error: INVALID_AREA_ID_MESSAGE }, { status: 400 });
    }

    const trimmedMessage = message.trim();

    // ---- 受付（全体のオン・全体と来館者の 1 日の上限）。受け付けたら数は戻さない ----
    // 質問文をログに書く処理（Stage1 以降）より前に断る（断った質問の内容は記録しない）。
    const refused = await timer.measure('admission', () =>
      admitChatRequest({ now, visitor, visitorDailyLimit })
    );
    if (refused) return refused;
    timing.admitted = true;
    timing.areaId = areaId;

    // ---- エリアの読み込み（存在しなければ 404。以降の読み込み・検索・LLM は行わない） ----
    // 読み取りだけなので、min(PRE_LLM_LOAD_TIMEOUT_MS, 期限までの残り)で待つのをやめてよい。
    const area = await timer.measure('areaLoad', () =>
      withinLoadBudget(timer, 'areaLoad', () => loadArea(areaId))
    );
    if (!area) {
      await logger.warn({ event: 'chat.area_not_found', areaId });
      return NextResponse.json({ success: false, error: AREA_NOT_FOUND_MESSAGE }, { status: 404 });
    }

    const llm = getLlmProvider();

    // ---- スポット一覧 + QR アンカー一覧（エリアが存在するときだけ読む） ----
    // areaAnchors は同名スポットの区別子（locationHint）の導出と、来館者の現在地の照合に使う。
    const [spots, areaAnchors] = await timer.measure('spotsAnchorsLoad', () =>
      withinLoadBudget(timer, 'spotsAnchorsLoad', () =>
        Promise.all([loadAreaSpots(areaId), loadAreaAnchors(areaId)])
      )
    );

    // ---- 現在地: リクエストの anchor.id をエリアのアンカーと照合し、サーバー側の label・position だけを使う ----
    // 一致しない・型が不正なときはエラーにせず現在地なしで答える（id の無い要求もここに入る）。
    const anchor = resolveAnchor(rawAnchor, areaAnchors);
    if (rawAnchor !== undefined && rawAnchor !== null && !anchor) {
      await logger.info({ event: 'chat.anchor_unmatched', areaId });
    }

    const availableLabels = collectLabels(spots);
    const spotById = new Map<string, Spot>(spots.map((s) => [s.id, s]));
    // 全スポット ID 集合。Stage1 が返したハルシネーション ID の排除と
    // Stage2 出力のピン整合性フィルタの双方で使う。
    const validSpotIds = new Set(spots.map((s) => s.id));

    // ---- Stage1 + ナレッジ検索を並走起動（Promise.all） ----
    // ナレッジ検索は質問 + areaId だけで完結し Stage1 の結果に依存しないため並列化できる。
    // レイテンシは max(Stage1, KnowledgeSearch) になり、従来の直列実行から短縮される。
    //
    // Stage1 は「軽量全件 + systemInstruction」を cacheablePrefix として渡し、エリア単位の再利用を
    // LLM 実装に任せる（鍵の area と spotsRevision はこちらで決める）。再利用の作成・失敗時の通常入力への
    // 切り替えは実装の中で行われ、結果の prefixCache に状態が載る。
    // 前置部分（systemInstruction と軽量一覧）は現在地で変わり、実装はその内容ごとに別のキャッシュを作る。
    // エリアは存在が確かめられ、現在地はサーバーが読み込んだアンカーの値か「なし」に限られるので、
    // キャッシュの種類は「エリアのアンカー数 + 1」までに収まり、常に前置部分を渡してよい。
    // 鍵は読み込んだエリアの id から作る。
    const lightweightSpots = buildLightweightSpots(spots, anchor);
    const stage1Instruction = buildStage1Instruction(area, anchor, availableLabels);
    const revision = area.spotsRevision ?? 0;
    const stage1SpotsText = buildStage1CachedSpotsText(lightweightSpots);
    const stage1QuestionText = buildStage1QuestionText(trimmedMessage);

    // Stage1 は min(STAGE1_TIMEOUT_MS, 期限までの残り)、ナレッジは期限までの残りで打ち切る。
    // 時間切れは段階つきの ChatTimeoutError にする（Promise.all の中なので、段階は各々の失敗に付ける）。
    const [stage1Result, knowledgeBlocksBeforeThreshold] = await Promise.all([
      timer.measure('stage1', async () =>
        llm
          .generate({
            systemInstruction: stage1Instruction,
            cacheablePrefix: { key: `area:${area.id}:v${revision}`, text: stage1SpotsText },
            prompt: stage1QuestionText,
            output: { format: 'json', schema: STAGE1_SCHEMA },
            temperature: 0.1,
            maxOutputTokens: MAX_STAGE1_OUTPUT_TOKENS,
            timeoutMs: stageBudgetMs(timer, STAGE1_TIMEOUT_MS, 'stage1'),
            timing: timing.stage1,
          })
          .catch(rethrowTimeoutAs('stage1'))
      ),
      // ナレッジ検索と並走（そのエリアと全エリア共通のものだけが対象）
      raceWithTimeout(
        searchKnowledgeForArea(trimmedMessage, areaId, { timing: timing.knowledge, now: chatClock }),
        CHAT_DEADLINE_MS - timer.elapsed(),
        () => new ChatTimeoutError('knowledge')
      ),
    ]);

    await logger.info({
      event: 'chat.cache_status',
      areaId,
      revision,
      status: stage1Result.prefixCache?.status ?? 'skipped',
      cacheName: stage1Result.prefixCache?.ref ?? null,
    });

    if (stage1Result.finishReason === 'max_tokens') {
      await logger.warn({
        event: 'chat.max_tokens_truncated',
        stage: 'stage1',
        areaId,
        userMessage: trimmedMessage,
      });
    }

    const stage1 = parseStage1(stage1Result.text);
    if (!stage1) {
      await logger.warn({
        event: 'chat.stage1_parse_failed',
        areaId,
        userMessage: trimmedMessage,
        rawText: stage1Result.text.slice(0, 400),
      });
    }
    // ハルシネーション ID（実在しない id）はサーバー側で捨てる。
    const selectedSpotIds = (stage1?.spotIds ?? []).filter((id) => validSpotIds.has(id));
    // needsKnowledge は Stage2 への抑制ヒントとして使用（発火制御には使わない）。
    const needsKnowledge = stage1?.needsKnowledge ?? false;
    // 質問の種類はログの集計にだけ使う。Stage1 の答えが読めなくても項目が欠けないよう、必ず文字列にする。
    const questionKind: QuestionKind = stage1?.questionKind ?? 'unknown';

    await logger.info({
      event: 'chat.stage1',
      areaId,
      userMessage: trimmedMessage,
      spotIds: selectedSpotIds,
      needsKnowledge,
      questionKind,
      // Stage1 が AI に渡したラベル語彙のスナップショット（ログ調査用）
      availableLabels,
      // anchor 指定時に Stage1 入力へ渡した distance 一覧（昇順）。距離考慮の追跡用。
      // anchor 未指定時は undefined（distance フィールド自体が無い）。
      lightweightDistances: anchor
        ? lightweightSpots.map((s) => ({ id: s.id, distance: s.distance ?? null }))
        : null,
      usage: summarizeUsage(stage1Result.usage),
    });

    // ---- ナレッジ並走結果のスコア足切り ----
    // 検索境界が返した関連度（score。hybrid は cosine、vertex は relevance）が threshold 未満のヒットを Stage2 に渡さない。
    // しきい値は環境変数 KNOWLEDGE_MIN_SCORE（任意、既定は env.ts）。施設・データ規模で運用調整する。
    // スコア取得不可（undefined）のヒットは保守的に通す。
    const knowledgeBlocks = filterByRelevance(knowledgeBlocksBeforeThreshold, knowledgeThreshold);

    await logger.info({
      event: 'chat.knowledge_search',
      areaId,
      userMessage: trimmedMessage,
      threshold: knowledgeThreshold,
      scoresBeforeThreshold: knowledgeBlocksBeforeThreshold.map((b) => b.score ?? null),
      hitCountBefore: knowledgeBlocksBeforeThreshold.length,
      hitCountAfter: knowledgeBlocks.length,
    });

    // ---- ハイドレート（LLM 呼び出しなし） ----
    // 選択スポットを説明文込みで射影し locationHint を付与。
    // Stage1 が空振りしてもナレッジは並走で取得済みなので Stage2 がナレッジから回答できる。
    // 「全説明文を Stage2 に渡す救済経路」は設けない: ラベル運用ループに
    // 改善ループを集中させ、検索ロジック側に救済層を増やさない方針。
    const selected = selectedSpotIds
      .map((id) => spotById.get(id))
      .filter((s): s is Spot => s !== undefined);
    const hydratedSpots = attachLocationHints(
      selected.map((s) => toHydratedSpot(s, anchor)),
      spotById,
      areaAnchors
    );
    if (anchor) {
      hydratedSpots.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
    }

    // ---- Stage2: 回答生成 ----
    // 日本語以外と判定した質問では、候補スポットの名前を目印で書かせ、答えの目印を登録名に置き換える
    // （AI に日本語の登録名を書かせると、字体を変えたり一部を訳したりして名前が崩れるため）。
    const questionLanguage = detectQuestionLanguage(trimmedMessage);
    const spotMarkers = usesSpotMarkers(questionLanguage);
    const stage2Instruction = buildStage2Instruction(area, anchor, { spotMarkers });
    // Stage2 は min(STAGE2_TIMEOUT_MS, 期限までの残り)で打ち切る（残りが少なければ呼ばずに時間切れ）。
    const stage2Result = await timer.measure('stage2', async () =>
      llm
        .generate({
          systemInstruction: stage2Instruction,
          prompt: buildStage2UserText(hydratedSpots, knowledgeBlocks, needsKnowledge, trimmedMessage, questionLanguage),
          output: { format: 'json', schema: STAGE2_SCHEMA },
          temperature: 0.3,
          maxOutputTokens: MAX_STAGE2_OUTPUT_TOKENS,
          timeoutMs: stageBudgetMs(timer, STAGE2_TIMEOUT_MS, 'stage2'),
        })
        .catch(rethrowTimeoutAs('stage2'))
    );

    if (stage2Result.finishReason === 'max_tokens') {
      await logger.warn({
        event: 'chat.max_tokens_truncated',
        stage: 'stage2',
        areaId,
        userMessage: trimmedMessage,
      });
    }

    const rawStage2 = stage2Result.text;
    const parsedStage2 = parseStage2(rawStage2);
    if (!parsedStage2) {
      await logger.warn({
        event: 'chat.answer_parse_failed',
        areaId,
        userMessage: trimmedMessage,
        rawText: rawStage2.slice(0, 400),
      });
    }
    // AI が返した生の spots（ログ用）。
    const aiSpots = parsedStage2?.spots ?? [];
    // 来館者に見せる文と、ピンの元になるスポットの並び。目印を使う質問では、文の目印を登録名に置き換え、
    // ピンの並びを文に出た目印の順で作る（文の名前と画面のピンを食い違わせないため）。
    // ログ・該当なしの判定・応答のすべてで、この置き換えた後の文を使う。
    // AI が文に書いてしまった内部の番号（スポットの id）も、どの言語の答えでも登録名に置き換える。
    // 案内窓口の id は指示文に書いて渡しているので、スポットが消えていても対象に入れる。
    const spotNames = new Map<string, string | undefined>(spots.map((s) => [s.id, s.name]));
    if (area.fallbackSpotId && !spotNames.has(area.fallbackSpotId)) spotNames.set(area.fallbackSpotId, undefined);
    let answerText = parsedStage2?.text ?? '';
    let pinMentions = aiSpots;
    if (spotMarkers) {
      const markers = resolveSpotMarkers(answerText, hydratedSpots.map((s) => s.name));
      const resolved = { ...markers, text: replaceInternalIds(markers.text, spotNames) };
      answerText = resolved.text;
      pinMentions = spotMentionsFromMarkers(resolved, hydratedSpots, aiSpots, (id) => spotById.get(id)?.name);
    } else {
      answerText = replaceInternalIds(answerText, spotNames);
    }

    if (!answerText) {
      throw new Error('応答の生成に失敗しました(空応答)');
    }

    // ---- ピン整合性フィルタ + fallbackSpotId 分離 ----
    // fallbackSpotId のスポットでも、Stage1 が選び、回答が該当なしの文でなければ通常ピンとして残す。
    const checkedIds = filterValidSpotIds(pinMentions, validSpotIds, area.fallbackSpotId);
    const answeredPins = splitFallbackFromSpotIds(checkedIds, area.fallbackSpotId, {
      stage1SpotIds: selectedSpotIds,
      answerText,
      fallbackMessage: area.fallbackMessage,
    });

    // ---- 渡したデータに無い時間・料金の後検査 ----
    // 指示文で禁じても、AI がデータに無い閉園時刻や料金を答えることがあるので、その文だけを外して差し替える。
    // 差し替えた文には登録の案内文が入り、該当なしの文と見分けられなくなるので、上のピンの判定は差し替える前の文で行う。
    const factCheck = checkAnswerFacts({
      text: answerText,
      sourceTexts: [
        ...hydratedSpots.flatMap((s) => [s.name, ...s.labels, s.description, s.locationHint]),
        ...knowledgeBlocks.flatMap((b) => [b.title, b.body]),
        area.name,
        anchor?.label,
        area.fallbackMessage,
      ],
      question: trimmedMessage,
      language: questionLanguage,
      names: [...spots.map((s) => s.name), area.name, ...(anchor ? [anchor.label] : [])],
      fallbackMessage: area.fallbackMessage,
      mode: FACT_CHECK_MODE,
    });
    answerText = factCheck.text;
    const split = factCheck.replaced ? pinsAfterReplacement(answeredPins.spotIds, area.fallbackSpotId) : answeredPins;

    // Stage2 がナレッジを実際に引用したか判定: ナレッジが渡され、かつ回答テキストにナレッジタイトル相当の語彙が出るか。
    // 厳密判定は難しいので「ナレッジが渡された && spots=[] でも本文が長い回答」を一次近似として記録する。
    // 詳細な引用判定は Stage2 出力に citations フィールドを追加する将来検討で精緻化する。
    const knowledgeUsed = knowledgeBlocks.length > 0 && answerText.length > 0;

    const citations = toCitations(knowledgeBlocks);

    await logger.info({
      event: 'chat.stage2',
      areaId,
      userMessage: trimmedMessage,
      selectedSpotIds,
      aiSpots,
      knowledgeHitCount: knowledgeBlocks.length,
      knowledgeUsed,
      needsKnowledgeHint: needsKnowledge,
      usage: summarizeUsage(stage2Result.usage),
    });

    const stage1Usage = summarizeUsage(stage1Result.usage);
    const stage2Usage = summarizeUsage(stage2Result.usage);
    // 単価は Stage2 の後で読む。未設定・不正なら見積りを省く（HTTP 応答は変えない）。
    // Stage1・Stage2 のどちらも usage が取れなければ見積りは 0 なので、単価の env は読まない。
    let estimatedCostJpy: number | null = 0;
    if (stage1Result.usage || stage2Result.usage) {
      const prices = await readTokenPrices();
      estimatedCostJpy = prices
        ? Number(
            (
              estimateCostJpy(stage1Result.usage, prices) +
              estimateCostJpy(stage2Result.usage, prices)
            ).toFixed(5)
          )
        : null;
    }

    await logger.info({
      event: 'chat.answer_generated',
      areaId,
      userMessage: trimmedMessage,
      // 運用画面が質問の種類ごとの集計に読む。どの経路でも必ず書く。
      questionKind,
      // Stage2 が言及した { id, name }（3 段ポストチェック前）。デバッグ用
      aiSpots,
      checkedSpotIds: split.spotIds,
      fallbackSpotIdUsed: split.fallbackSpotId ?? null,
      // 通常のピンが空の回答は、labels 補強の主要シグナル。別フィールドにせず checkedSpotIds で検出する。
      // Cloud Logging は空の配列を保存しないので、運用画面の「場所が出なかった質問」の一覧は
      // checkedSpotIds の項目が無いことで選ぶ。この項目を消したり名前を変えたりすると、全件が該当なしに見える。
      textPreview: answerText.slice(0, 200),
      // 応答に入れた資料（citations）の件数。配列のままだと、空のとき Cloud Logging が項目ごと落として
      // 「資料が無かった」と「項目が無い」を区別できなくなるので、件数（0 を含む）を数で書く。
      citationCount: citations.length,
      // データに無い時間・料金の後検査の結果。件数と種類だけを書き、外した文は残さない。
      factCheck: { ...factCheck.counts, questionOnly: factCheck.questionOnly, replaced: factCheck.replaced },
      stage1Usage,
      stage2Usage,
      ...(estimatedCostJpy === null ? {} : { estimatedCostJpy }),
    });

    await logTiming(timer, timing, 'success');

    return NextResponse.json({
      success: true,
      text: answerText,
      citations,
      spotIds: split.spotIds,
      ...(split.fallbackSpotId ? { fallbackSpotId: split.fallbackSpotId } : {}),
    });
  } catch (error) {
    // 時間切れは理由と段階をログに足す（来館者への応答は他の失敗と同じ）。
    const timeoutStage = error instanceof ChatTimeoutError ? error.stage : undefined;
    await logger.error({
      event: 'chat.failed',
      ...(timeoutStage ? { reason: 'timeout', stage: timeoutStage } : {}),
      error: formatError(error),
    });
    if (timing.admitted) {
      await logTiming(timer, timing, timeoutStage ? 'timeout' : 'failed', timeoutStage);
    }
    // 来館者向けの応答には中立の固定文言だけを返す（設定の誤りや例外の message はログにだけ残す）
    return NextResponse.json(
      { success: false, error: '回答の生成に失敗しました。時間をおいて再度お試しください。' },
      { status: 500 }
    );
  }
}

// ---- 応答時間の上限と所要時間のログ ----

/** chat.timing に出す、route の外（ナレッジ・LLM の実装）で測られる時間と、ログの文脈。 */
interface TimingContext {
  /** 受付を通ったか（通る前に断った要求は chat.timing を出さない）。 */
  admitted: boolean;
  areaId?: string;
  knowledge: KnowledgeTiming;
  stage1: GenerateTiming;
}

/**
 * 期限までの残りから、この段階の生成に渡す時間（ミリ秒）を決める。
 * 残りが MIN_STAGE_BUDGET_MS 未満なら、生成を呼ばずに時間切れにする。
 */
function stageBudgetMs(timer: ChatTimer, capMs: number, stage: ChatTimeoutStage): number {
  const remaining = CHAT_DEADLINE_MS - timer.elapsed();
  if (remaining < MIN_STAGE_BUDGET_MS) throw new ChatTimeoutError(stage);
  return Math.min(capMs, remaining);
}

/**
 * AI を呼ぶ前の読み込み（読み取りだけ）を、min(PRE_LLM_LOAD_TIMEOUT_MS, 期限までの残り)で打ち切る。
 * 待つのをやめるだけで、読み取りは裏で続く。期限までの残りが無ければ、読み込みを始めずに時間切れにする。
 */
async function withinLoadBudget<T>(
  timer: ChatTimer,
  stage: 'areaLoad' | 'spotsAnchorsLoad',
  load: () => Promise<T>
): Promise<T> {
  const remaining = CHAT_DEADLINE_MS - timer.elapsed();
  if (remaining <= 0) throw new ChatTimeoutError(stage);
  return raceWithTimeout(load(), Math.min(PRE_LLM_LOAD_TIMEOUT_MS, remaining), () => new ChatTimeoutError(stage));
}

/** 生成サービスの時間切れ（LlmProviderError の timeout）を、段階つきの ChatTimeoutError に包み直す。 */
function rethrowTimeoutAs(stage: ChatTimeoutStage) {
  return (error: unknown): never => {
    if (error instanceof LlmProviderError && error.kind === 'timeout') {
      throw new ChatTimeoutError(stage, { cause: error });
    }
    throw error;
  };
}

/** 所要時間のログ chat.timing を 1 件出す。測れた段階だけを `${段階}Ms` で出す。 */
async function logTiming(
  timer: ChatTimer,
  timing: TimingContext,
  outcome: 'success' | 'failed' | 'timeout',
  timeoutStage?: ChatTimeoutStage
): Promise<void> {
  if (timing.knowledge.searchMs !== undefined) timer.record('knowledgeSearch', timing.knowledge.searchMs);
  if (timing.knowledge.metaMs !== undefined) timer.record('knowledgeMeta', timing.knowledge.metaMs);
  if (timing.knowledge.bodyMs !== undefined) timer.record('knowledgeBody', timing.knowledge.bodyMs);
  if (timing.stage1.prefixCacheCreateMs !== undefined) {
    timer.record('stage1CacheCreate', timing.stage1.prefixCacheCreateMs);
  }
  await logger.info({
    event: 'chat.timing',
    areaId: timing.areaId,
    outcome,
    ...(timeoutStage ? { timeoutStage } : {}),
    ...timer.toLogFields(),
  });
}

// ---- コスト見積りの単価 ----

/**
 * 環境変数から単価・為替を読む。入力か出力の単価が未設定なら null（見積りを省く）。
 * 不正な値（数値でない・負）があれば warn ログ chat.cost_estimate_config_invalid を出して null。
 */
async function readTokenPrices(): Promise<TokenPrices | null> {
  const inputPerMUsd = env.llmPriceInputPerMUsd;
  const outputPerMUsd = env.llmPriceOutputPerMUsd;
  const cachedInputPerMUsd = env.llmPriceCachedInputPerMUsd;
  const cacheWritePerMUsd = env.llmPriceCacheWritePerMUsd;
  const usdJpyRate = env.costEstimateUsdJpy;

  const candidates: OptionalEnvNumber[] = [
    inputPerMUsd,
    outputPerMUsd,
    cachedInputPerMUsd,
    cacheWritePerMUsd,
    usdJpyRate,
  ];
  const invalid = candidates.filter(isInvalidEnvNumber);
  if (invalid.length > 0) {
    await logger.warn({
      event: 'chat.cost_estimate_config_invalid',
      invalid: invalid.map(({ name, raw, reason }) => ({ name, raw, reason })),
    });
    return null;
  }

  if (
    typeof inputPerMUsd !== 'number' ||
    typeof outputPerMUsd !== 'number' ||
    typeof usdJpyRate !== 'number'
  ) {
    return null;
  }
  return {
    inputPerMUsd,
    outputPerMUsd,
    usdJpyRate,
    ...(typeof cachedInputPerMUsd === 'number' ? { cachedInputPerMUsd } : {}),
    ...(typeof cacheWritePerMUsd === 'number' ? { cacheWritePerMUsd } : {}),
  };
}

// ---- データ読込 ----

async function loadArea(areaId: string): Promise<Area | null> {
  return getRepositories().areas.get(areaId);
}

async function loadAreaSpots(areaId: string): Promise<Spot[]> {
  return getRepositories().spots.list({ areaId });
}

/**
 * エリア内の QR アンカー一覧を読み出す。
 * 同名スポットの位置手がかり（locationHint）を「最寄りアンカー名」で導出するために使う。
 */
async function loadAreaAnchors(areaId: string): Promise<AnchorPoint[]> {
  return getRepositories().anchorPoints.list({ areaId });
}
