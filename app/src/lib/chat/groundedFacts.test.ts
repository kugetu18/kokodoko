import { describe, expect, it } from 'vitest';
import {
  FOREIGN_NOTICES,
  buildFactSource,
  checkAnswerFacts,
  countUngroundedFacts,
  extractFacts,
  type AnswerFactCheckInput,
} from './groundedFacts';
import { DEFAULT_FALLBACK_MESSAGE } from './prompts';
import type { QuestionLanguage } from './questionLanguage';

/** 「種類:値」の並びにする（値の候補が複数なら | でつなぐ）。 */
const read = (text: string, language: QuestionLanguage | null = 'ja', asSource = false) =>
  extractFacts(text, { language, asSource }).map((f) => `${f.kind}:${f.keys.join('|')}`);
/** 時・分から、0 時からの分を作る。 */
const at = (h: number, m = 0) => h * 60 + m;

describe('extractFacts: 時刻', () => {
  it.each<[string, QuestionLanguage, string[]]>([
    ['17時まで', 'ja', [`time:${at(17)}`]],
    ['午後5時半まで', 'ja', [`time:${at(17, 30)}`]],
    ['午前９時３０分から', 'ja', [`time:${at(9, 30)}`]],
    // 午前・午後の決まらない時刻は、両方の候補を持つ
    ['5時に閉園', 'ja', [`time:${at(5)}|${at(17)}`]],
    ['夜12時まで', 'ja', [`time:${at(12)}|${at(0)}`]],
    ['夜9時まで', 'ja', [`time:${at(21)}`]],
    ['9〜17時', 'ja', [`time:${at(9)}|${at(21)}`, `time:${at(17)}`]],
    ['9：00～17：00', 'ja', [`time:${at(9)}|${at(21)}`, `time:${at(17)}`]],
    ['24時に閉まり、25時に消灯', 'ja', [`time:${at(0)}`, `time:${at(1)}`]],
    ['正午から', 'ja', [`time:${at(12)}`]],
    ['午前十時から午後五時三十分', 'ja', [`time:${at(10)}`, `time:${at(17, 30)}`]],
    ['24時間営業', 'ja', ['time:allday']],
    ['open until 5 PM', 'en', [`time:${at(17)}`]],
    ['from 9:30 a.m. to 5 p.m.', 'en', [`time:${at(9, 30)}`, `time:${at(17)}`]],
    ['9 to 5 pm', 'en', [`time:${at(9)}|${at(21)}`, `time:${at(17)}`]],
    ['from noon to midnight, open 24/7', 'en', ['time:allday', `time:${at(12)}`, `time:${at(0)}`]],
    ['12 am', 'en', [`time:${at(0)}`]],
    ['下午5点关门', 'zh-Hans', [`time:${at(17)}`]],
    ['上午9點半到晚上8點', 'zh-Hant', [`time:${at(9, 30)}`, `time:${at(20)}`]],
    ['오전 9시부터 오후 5시 30분까지', 'ko', [`time:${at(9)}`, `time:${at(17, 30)}`]],
  ])('%s', (text, language, expected) => {
    expect(read(text, language).sort()).toEqual([...expected].sort());
  });

  it.each<[string, QuestionLanguage]>([
    // 番号の記号は数字として読まない（①時計台 → 1時、①円形劇場 → 1円 にしない）
    ['①時計台トイレ、②円形劇場前AED、③ 時計塔の迷路', 'ja'],
    ['5時間お楽しみいただけます', 'ja'],
    ['おすすめは次の5点です', 'ja'],
    ['ATMは5箇所、2 階と 3 番ゲートにあります', 'ja'],
    ['一時的に閉めています', 'ja'],
    ['3 시설을 안내합니다. 2시간 걸립니다.', 'ko'],
    ['2 원형극장으로 가세요.', 'ko'],
    ['99:99 と 30時', 'ja'],
  ])('時刻や金額でない数字は拾わない: %s', (text, language) => {
    expect(read(text, language)).toEqual([]);
  });
});

describe('extractFacts: 金額・無料・距離', () => {
  it.each<[string, QuestionLanguage, string[]]>([
    ['大人1,000円、子ども５００円', 'ja', ['price:jpy:1000', 'price:jpy:500']],
    ['1万2千円と1.5万円と千円と三百円', 'ja', ['price:jpy:12000', 'price:jpy:15000', 'price:jpy:1000', 'price:jpy:300']],
    ['二万五千円、万円', 'ja', ['price:jpy:25000', 'price:jpy:10000']],
    ['¥1,200 or 300 yen or 40 JPY', 'en', ['price:jpy:1200', 'price:jpy:300', 'price:jpy:40']],
    ['JPY 500, USD 6', 'en', ['price:jpy:500', 'price:usd:6']],
    ['300日元、300日圓', 'zh-Hans', ['price:jpy:300', 'price:jpy:300']],
    ['1,000엔', 'ko', ['price:jpy:1000']],
    ['$5、5ドル、5美元', 'ja', ['price:usd:5', 'price:usd:5', 'price:usd:5']],
    ['5 dollars or 5 USD', 'en', ['price:usd:5', 'price:usd:5']],
    ['5달러, 7유로', 'ko', ['price:usd:5', 'price:eur:7']],
    ['₩900、900ウォン、900韩元', 'ja', ['price:krw:900', 'price:krw:900', 'price:krw:900']],
    ['900원, 900 won', 'ko', ['price:krw:900', 'price:krw:900']],
    ['€7、7ユーロ、7欧元', 'ja', ['price:eur:7', 'price:eur:7', 'price:eur:7']],
    // どの通貨か決めきれない単位は、どの通貨の可能性も残す
    ['300元', 'zh-Hans', ['price:jpy:300|usd:300|krw:300|eur:300']],
    // 範囲の始まりには、後ろの値の通貨を当てる
    ['300〜700円', 'ja', ['price:jpy:300', 'price:jpy:700']],
    ['5 to 10 dollars', 'en', ['price:usd:5', 'price:usd:10']],
    // 位の区切りの空白は、1 つの金額として読む
    ['1만 2천 원', 'ko', ['price:krw:12000']],
    ['2만 천 원, 3천 5백원, 1만 2천 5백 원', 'ko', ['price:krw:21000', 'price:krw:3500', 'price:krw:12500']],
    ['1만 500원, 1만 2,000원', 'ko', ['price:krw:10500', 'price:krw:12000']],
    ['1万 2千円、1万 千円', 'ja', ['price:jpy:12000', 'price:jpy:11000']],
    ['1만 2천~1만 5천 원', 'ko', ['price:krw:12000', 'price:krw:15000']],
    // 別々の数字は、間が空白だけでもつなげない
    ['2 個 500円、2 500円', 'ja', ['price:jpy:500', 'price:jpy:500']],
    ['1万 2万円、2千 1千円、3百 500円', 'ja', ['price:jpy:20000', 'price:jpy:1000', 'price:jpy:500']],
    ['1万 50000円', 'ja', ['price:jpy:50000']],
    ['0円です', 'ja', ['free:free']],
    ['入園料は無料です', 'ja', ['free:free']],
    ['免费入园', 'zh-Hans', ['free:free']],
    ['입장료는 무료입니다', 'ko', ['free:free']],
    ['Admission is free. Free parking is available.', 'en', ['free:free', 'free:free']],
    ['およそ415m先、1.2キロ先', 'ja', ['distance:415', 'distance:1200']],
    ['中央広場から0.3612の位置', 'ja', ['distance:raw']],
  ])('%s', (text, language, expected) => {
    expect(read(text, language)).toEqual(expected);
  });

  it('英語の free は、料金でない言い方では拾わない', () => {
    for (const text of ['Please feel free to ask.', 'It is a barrier-free restroom.', 'This area is free of smoke.']) {
      expect([text, read(text, 'en')]).toEqual([text, []]);
    }
  });

  it('長い数字の並びでも、読み取りに時間がかからない', () => {
    const started = performance.now();
    expect(read(`${'1'.repeat(8000)}。${'9百千万'.repeat(2000)}。${'9'.repeat(5000)}-`)).toEqual([]);
    expect(read('1万 2千 3百 '.repeat(4000))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('buildFactSource / countUngroundedFacts', () => {
  /** データに無い値の数の合計。 */
  const ungrounded = (data: string, answer: string, language: QuestionLanguage = 'ja', names: string[] = []) =>
    Object.values(countUngroundedFacts(answer, buildFactSource([data]), { language, names })).reduce((a, b) => a + b, 0);

  it.each<[string, string, QuestionLanguage]>([
    ['営業時間 9:00〜17:00', '午前9時から午後5時までです', 'ja'],
    ['営業時間 9:00〜17:00', '5時までです', 'ja'],
    ['営業時間 9:00〜17:00', 'It is open until 5 PM.', 'en'],
    ['営業時間 9:00〜17:00', '下午5点关门', 'zh-Hans'],
    ['営業時間 9:00〜17:00', '오후 5시까지입니다', 'ko'],
    ['営業時間 ９時～１７時', '17:00', 'ja'],
    // 単位の無い書き方のデータでも、答えを誤って外さない
    ['開館 10-17（月曜休館）', '10時から17時まで', 'ja'],
    ['料金（円） 大人 1000 / 小人 500', '大人は1,000円、小人は500円です', 'ja'],
    ['入園料 三百円', '300 yen', 'en'],
    ['Free entry for kids', '子どもは無料です', 'ja'],
    ['3歳以下のお子さまは入園料はかかりません', '3歳以下は無料です', 'ja'],
    ['入園料不要。', 'Admission is free.', 'en'],
    ['車いすの利用料はいただいておりません', '무료입니다', 'ko'],
    ['开放参观，不收费', '免费参观', 'zh-Hans'],
    ['平日は9時30分から19時30分まで', '9時半から午後7時半まで', 'ja'],
    ['夕食は6時から', '18時からです', 'ja'],
    ['入口から100m', '100メートル先です', 'ja'],
    ['入園料 2,600円', '2600日元', 'zh-Hans'],
    ['入園料 2,600円', '¥2,600 (2,600 yen)', 'en'],
    ['입장료 2,600엔', '2,600円です', 'ja'],
    ['ツアー 5ドル', '$5', 'en'],
    ['5〜10ドル', '5 dollars', 'en'],
    ['요금은 1만 2천 원입니다', '12,000원입니다', 'ko'],
    ['요금은 12,000원입니다', '1만 2천 원입니다', 'ko'],
    ['料金は1万 2千円', '12,000円です', 'ja'],
    // 通貨を決めきれない単位と、単位の無いデータは、数値が同じなら外さない
    ['入園料 300円', '300元', 'zh-Hans'],
    ['門票 300元', '300円です', 'ja'],
    ['大人 1000 / 小人 500', '1,000 yen', 'en'],
  ])('データ「%s」に対する「%s」は、データにある値', (data, answer, language) => {
    expect(ungrounded(data, answer, language)).toBe(0);
  });

  it.each<[string, string, QuestionLanguage]>([
    ['営業時間 9:00〜17:00', '18時までです', 'ja'],
    ['営業時間 午前9時〜午後5時', '午後9時までです', 'ja'],
    // 24 時間の書き方の範囲の始まりを、夜の時刻の根拠にしない
    ['営業時間 9:00〜17:00', '21時までです', 'ja'],
    ['営業時間 9時半〜17時', '21時半までです', 'ja'],
    ['営業 9〜17時', '21時までです', 'ja'],
    ['入園料 500円。予約不要', '入園は無料です', 'ja'],
    ['定員500人、電話 03-1234-5678', '500円です', 'ja'],
    ['大人 1,200円', '入園料は無料です', 'ja'],
    // 数値が同じでも、通貨が違えばデータに無い値
    ['大人 2,600円', 'Adults are $2,600.', 'en'],
    ['大人 2,600円', '어른은 2,600원입니다', 'ko'],
    ['大人 300〜700円', '300 dollars', 'en'],
    ['ツアー $5', '5ユーロです', 'ja'],
    ['요금은 1만 2천 원입니다', '2천 원입니다', 'ko'],
    ['', 'open until 6 PM', 'en'],
  ])('データ「%s」に対する「%s」は、データに無い値', (data, answer, language) => {
    expect(ungrounded(data, answer, language)).toBe(1);
  });

  it('登録名の中の数字や「無料」は数えず、数字だけの名前は文の値を隠さない', () => {
    expect(ungrounded('', '24時間ATMと100円ショップ、無料休憩所があります', 'ja', ['24時間ATM', '100円ショップ', '無料休憩所'])).toBe(0);
    expect(ungrounded('', '17時までです', 'ja', ['17'])).toBe(1);
  });

  it('言語と名前を省いても数えられる', () => {
    expect(countUngroundedFacts('17時、500円、無料、415m', buildFactSource([]))).toEqual({ time: 1, price: 1, free: 1, distance: 1 });
  });
});

describe('checkAnswerFacts', () => {
  const NOTICE = '時間・料金については、確かな情報がありません。';
  const check = (text: string, extra: Partial<AnswerFactCheckInput> = {}) =>
    checkAnswerFacts({
      text, sourceTexts: [], question: '質問', language: 'ja', names: [], fallbackMessage: '受付へどうぞ。', mode: 'replace', ...extra,
    });

  it('データに無い値を含む文だけを外し、決まった文を最後に 1 回だけ足す', () => {
    expect(check('トイレは①虹の橋トイレです。閉園は17時です。入園料は500円、子どもは無料です。お気をつけて！')).toEqual({
      text: `トイレは①虹の橋トイレです。お気をつけて！${NOTICE}受付へどうぞ。`,
      replaced: true,
      counts: { time: 1, price: 1, free: 1 },
      questionOnly: 0,
    });
  });

  it('全部の文が外れたら、決まった文だけになる', () => {
    expect(check('本日は午後5時までです').text).toBe(`${NOTICE}受付へどうぞ。`);
  });

  it('値が無い答え・データにある値だけの答えは、1 文字も変えない', () => {
    const text = ' トイレはこちら。\n17時まで。 ';
    expect(check(text, { sourceTexts: ['17:00 閉園'] })).toEqual({
      text, replaced: false, counts: { time: 0, price: 0, free: 0 }, questionOnly: 0,
    });
  });

  it("mode が 'record' なら、数えるだけで答えは変えない", () => {
    expect(check('17時までです。', { mode: 'record' })).toEqual({
      text: '17時までです。', replaced: false, counts: { time: 1, price: 0, free: 0 }, questionOnly: 0,
    });
  });

  it('距離は対象にしない。質問にだけある値は、別に数えて差し替えない', () => {
    expect(check('415m先です。17時については分かりません。', { question: '17:00に行けますか' })).toMatchObject({
      replaced: false, counts: { time: 0, price: 0, free: 0 }, questionOnly: 1,
    });
  });

  it('日本語: 登録の案内文が無い・空白だけなら既定の文。残した文に案内文がもうあれば繰り返さない', () => {
    for (const fallbackMessage of [undefined, '  ']) {
      expect(check('17時です。', { fallbackMessage }).text).toBe(`${NOTICE}${DEFAULT_FALLBACK_MESSAGE}`);
    }
    expect(check('17時です。詳しくは受付へどうぞ。').text).toBe(`詳しくは受付へどうぞ。${NOTICE}`);
  });

  it.each<[QuestionLanguage | null, string, string]>([
    ['en', 'Go to A. It closes at 5 p.m. Enjoy!', `Go to A. Enjoy! ${FOREIGN_NOTICES.en}`],
    ['ko', 'A로 가세요. 오후 5시까지입니다.', `A로 가세요. ${FOREIGN_NOTICES.ko}`],
    ['zh-Hans', '请前往A。下午5点关门。', `请前往A。${FOREIGN_NOTICES['zh-Hans']}`],
    ['zh-Hant', '請前往A。下午5點關門。', `請前往A。${FOREIGN_NOTICES['zh-Hant']}`],
    ['zh', '5点关门。', FOREIGN_NOTICES['zh-Hans']],
    // 質問の言語が決められないときは、答えの文字の種類で決める
    [null, '17時までです。', `${NOTICE}受付へどうぞ。`],
    [null, '17시까지입니다.', FOREIGN_NOTICES.ko],
    [null, '17点关门。', FOREIGN_NOTICES['zh-Hans']],
    [null, 'Ouvert de 9:00 à 17:00.', FOREIGN_NOTICES.en],
  ])('質問の言語 %s: 「%s」には、その言語の文を足す', (language, text, expected) => {
    expect(check(text, { language }).text).toBe(expected);
  });

  it('外国語の決まった文と日本語の文には、自分で拾ってしまう値を入れない', () => {
    for (const text of [...Object.values(FOREIGN_NOTICES), NOTICE, DEFAULT_FALLBACK_MESSAGE]) {
      expect(extractFacts(text, { language: 'zh' })).toEqual([]);
    }
  });

  it('文の区切り: 小数・a.m. の途中・曜日の前では切らず、登録名の中のピリオドや句点でも切らない', () => {
    const en = (text: string, names: string[] = []) => check(text, { language: 'en', names }).text;
    expect(en('Open from 9 a.m. to 5 p.m. Monday to Friday. See the map.')).toBe(`See the map. ${FOREIGN_NOTICES.en}`);
    expect(en('It costs 300 yen at No. 5 gate. See the map.')).toBe(`See the map. ${FOREIGN_NOTICES.en}`);
    expect(en('St. Mary Hall is here. It closes at 5 PM.', ['St. Mary Hall'])).toBe(`St. Mary Hall is here. ${FOREIGN_NOTICES.en}`);
    expect(check('「モーニング娘。の店」は17時までです。隣はカフェです。', { names: ['モーニング娘。の店'] }).text).toBe(
      `隣はカフェです。${NOTICE}受付へどうぞ。`
    );
  });

  it('文の区切り: ピリオドの後の閉じ引用符・閉じかっこまでを、1 つの文とする', () => {
    const en = (text: string) => check(text, { language: 'en' }).text;
    const place = 'The restroom is by the gate.';
    for (const first of [
      'The sign says "Admission is $5."',
      'The sign says “Admission is $5.”',
      "The sign says 'Admission is $5.'",
      '(Admission is $5.)',
      '(It closes at 5 p.m.)',
      'It says "We close at 5 p.m.")',
    ]) {
      expect(en(`${first} ${place}`)).toBe(`${place} ${FOREIGN_NOTICES.en}`);
      expect(en(`${place} ${first}`)).toBe(`${place} ${FOREIGN_NOTICES.en}`);
    }
    // 閉じる記号の後に小文字や数字が続くときは、同じ文の続きのまま
    expect(en(`The hall (open until 5 p.m.) is free of smoke. ${place}`)).toBe(`${place} ${FOREIGN_NOTICES.en}`);
    expect(en(`It costs $5 at "No." 5 gate. ${place}`)).toBe(`${place} ${FOREIGN_NOTICES.en}`);
    expect(en(`It is $1.5 (from 9 a.m.) Monday to Friday. ${place}`)).toBe(`${place} ${FOREIGN_NOTICES.en}`);
  });

  it('データや名前に項目の無い記録（undefined）が混ざっていても、例外にしない', () => {
    expect(check('17時です。', { sourceTexts: [undefined, '17:00'], names: [undefined, 'カフェ'] }).text).toBe('17時です。');
  });

  it('登録名は、伏せた後に 1 文字も変えずに戻す（長い名前を先に照らす）', () => {
    const names = ['虹の橋', '虹の橋トイレ$&', '24時間ATM'];
    expect(check('①虹の橋トイレ$&、②24時間ATM、③虹の橋です。500円です。', { names }).text).toBe(
      `①虹の橋トイレ$&、②24時間ATM、③虹の橋です。${NOTICE}受付へどうぞ。`
    );
  });
});
