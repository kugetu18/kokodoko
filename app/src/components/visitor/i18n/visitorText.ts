/**
 * 来館者画面（/g/<アンカー>）に出る文言の辞書。
 *
 *  - 画面の部品は文言を直接書かず、ここから引く（visitorTextContext.ts の useVisitorText）。
 *  - 件数や名前が入る文は、引数を取る関数にする。語順や単複は言語ごとに違うため、組み立てを辞書の側に持たせる。
 *  - 言語を足すときは VisitorLocale に足す。VISITOR_TEXT が Record なので、辞書が無い言語は型の検査で落ち、
 *    VisitorText の全項目が必須なので、足りない語も型の検査で落ちる。
 *
 * 載せないもの: ブランド名、スポット名などのデータ（登録した言語のまま出す）、サーバーの API が返すエラーの文。
 */

// 来館者画面が対応する言語
export type VisitorLocale = 'ja' | 'en';

// 辞書が無い場所（紹介ページの見本など）で使う言語
export const DEFAULT_VISITOR_LOCALE: VisitorLocale = 'ja';

// 来館者画面の文言の型。全項目が必須で、言語ごとに同じ項目をそろえる
export interface VisitorText {
  // ---- 言語の切り替え ----
  // 切り替えのボタンは、切り替え先の言語の辞書からこの 2 つを引き、その言語自身の言葉で出す
  // この言語自身による言語の名前（ボタンの文字）
  languageName: string;
  // この言語に切り替えるボタンの読み上げ
  switchToLanguageLabel: string;

  // ---- 検索バー ----
  // 入力欄の薄い案内文。Google Maps 風に固定する。
  // 動的ローテは「読まされる文字」が増えて初手で読まれない問題があったため廃止。
  searchPlaceholder: string;
  searchInputLabel: string;
  clearInputLabel: string;
  // Enter キーで送信させるための、視覚上は隠した送信ボタンの文字
  submitLabel: string;
  closeResultsLabel: string;
  clearSearchAndReturnLabel: string;
  clearSearchLabel: string;
  voiceRecordingLabel: string;
  voiceIdleLabel: string;

  // ---- ボトムシート ----
  sheetHandleLabel: string;
  openSheetLabel: string;
  minimizeSheetLabel: string;
  // 応答待ちのスケルトンの読み上げ
  generatingLabel: string;

  // ---- シートの見出しと本文 ----
  // 応答待ちの見出し
  generatingHeading: string;
  // 検索前の見出し
  askPromptHeading: string;
  // 「チャットは休止中」のお知らせが出ているときの見出し。質問を誘う文のままだと、誘っておいて断る形になるため差し替える
  chatClosedHeading: string;
  noSpotsHeading: string;
  foundSpotsHeading: (count: number) => string;
  citationsPrefix: string;

  // ---- 質問の送信の失敗 ----
  // サーバーが失敗を返したときの文。HTTP の状態の番号と、サーバーが返した文（無ければ null）から選ぶ
  httpErrorMessage: (status: number, serverMessage: string | null) => string;
  // 応答が JSON として読めなかったときの文
  invalidResponseError: string;
  // 通信そのものが失敗したときの文（ブラウザーの生のエラー文は出さない）
  networkError: string;

  // ---- 検索結果の再表示ボタン ----
  reopenResultsLabel: string;
  reopenResultsWithCountLabel: (count: number) => string;
  reopenResultsButton: string;
  reopenResultsWithCountButton: (count: number) => string;

  // ---- スポットの詳細カード ----
  spotDetailLabel: (spotName: string) => string;
  closeLabel: string;
  officialSiteLink: string;

  // ---- 地図 ----
  mapImageMissing: string;
  zoomInLabel: string;
  zoomOutLabel: string;
  currentLocationLabel: (anchorLabel: string) => string;
  // 現在地の札の前置き。札は「前置き + 空白 + 名前」で、名前は登録した日本語のまま lang="ja" で出すため、名前とは分けて持つ
  currentLocationBadgePrefix: string;
  pinDetailLabel: (number: number, spotName: string) => string;
  spotChipLabel: (number: number, spotName: string, hasDetail: boolean) => string;
}

const ja: VisitorText = {
  languageName: '日本語',
  switchToLanguageLabel: '日本語に切り替える',

  searchPlaceholder: 'ここで検索',
  searchInputLabel: '施設についての質問',
  clearInputLabel: '入力をクリア',
  submitLabel: '送信',
  closeResultsLabel: '検索結果を閉じて入力に戻る',
  clearSearchAndReturnLabel: '検索をクリアして入力に戻る',
  clearSearchLabel: '検索をクリア',
  voiceRecordingLabel: '音声入力中（離して終了）',
  voiceIdleLabel: '音声入力（押している間だけ録音）',

  sheetHandleLabel: 'ボトムシートのドラッグハンドル',
  openSheetLabel: 'シートを開く',
  minimizeSheetLabel: 'シートを最小化',
  generatingLabel: '応答を生成中',

  generatingHeading: '応答を生成中…',
  askPromptHeading: '気になることを聞いてみてください',
  chatClosedHeading: 'いまは質問を受け付けていません',
  noSpotsHeading: '案内できる場所が見つかりませんでした',
  foundSpotsHeading: (count) => `${count} 件見つかりました`,
  citationsPrefix: '参照:',

  // 日本語では、サーバーの文（日本語）をそのまま出す。文が無いときだけ、決まった文にする
  httpErrorMessage: (_status, serverMessage) => serverMessage ?? '応答の生成に失敗しました',
  invalidResponseError: '応答を読み取れませんでした。時間をおいて、もう一度お試しください。',
  networkError: '通信に失敗しました。接続を確かめて、もう一度お試しください。',

  reopenResultsLabel: '検索結果を再表示',
  reopenResultsWithCountLabel: (count) => `検索結果を再表示（${count}件）`,
  reopenResultsButton: '結果を表示',
  reopenResultsWithCountButton: (count) => `結果を表示（${count}件）`,

  spotDetailLabel: (spotName) => `${spotName} の詳細`,
  closeLabel: '閉じる',
  officialSiteLink: '🔗 公式サイトでメニュー・詳細を見る ↗',

  mapImageMissing: 'このエリアにマップ画像が設定されていません。管理画面からアップロードしてください。',
  zoomInLabel: 'マップを拡大',
  zoomOutLabel: 'マップを縮小',
  currentLocationLabel: (anchorLabel) => `現在地: ${anchorLabel}`,
  currentLocationBadgePrefix: 'いま:',
  pinDetailLabel: (number, spotName) => `${number}. ${spotName}（タップで詳細）`,
  spotChipLabel: (number, spotName, hasDetail) =>
    hasDetail ? `${number}. ${spotName}（詳細あり）` : `${number}. ${spotName}`,
};

// 件数の入る英語の文の名詞。1 件だけ単数にする
function places(count: number): string {
  return count === 1 ? '1 place' : `${count} places`;
}

const en: VisitorText = {
  languageName: 'English',
  switchToLanguageLabel: 'Switch to English',

  searchPlaceholder: 'Search here',
  searchInputLabel: 'Ask about this facility',
  clearInputLabel: 'Clear input',
  submitLabel: 'Send',
  closeResultsLabel: 'Close results and return to search',
  clearSearchAndReturnLabel: 'Clear search and return to input',
  clearSearchLabel: 'Clear search',
  voiceRecordingLabel: 'Voice input on (release to stop)',
  voiceIdleLabel: 'Voice input (hold to record)',

  sheetHandleLabel: 'Bottom sheet drag handle',
  openSheetLabel: 'Expand sheet',
  minimizeSheetLabel: 'Minimize sheet',
  generatingLabel: 'Generating an answer',

  generatingHeading: 'Generating an answer…',
  askPromptHeading: 'Ask anything about this place',
  chatClosedHeading: "We're not taking questions right now",
  noSpotsHeading: 'No matching places found',
  foundSpotsHeading: (count) => `${places(count)} found`,
  citationsPrefix: 'Sources:',

  // サーバーの文は日本語なので使わず、状態の番号から選ぶ。
  // 400 と 429 は原因が複数ある（入力の誤り・エリアの指定の誤り、1 分の連打止め・1 日の上限）ので、どれにも当てはまる文にする
  httpErrorMessage: (status) => {
    switch (status) {
      case 400:
        return 'Your question could not be sent. Please check it and try again.';
      case 404:
        return 'The guide for this area was not found. Please scan the QR code again.';
      case 411:
      case 413:
        return 'Your question is too long. Please shorten it and try again.';
      case 429:
        return 'Too many questions. Please wait a while and try again.';
      case 500:
        return 'Could not generate an answer. Please try again later.';
      case 503:
        return 'Chat is currently unavailable.';
      default:
        return 'Something went wrong. Please try again later.';
    }
  },
  invalidResponseError: 'Could not read the response. Please try again later.',
  networkError: 'Could not connect. Please check your connection and try again.',

  reopenResultsLabel: 'Show results again',
  reopenResultsWithCountLabel: (count) => `Show results again (${places(count)})`,
  reopenResultsButton: 'Show results',
  reopenResultsWithCountButton: (count) => `Show results (${count})`,

  spotDetailLabel: (spotName) => `Details of ${spotName}`,
  closeLabel: 'Close',
  officialSiteLink: '🔗 See menu and details on the official site ↗',

  mapImageMissing: 'No map image is set for this area. Please upload one from the admin page.',
  zoomInLabel: 'Zoom in on the map',
  zoomOutLabel: 'Zoom out on the map',
  currentLocationLabel: (anchorLabel) => `You are here: ${anchorLabel}`,
  currentLocationBadgePrefix: 'Here:',
  pinDetailLabel: (number, spotName) => `${number}. ${spotName} (tap for details)`,
  spotChipLabel: (number, spotName, hasDetail) =>
    hasDetail ? `${number}. ${spotName} (details available)` : `${number}. ${spotName}`,
};

// 言語ごとの辞書。Record なので、VisitorLocale に足した言語の辞書が無いと型の検査で落ちる
export const VISITOR_TEXT: Record<VisitorLocale, VisitorText> = { ja, en };
