import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CONTACT_URL, DELETION_POLICY, OPERATOR_NAME } from './operatorInfo';
import PrivacyPage from './page';
import {
  LOG_RETENTION_DAYS,
  POLICY_INTRO,
  POLICY_LAST_UPDATED,
  POLICY_SECTIONS,
  formatPolicyDate,
} from './policyContent';

const allText = [POLICY_INTRO, ...POLICY_SECTIONS.flatMap((s) => [s.title, ...s.paragraphs])].join('\n');

function section(id: string) {
  const found = POLICY_SECTIONS.find((s) => s.id === id);
  if (!found) throw new Error(`section not found: ${id}`);
  return found;
}

describe('プライバシーポリシーの本文', () => {
  it('必要な項目がすべて入っている', () => {
    expect(POLICY_SECTIONS.map((s) => s.id)).toEqual([
      'questions',
      'external-ai',
      'voice-input',
      'cookies',
      'analytics',
      'rate-limit',
      'access-log',
      'retention',
      'deletion',
      'admin-login',
      'caution',
      'contact',
    ]);
  });

  it('見出しのアンカーと段落が重複しない（React の key に使うため）', () => {
    const ids = POLICY_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const paragraphs = POLICY_SECTIONS.flatMap((s) => s.paragraphs);
    expect(new Set(paragraphs).size).toBe(paragraphs.length);
  });

  it('質問をログに残すことと、外部の AI（Vertex AI / Gemini）への送信を述べる', () => {
    const text = section('questions').paragraphs.join('');
    expect(text).toContain('質問を送信し、サーバーで回答の処理が行われると');
    expect(text).toContain('ログに記録されます');
    // 入力しただけのものと、回数制限などで断られたものは記録しない、と条件を付けている
    expect(text).toContain('送信していない文字は、サーバーに届かないので記録されません');
    expect(text).toContain('回数の制限で断られた質問');
    expect(text).not.toContain('入力した質問は、アプリのサーバーのログに記録されます');
    expect(section('external-ai').paragraphs.join('')).toContain('Vertex AI（Gemini）');
  });

  it('AI に送る内容に、QR の現在地・エリア・スポット・距離を含め、端末の位置情報ではないと明記する', () => {
    const text = section('external-ai').paragraphs.join('');
    for (const word of ['現在地の名前と地図上の位置', 'エリアの名前', 'スポットの名前・ラベル・説明文', '距離', '案内文']) {
      expect(text).toContain(word);
    }
    expect(text).toContain('QR の設置場所などとして登録した値');
    expect(text).toContain('GPS などから位置情報を取得して送るものではありません');
  });

  it('来館者の Cookie は回数を数えるための 1 つだけで、名前（https と http）・中身・有効期限を述べる', () => {
    const text = section('cookies').paragraphs.join('');
    expect(text).toContain('質問の回数を数えるためだけに、Cookie を 1 つ使います');
    expect(text).toContain('はじめて質問を送信したときに、サーバーが発行します');
    for (const name of ['kokodoko_visitor', '__Host-kokodoko_visitor']) {
      expect(text).toContain(name);
    }
    expect(text).toContain('ランダムに作った番号だけ');
    expect(text).toContain('HttpOnly');
    expect(text).toContain('日本時間のその日の終わり（次の 0 時）まで');
    // 消しても受け付けなくても質問できる。ほかの保存の仕組みは無く、来館者の画面と管理画面には解析・広告を入れない
    expect(text).toContain('質問はできます');
    expect(text).toContain('はじめて質問したときと同じ扱い');
    expect(text).toContain('localStorage など、ほかに端末へ情報を保存する仕組みは使っていません');
    expect(text).toContain('来館者の画面と管理画面には、アクセス解析や広告のための仕組みを入れていません');
    // 紹介ページの解析の Cookie は別の節へ案内する。案内に書く見出しは、実際の節の見出しと一致させる
    expect(text).toContain(`「${section('analytics').title}」の項目をご覧ください`);
  });

  // 冒頭の説明の対象に、紹介ページを見るだけの人も含める
  it('冒頭の説明は、紹介ページをご覧の方も対象にする', () => {
    expect(POLICY_INTRO).toContain('紹介ページをご覧の方、来館者の方と管理者の方の情報');
  });

  // アクセス解析を使う範囲を取り違えて読まれないよう、使うページと使わないページの両方を固定する
  it('アクセス解析は紹介ページだけで使い、来館者の画面・管理画面・ポリシーのページでは使わないと述べる', () => {
    const { title, paragraphs } = section('analytics');
    const text = paragraphs.join('');
    expect(title).toBe('アクセス解析と外部への送信（Google アナリティクス）');
    expect(paragraphs).toHaveLength(7);
    expect(text).toContain('紹介ページ（トップページ）では');
    expect(text).toContain('来館者の画面、管理画面、このプライバシーポリシーのページでは使っていません。');
  });

  // 外部へ送る相手と中身、送らないもの
  it('アクセス解析の送信先と送られる情報を述べ、質問の内容は送らないと述べる', () => {
    const text = section('analytics').paragraphs.join('');
    expect(text).toContain('Google（Google LLC とその関係会社）へ');
    for (const word of ['開いたページの URL と題', '直前に見ていたページの URL', '開いた日時', 'ページを見ていた時間', 'Cookie の番号、IP アドレスです']) {
      expect(text).toContain(word);
    }
    expect(text).toContain('IP アドレスそのものは、使った後に破棄されます');
    expect(text).toContain('来館者の画面で送った質問の内容は、Google アナリティクスには送りません。');
  });

  // 何のために使うかと、広告には使わないこと
  it('アクセス解析の利用目的と、広告のための機能を使わないことを述べる', () => {
    const text = section('analytics').paragraphs.join('');
    expect(text).toContain('ページを改善するために');
    expect(text).toContain('集計された結果を、紹介ページの改善のために使います');
    expect(text).toContain('広告のための機能（Google シグナルと、広告のパーソナライズ）は使わない設定にしています');
  });

  // 端末に付く Cookie と、Google 側にデータが残る期間
  it('アクセス解析の Cookie の数・名前・有効期限と、データの保持期間を述べる', () => {
    const text = section('analytics').paragraphs.join('');
    expect(text).toContain('Cookie（ブラウザーに保存される小さな情報）を 2 つ使います');
    expect(text).toContain('名前は「_ga」と、「_ga_」で始まるものです');
    expect(text).toContain('最長 2 年');
    expect(text).toContain('アプリは、この Cookie を読み取らず、ログにも書き出しません');
    expect(text).toContain('2 か月の保持期間を過ぎると');
  });

  // 運営者の側で分かることと、利用者の側でできること。保持期間の話の直後、止める方法の前に置く
  it('アクセス解析の情報は運営者の側で見分けられないことと、Cookie を消した場合の扱いを述べる', () => {
    const { paragraphs } = section('analytics');
    const at = paragraphs.findIndex((p) => p.includes('どの方のものかを見分けられません'));
    expect(at).toBeGreaterThan(0);
    expect(paragraphs[at]).toContain('運営者の側では、どの方のものかを見分けられません');
    expect(paragraphs[at]).toContain('ブラウザーの Cookie を消すと、それまでの情報と結び付かなくなり');
    expect(paragraphs[at - 1]).toContain('2 か月の保持期間を過ぎると');
    expect(paragraphs[at + 1]).toContain('計測を止めたいときは');
    // 削除の依頼に応えられないとまでは言い切らない（問い合わせ先で受け付ける削除の方針と食い違わせない）
    expect(allText).not.toMatch(/応えられ|お応えでき/);
  });

  // 利用者が計測を止める手段と、Cookie の設定だけでは足りないことがある点
  it('アクセス解析を止める方法（オプトアウト アドオン）を述べる', () => {
    const text = section('analytics').paragraphs.join('');
    expect(text).toContain('「Google アナリティクス オプトアウト アドオン」');
    expect(text).toContain('それだけでは送信が止まらないことがあります');
  });

  // リンクの表示文字と行き先の組
  it('アクセス解析の節に、Google の説明とオプトアウト アドオンへのリンクを置く', () => {
    expect(section('analytics').links).toEqual([
      {
        label: 'Google のサービスを使用するサイトやアプリから収集した情報の Google による使用',
        href: 'https://policies.google.com/technologies/partner-sites?hl=ja',
      },
      {
        label: 'Google アナリティクス オプトアウト アドオン',
        href: 'https://tools.google.com/dlpage/gaoptout?hl=ja',
      },
    ]);
  });

  it('回数制限は Cookie の番号ごとで、IP アドレスでは数えず、データベースへの記録と自動削除を述べる', () => {
    const text = section('rate-limit').paragraphs.join('');
    expect(text).toContain('Cookie の番号ごとに数えます');
    expect(text).toContain('1 分あたり 5 回と、1 日あたり 30 回（日本時間の日付ごと）');
    expect(text).toContain('IP アドレスでは数えない');
    expect(text).toContain('質問できなくなることはありません');
    // 1 分の回数はメモリだけ。1 日の回数は番号と回数をデータベースに記録し、質問の内容は含めない
    expect(text).toContain('サーバーのメモリの中だけで数えます');
    expect(text).toContain('データベース（Firestore）に記録します');
    expect(text).toContain('質問の内容は、この記録に含めません');
    expect(text).toContain('日付が変わってからおよそ 1 日のうちに自動で消えます');
    expect(text).toContain('番号は、ログに書き出していません');
  });

  it('管理者が管理画面で見られる質問の範囲を、画面の実際の動きどおりに具体的に述べる', () => {
    const text = section('questions').paragraphs.join('');
    expect(text).toContain('最近の質問 10 件');
    expect(text).toContain('過去 7 日の場所が出なかった質問');
    expect(text).toContain('新しい 2,000 件までを数えます');
    // 数える対象と、開いて見られる範囲を分けて書く。上位 20 個は、場所を聞いていない質問と、それ以外で別々に数える
    expect(text).toContain('「場所を聞いていない質問」とそれ以外に分け');
    expect(text).toContain('それぞれ回数の多い上位 20 個（合わせて最大 40 個）について、まとまりごとに新しい 20 件まで');
    expect(text).toContain('過去 7 日のエラーになった質問 10 件');
  });

  it('質問の文と一緒にログに残るものに、AI が判定した質問の種類を含める', () => {
    const text = section('questions').paragraphs.join('');
    // ログには質問の文のほかに判定の結果も書かれるので、残るものの並びに入っていることを確かめる
    expect(text).toMatch(/質問の文のほか、[^。]*AI が判定した質問の種類（場所や個々の施設についての質問かどうかの区分）[^。]*、同じログに残ります/);
  });

  it('質問の文と一緒にログに残るものに、確かめられない時間や料金の件数と種類を含める', () => {
    const text = section('questions').paragraphs.join('');
    // 答えを返す前の確認で見つかった値は、件数と種類がログに書かれるので、残るものの並びに入っていることを確かめる
    expect(text).toMatch(/質問の文のほか、[^。]*登録された情報で確かめられない時間や料金が回答に含まれていたときはその件数と種類[^。]*、同じログに残ります/);
  });

  it('サービス全体の 1 日の上限と、チャットの休止を述べる', () => {
    const text = section('rate-limit').paragraphs.join('');
    expect(text).toContain('1 日に受け付ける質問の数に上限があります（現在は 200 問');
    expect(text).toContain('誰が送ったかは含みません');
    expect(text).toContain('その日は質問を送れなくなります');
    expect(text).toContain('ただいまチャットは休止中です。');
  });

  it('IP アドレスはアクセスログに残るが、回数の制限には使わないと述べる', () => {
    const text = section('access-log').paragraphs.join('');
    expect(text).toContain('IP アドレス');
    expect(text).toContain('IP アドレスは、このアクセスログには残りますが、質問の回数の制限には使いません。');
  });

  it('古い仕組み（IP ごとの回数制限、来館者側で Cookie を使わない）の文を残さない', () => {
    for (const old of [
      '来館者の画面では、Cookie を使いません',
      'Cookie を使いません',
      'IP アドレスをもとにした値',
      'IP アドレスごとの回数の制限',
      '複数の利用者をまとめて数える',
      '数える対象が多くなりすぎた',
      'IP アドレスが分からない場合',
      'アプリ自身は、IP アドレスをログに書き出していません',
      'ファイルやデータベースには保存せず、サーバーが再起動すると消えます。アプリ',
    ]) {
      expect(allText).not.toContain(old);
    }
    // 回数の制限の節に、IP アドレスで数える旨の文（「IP アドレス」は「数えない」の形でだけ出る）が無い
    const rateLimit = section('rate-limit').paragraphs.join('');
    expect(rateLimit.match(/IP アドレス[^。]*/g)).toEqual(['IP アドレスでは数えないので、施設の Wi-Fi など同じネットワークのほかの人の利用で、質問できなくなることはありません']);
  });

  it('質問の記録の節は、回数の記録に質問の内容が入らないことと、上限・休止で断った質問も記録しないことを述べる', () => {
    const text = section('questions').paragraphs.join('');
    expect(text).toContain('1 日の受け付け数の上限やチャットの休止で断られた質問');
    expect(text).toContain('データベースに記録するのは、回数の制限のための番号と回数だけです');
  });

  it('ログの保持期間は 30 日', () => {
    expect(LOG_RETENTION_DAYS).toBe(30);
    expect(section('retention').paragraphs.join('')).toContain('30 日間保管され');
    expect(section('deletion').paragraphs[0]).toContain('30 日');
  });

  it('管理者ログインの Cookie の名前（https と http の両方）と有効期間を述べる', () => {
    const text = section('admin-login').paragraphs.join('');
    for (const name of ['kokodoko_session', '__Host-kokodoko_session', 'kokodoko_oauth', '__Host-kokodoko_oauth']) {
      expect(text).toContain(name);
    }
    expect(text).toContain('12 時間');
    expect(text).toContain('暗号化はしていない');
  });

  it('製品名は「KoKoどこ？」で書き、古い表記（ここどこ）を残さない', () => {
    expect(POLICY_INTRO).toContain('「KoKoどこ？」');
    // 運営者の表記も製品名の表記にそろえる（冒頭の文に入るため）
    expect(OPERATOR_NAME).toBe('KoKoどこ？ 運営者（個人）');
    expect(allText).not.toContain('ここどこ');
  });

  it('質問欄に個人情報を書かないよう注意する', () => {
    expect(section('caution').paragraphs.join('')).toContain('個人情報');
  });

  it('問い合わせ先のリンクは問い合わせの節だけが出す', () => {
    expect(POLICY_SECTIONS.filter((s) => s.showContactLink).map((s) => s.id)).toEqual(['contact']);
    // 節ごとの外部リンクは解析の節にだけ置き、問い合わせ先をそこへ紛れ込ませない
    const linked = POLICY_SECTIONS.filter((s) => s.links);
    expect(linked.map((s) => s.id)).toEqual(['analytics']);
    expect(linked.flatMap((s) => s.links ?? []).map((l) => l.href)).not.toContain(CONTACT_URL);
  });

  it('問い合わせの節は、Issue が誰でも読めることと、個人情報を書かないことを案内する', () => {
    const text = section('contact').paragraphs.join('');
    expect(text).toContain('Issue');
    expect(text).toContain('誰でも読める');
    expect(text).toContain('個人情報');
  });

  it('削除の方針の節は、自動削除と個別依頼の方針の両方を載せる', () => {
    expect(section('deletion').paragraphs).toContain(DELETION_POLICY);
  });

  it('運営者の表記は本文に入り、仮の文字列や個人のメールアドレスは残っていない', () => {
    expect(POLICY_INTRO).toContain(OPERATOR_NAME);
    expect(allText).not.toMatch(/未定/);
    expect(allText).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(CONTACT_URL).toMatch(/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/issues$/);
  });

  it('削除の方針に、守れるか分からない約束（必ず・何日以内）を書かない', () => {
    expect(DELETION_POLICY).not.toMatch(/必ず|以内|すべて削除/);
    expect(DELETION_POLICY).toContain('できる範囲で対応');
    expect(DELETION_POLICY).toContain('特定できない場合があります');
  });
});

// リンクの属性の書き方や値の読み元まで固定したいので、ページのソースの形で確かめる
describe('プライバシーポリシーのページ（page.tsx）', () => {
  const page = readFileSync(join(__dirname, 'page.tsx'), 'utf8');

  it('問い合わせのリンクは新しいタブで開き、rel を付ける', () => {
    expect(page).toContain('href={CONTACT_URL}');
    expect(page).toContain('target="_blank"');
    expect(page).toContain('rel="noopener noreferrer"');
  });

  it('ページの題に製品名「KoKoどこ？」を付ける', () => {
    expect(page).toContain('title: `${POLICY_TITLE} | KoKoどこ？`');
  });

  it('検索エンジンに載ってよいので、robots の指定（noindex）を付けない', () => {
    expect(page).not.toMatch(/robots|noindex/);
  });

  it('運営者が決める値は operatorInfo.ts からだけ読む（ページにも本文にも直書きしない）', () => {
    expect(page).not.toContain('github.com');
    expect(readFileSync(join(__dirname, 'policyContent.ts'), 'utf8')).not.toContain('github.com/');
  });

  // ビルド時に作り置きした HTML には、応答ごとに変わる CSP の nonce を埋め込めず、script が動かなくなる。
  // 行の先頭から比べて、コメントに書いただけのものを数えない
  it('要求のたびに描画する（force-dynamic）', () => {
    expect(page).toMatch(/^export const dynamic = 'force-dynamic';$/m);
  });

  // CSP はページごとに違い、画面内だけの切り替えでは前のページのものが残るので、ページ全体を読み込み直す素の a にする
  it('トップへの導線は上下とも素の a で、next/link を使わない', () => {
    expect(page).not.toMatch(/from ['"]next\/link['"]/);
    expect(page).not.toContain('<Link');
    expect(page.match(/<a href="\/"/g)).toHaveLength(2);
  });
});

// 節のリンクは、実際に描いた HTML で確かめる
describe('プライバシーポリシーの画面のリンク', () => {
  const html = renderToStaticMarkup(createElement(PrivacyPage));
  // 指定した節の section 要素の中身だけを取り出す
  const sectionHtml = (id: string) => {
    const inner = html.match(new RegExp(`<section id="${id}"[^>]*>(.*?)</section>`))?.[1];
    if (inner === undefined) throw new Error(`section not rendered: ${id}`);
    return inner;
  };

  // 新しいタブで開く属性と、段落より後ろに並ぶことをまとめて固定する
  it('アクセス解析の節は、段落の後に 2 つのリンクを新しいタブで開く形で描く', () => {
    const { paragraphs, links = [] } = section('analytics');
    const expected = links
      .map(
        (link) =>
          `<p><a href="${link.href}" target="_blank" rel="noopener noreferrer" class="inline-block text-blue-600 hover:underline">${link.label}（新しいタブで開きます）</a></p>`,
      )
      .join('');
    expect(links).toHaveLength(2);
    expect(sectionHtml('analytics').endsWith(`${paragraphs[paragraphs.length - 1]}</p>${expected}`)).toBe(true);
  });

  // リンクを持たない節には何も足さない。外部リンクは、解析の 2 つと問い合わせの 1 つだけ
  it('リンクを持たない節にはリンクを出さず、問い合わせ先のリンクは contact の節に 1 つだけ出る', () => {
    const plain = POLICY_SECTIONS.filter((s) => !s.links && !s.showContactLink);
    expect(plain.length).toBeGreaterThan(0);
    expect(plain.filter((s) => sectionHtml(s.id).includes('<a ')).map((s) => s.id)).toEqual([]);
    // 属性は節の中で確かめる（ページのソースの文字列は、節のリンクと共通なので区別できない）
    expect(sectionHtml('contact')).toContain(`<a href="${CONTACT_URL}" target="_blank" rel="noopener noreferrer"`);
    expect(html.split(`href="${CONTACT_URL}"`)).toHaveLength(2);
    expect(html.match(/target="_blank"/g)).toHaveLength(3);
  });
});

describe('最終更新日', () => {
  // 日付の形が壊れていると、画面の表示も壊れる
  it('定数は実在する YYYY-MM-DD の日付', () => {
    expect(POLICY_LAST_UPDATED).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const date = new Date(`${POLICY_LAST_UPDATED}T00:00:00Z`);
    expect(date.toISOString().slice(0, 10)).toBe(POLICY_LAST_UPDATED);
  });

  // 月・日の先頭の 0 は付けない
  it('日本語の日付に整える', () => {
    expect(formatPolicyDate('2026-12-17')).toBe('2026年12月17日');
    expect(formatPolicyDate('2027-01-05')).toBe('2027年1月5日');
  });

  // ページに「最終更新日」として、定数の日付が time 要素で出る（見出しの次、本文の前）
  it('ページに最終更新日が出る', () => {
    const html = renderToStaticMarkup(createElement(PrivacyPage));
    expect(html).toContain(
      `最終更新日: <time dateTime="${POLICY_LAST_UPDATED}">${formatPolicyDate(POLICY_LAST_UPDATED)}</time>`,
    );
    // 位置が -1（見つからない）だと、下の前後の検査が意味なく通ってしまうので、先に見つかっていることを確かめる
    const headingAt = html.indexOf('<h1');
    const introAt = html.indexOf(POLICY_INTRO);
    const updatedAt = html.indexOf('最終更新日');
    expect(headingAt).toBeGreaterThanOrEqual(0);
    expect(introAt).toBeGreaterThanOrEqual(0);
    expect(updatedAt).toBeGreaterThanOrEqual(0);
    expect(updatedAt).toBeGreaterThan(headingAt);
    expect(updatedAt).toBeLessThan(introAt);
  });
});
