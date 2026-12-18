import { describe, expect, it } from 'vitest';
import { DEFAULT_VISITOR_LOCALE, VISITOR_TEXT, type VisitorLocale, type VisitorText } from './visitorText';

const ja = VISITOR_TEXT.ja;
const en = VISITOR_TEXT.en;

// 関数の項目に渡す見本の引数。名前は、英語の辞書に日本語が混ざっていないかを見るため、英字にする
const SAMPLE_COUNTS = [1, 3];
const SAMPLE_NUMBER = 2;
const SAMPLE_NAME = 'Cafe';
// エラーの文を選ぶ HTTP の状態の番号（英語で文を分ける番号と、そのほかの例として 200 と 502）
const SAMPLE_STATUSES = [200, 400, 404, 411, 413, 429, 500, 502, 503];

// 関数の項目を、見本の引数で呼んだ結果。ここに足し忘れた関数の項目は、「関数の項目は、すべて見本の引数で呼んで確かめている」の試験が見つける
function functionSamples(text: VisitorText): Record<string, string[]> {
  return {
    // 件数は単数と複数の両方
    foundSpotsHeading: SAMPLE_COUNTS.map((n) => text.foundSpotsHeading(n)),
    reopenResultsWithCountLabel: SAMPLE_COUNTS.map((n) => text.reopenResultsWithCountLabel(n)),
    reopenResultsWithCountButton: SAMPLE_COUNTS.map((n) => text.reopenResultsWithCountButton(n)),
    // サーバーの文が無いときの文（サーバーの文があるときは、その文がそのまま出うるので、ここでは見ない）
    httpErrorMessage: SAMPLE_STATUSES.map((status) => text.httpErrorMessage(status, null)),
    spotDetailLabel: [text.spotDetailLabel(SAMPLE_NAME)],
    currentLocationLabel: [text.currentLocationLabel(SAMPLE_NAME)],
    pinDetailLabel: [text.pinDetailLabel(SAMPLE_NUMBER, SAMPLE_NAME)],
    // 詳細の有無の両方
    spotChipLabel: [
      text.spotChipLabel(SAMPLE_NUMBER, SAMPLE_NAME, true),
      text.spotChipLabel(SAMPLE_NUMBER, SAMPLE_NAME, false),
    ],
  };
}

// 辞書の全項目の文字列（固定の文はそのまま、関数の項目は見本の結果）
function allStrings(text: VisitorText): [string, string][] {
  const samples = functionSamples(text);
  return Object.entries(text).flatMap(([key, value]): [string, string][] =>
    typeof value === 'string'
      ? [[key, value]]
      : (samples[key] ?? []).map((sample, i): [string, string] => [`${key}[${i}]`, sample]),
  );
}

// 仮名・漢字・全角の記号（英語の辞書に混ざっていてはいけない文字）
const JAPANESE_CHARS = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/;

const LOCALES = Object.keys(VISITOR_TEXT) as VisitorLocale[];

describe('言語ごとの辞書に共通の決まり', () => {
  // 言語は日本語と英語の 2 つ
  it('辞書は日本語と英語の 2 つ', () => {
    expect(LOCALES.sort()).toEqual(['en', 'ja']);
  });

  // 関数の項目の見本が足りていること（足りないと、空の文の検査をすり抜ける）
  it.each(LOCALES)('%s: 関数の項目は、すべて見本の引数で呼んで確かめている', (locale) => {
    const text = VISITOR_TEXT[locale];
    const functionKeys = Object.entries(text)
      .filter(([, value]) => typeof value === 'function')
      .map(([key]) => key)
      .sort();
    expect(Object.keys(functionSamples(text)).sort()).toEqual(functionKeys);
  });

  // 空の文があると、ボタンや読み上げが無言になる
  it.each(LOCALES.flatMap((locale) => allStrings(VISITOR_TEXT[locale]).map(([key, value]) => [locale, key, value])))(
    '%s: %s は空でない',
    (_locale, _key, value) => {
      expect(value.trim()).not.toBe('');
    },
  );

  // 切り替えのボタンは、切り替え先の言語の辞書から、その言語自身の名前を引く
  it('言語の名前は、その言語自身の言葉で書く', () => {
    expect(ja.languageName).toBe('日本語');
    expect(en.languageName).toBe('English');
    // 読み上げの文に、ボタンに見える名前を含める（見える文字と読み上げの名前を合わせる）
    for (const text of [ja, en]) {
      expect(text.switchToLanguageLabel).toContain(text.languageName);
    }
  });
});

describe('来館者画面の日本語の辞書', () => {
  // 既定の言語の辞書が引けること
  it('既定の言語は日本語で、辞書がある', () => {
    expect(DEFAULT_VISITOR_LOCALE).toBe('ja');
    expect(VISITOR_TEXT[DEFAULT_VISITOR_LOCALE]).toBe(ja);
  });

  // 件数の入る文は、以前の表示（コードに直接書いていた文）と同じ。空白と全角の括弧まで合わせる
  describe('件数の入る文', () => {
    it('見出し', () => {
      expect(ja.foundSpotsHeading(3)).toBe('3 件見つかりました');
      expect(ja.foundSpotsHeading(12)).toBe('12 件見つかりました');
    });

    it('再表示ボタンの読み上げ', () => {
      expect(ja.reopenResultsWithCountLabel(3)).toBe('検索結果を再表示（3件）');
      expect(ja.reopenResultsLabel).toBe('検索結果を再表示');
    });

    it('再表示ボタンの表示', () => {
      expect(ja.reopenResultsWithCountButton(3)).toBe('結果を表示（3件）');
      expect(ja.reopenResultsButton).toBe('結果を表示');
    });
  });

  // 名前や番号の入る文も、以前の表示と同じ
  describe('名前や番号の入る文', () => {
    it('スポットの詳細カードの読み上げ', () => {
      expect(ja.spotDetailLabel('カフェ')).toBe('カフェ の詳細');
    });

    it('現在地の読み上げと札', () => {
      expect(ja.currentLocationLabel('1Fインフォメーション')).toBe('現在地: 1Fインフォメーション');
      // 札は「前置き + 空白 + 名前」で描く（CurrentLocationPin）。前置きは以前の「いま: 」の前の部分
      expect(ja.currentLocationBadgePrefix).toBe('いま:');
    });

    it('ピンの読み上げ', () => {
      expect(ja.pinDetailLabel(2, 'カフェ')).toBe('2. カフェ（タップで詳細）');
    });

    it('チップの読み上げ（詳細の有無で変わる）', () => {
      expect(ja.spotChipLabel(2, 'カフェ', true)).toBe('2. カフェ（詳細あり）');
      expect(ja.spotChipLabel(2, 'カフェ', false)).toBe('2. カフェ');
    });
  });

  // 見た目が似ていて取り違えやすい 2 組。別の項目のまま、文字も変えない
  describe('似た文は別の項目のまま', () => {
    it('見出しの「…」あり・なしの 2 つ', () => {
      expect(ja.generatingHeading).toBe('応答を生成中…');
      expect(ja.generatingLabel).toBe('応答を生成中');
    });

    it('音声入力の 2 つの状態', () => {
      expect(ja.voiceRecordingLabel).toBe('音声入力中（離して終了）');
      expect(ja.voiceIdleLabel).toBe('音声入力（押している間だけ録音）');
    });
  });

  // 固定の文のうち、画面の操作に使うものの文字
  it('固定の文の文字', () => {
    expect(ja.searchPlaceholder).toBe('ここで検索');
    expect(ja.searchInputLabel).toBe('施設についての質問');
    expect(ja.clearInputLabel).toBe('入力をクリア');
    expect(ja.submitLabel).toBe('送信');
    expect(ja.closeResultsLabel).toBe('検索結果を閉じて入力に戻る');
    expect(ja.clearSearchAndReturnLabel).toBe('検索をクリアして入力に戻る');
    expect(ja.clearSearchLabel).toBe('検索をクリア');
    expect(ja.sheetHandleLabel).toBe('ボトムシートのドラッグハンドル');
    expect(ja.openSheetLabel).toBe('シートを開く');
    expect(ja.minimizeSheetLabel).toBe('シートを最小化');
    expect(ja.askPromptHeading).toBe('気になることを聞いてみてください');
    expect(ja.chatClosedHeading).toBe('いまは質問を受け付けていません');
    expect(ja.noSpotsHeading).toBe('案内できる場所が見つかりませんでした');
    expect(ja.citationsPrefix).toBe('参照:');
    expect(ja.closeLabel).toBe('閉じる');
    expect(ja.officialSiteLink).toBe('🔗 公式サイトでメニュー・詳細を見る ↗');
    expect(ja.mapImageMissing).toBe(
      'このエリアにマップ画像が設定されていません。管理画面からアップロードしてください。',
    );
    expect(ja.zoomInLabel).toBe('マップを拡大');
    expect(ja.zoomOutLabel).toBe('マップを縮小');
  });

  // 日本語では、サーバーの文（日本語）をそのまま出し、文が無いときだけ以前と同じ決まった文にする
  describe('エラーの文', () => {
    it('サーバーの文があれば、状態の番号に関わらずそのまま出す', () => {
      expect(ja.httpErrorMessage(429, '続けて質問できる回数を超えました。')).toBe('続けて質問できる回数を超えました。');
      expect(ja.httpErrorMessage(503, 'ただいまチャットは休止中です。')).toBe('ただいまチャットは休止中です。');
    });

    it('サーバーの文が無ければ「応答の生成に失敗しました」', () => {
      expect(ja.httpErrorMessage(500, null)).toBe('応答の生成に失敗しました');
    });

    it('読めない応答と通信の失敗は、決まった日本語の文', () => {
      expect(ja.invalidResponseError).toBe('応答を読み取れませんでした。時間をおいて、もう一度お試しください。');
      expect(ja.networkError).toBe('通信に失敗しました。接続を確かめて、もう一度お試しください。');
    });
  });
});

describe('来館者画面の英語の辞書', () => {
  // 日本語を拾う検査の形（式を誤ると、下の検査が何も拾わずに通ってしまう）
  it('日本語を拾う検査は、仮名・漢字・全角の記号を拾い、英字は拾わない', () => {
    for (const s of ['日本語', 'カフェ', 'いま', '（', '。']) expect(s).toMatch(JAPANESE_CHARS);
    for (const s of ['English', 'Show results (3)', 'Generating an answer…', '🔗 ↗']) expect(s).not.toMatch(JAPANESE_CHARS);
  });

  // 英語の画面に日本語が出ないこと（見本の名前は英字なので、混ざれば辞書の側の文字）
  it.each(allStrings(en))('%s に日本語が混ざっていない', (_key, value) => {
    expect(value).not.toMatch(JAPANESE_CHARS);
  });

  // 件数の入る文は、1 件だけ単数にする
  describe('件数の入る文の単数と複数', () => {
    it('見出し', () => {
      expect(en.foundSpotsHeading(1)).toBe('1 place found');
      expect(en.foundSpotsHeading(3)).toBe('3 places found');
    });

    it('再表示ボタンの読み上げ', () => {
      expect(en.reopenResultsWithCountLabel(1)).toBe('Show results again (1 place)');
      expect(en.reopenResultsWithCountLabel(12)).toBe('Show results again (12 places)');
    });

    it('再表示ボタンの表示（名詞を付けないので、単複で変わらない）', () => {
      expect(en.reopenResultsWithCountButton(1)).toBe('Show results (1)');
      expect(en.reopenResultsWithCountButton(3)).toBe('Show results (3)');
    });
  });

  // スポット名などの登録した文字は、日本語のまま英語の文に入る
  it('名前の入る文は、登録した名前をそのまま入れる', () => {
    expect(en.currentLocationBadgePrefix).toBe('Here:');
    expect(en.currentLocationLabel('1Fインフォメーション')).toBe('You are here: 1Fインフォメーション');
    expect(en.spotChipLabel(2, 'カフェ', true)).toBe('2. カフェ (details available)');
    expect(en.spotChipLabel(2, 'カフェ', false)).toBe('2. カフェ');
    expect(en.pinDetailLabel(2, 'カフェ')).toBe('2. カフェ (tap for details)');
    expect(en.spotDetailLabel('カフェ')).toBe('Details of カフェ');
  });

  // 英語では、サーバーの文（日本語）を使わず、状態の番号から選ぶ
  describe('エラーの文', () => {
    it('サーバーの文があっても使わない', () => {
      expect(en.httpErrorMessage(503, 'ただいまチャットは休止中です。')).toBe('Chat is currently unavailable.');
    });

    it.each([
      [400, 'Your question could not be sent. Please check it and try again.'],
      [404, 'The guide for this area was not found. Please scan the QR code again.'],
      [411, 'Your question is too long. Please shorten it and try again.'],
      [413, 'Your question is too long. Please shorten it and try again.'],
      [429, 'Too many questions. Please wait a while and try again.'],
      [500, 'Could not generate an answer. Please try again later.'],
      [503, 'Chat is currently unavailable.'],
    ])('%i', (status, message) => {
      expect(en.httpErrorMessage(status, null)).toBe(message);
    });

    it.each([200, 401, 502])('そのほかの番号（%i）は、決まった文', (status) => {
      expect(en.httpErrorMessage(status, null)).toBe('Something went wrong. Please try again later.');
    });

    it('読めない応答と通信の失敗は、決まった英語の文', () => {
      expect(en.invalidResponseError).toBe('Could not read the response. Please try again later.');
      expect(en.networkError).toBe('Could not connect. Please check your connection and try again.');
    });
  });
});
