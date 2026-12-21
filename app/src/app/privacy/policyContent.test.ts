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
    // 消しても受け付けなくても質問できる。ほかの保存の仕組みや解析・広告は無い
    expect(text).toContain('質問はできます');
    expect(text).toContain('はじめて質問したときと同じ扱い');
    expect(text).toContain('localStorage など、ほかに端末へ情報を保存する仕組みは使っていません');
    expect(text).toContain('アクセス解析や広告のための仕組みも入れていません');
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
    // 数える対象と、開いて見られる範囲を分けて書く
    expect(text).toContain('上位 20 個について、それぞれ新しい 20 件まで');
    expect(text).toContain('過去 7 日のエラーになった質問 10 件');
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

  it('問い合わせの節だけがリンクを出す', () => {
    expect(POLICY_SECTIONS.filter((s) => s.showContactLink).map((s) => s.id)).toEqual(['contact']);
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

// TSX は試験から読み込めないので、ページのソースの形で確かめる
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
