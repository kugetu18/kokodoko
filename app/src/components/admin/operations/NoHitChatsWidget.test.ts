import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ChatLogEntry } from '@/lib/ops/types';
import {
  formatNoHitTruncatedNotice,
  NO_HIT_NO_PLACE_MESSAGE,
  NO_HIT_NO_PLACE_UNREAD_MESSAGE,
} from './lib';
import NoHitChatsWidget from './NoHitChatsWidget';

// 記録の id は画面の title に出るので、質問文を含めず通し番号にする。
let seq = 0;

// 指定した種類の記録を、同じ質問文で回数ぶん作る。
function entries(
  userMessage: string,
  questionKind: ChatLogEntry['questionKind'],
  times: number = 1,
): ChatLogEntry[] {
  return Array.from({ length: times }, (_, i) => ({
    insertId: `id-${(seq += 1)}`,
    timestamp: new Date(Date.UTC(2026, 11, 1, 0, i)),
    severity: 'INFO',
    event: 'chat.answer_generated',
    areaId: 'area-a',
    userMessage,
    ...(questionKind !== undefined ? { questionKind } : {}),
  }));
}

// 画面を描き、閉じた枠の見出しの位置で、本体と枠の中身に分けて返す。枠が無ければ box は null。
function render(
  list: ChatLogEntry[],
  { truncated = false, errorMessage, unavailableMessage }: {
    truncated?: boolean;
    errorMessage?: string;
    unavailableMessage?: string;
  } = {},
) {
  const html = renderToStaticMarkup(
    createElement(NoHitChatsWidget, {
      noHitChats: { entries: list, truncated },
      areaNameMap: new Map([['area-a', '1 階']]),
      errorMessage,
      unavailableMessage,
    }),
  );
  const heading = html.match(/<details([^>]*)><summary[^>]*>場所を聞いていない質問（[^<]*<\/summary>/);
  if (!heading) return { html, main: html, box: null, boxAttributes: null, heading: null };
  return {
    html,
    main: html.slice(0, heading.index),
    box: html.slice(heading.index),
    boxAttributes: heading[1],
    heading: heading[0],
  };
}

describe('NoHitChatsWidget（場所を聞いていない質問の分け方）', () => {
  it('場所以外のほうが多いまとまりは、最初は閉じた枠に出し、本体には出さない', () => {
    const { main, box, boxAttributes, heading } = render([
      ...entries('トイレはどこ', 'place'),
      ...entries('営業時間は', 'info', 2),
      ...entries('営業時間は', 'place'),
    ]);
    expect(heading).toContain('場所を聞いていない質問（1 個のまとまり）');
    expect(boxAttributes).not.toContain('open');
    expect(main).toContain('「トイレはどこ」');
    expect(main).not.toContain('「営業時間は」');
    expect(box).toContain('「営業時間は」');
    expect(box).not.toContain('「トイレはどこ」');
  });

  it('閉じた枠の行は、本体と同じ形（回数・エリア・リンク・元の質問）', () => {
    const { box } = render(entries('営業時間は', 'info', 2));
    expect(box).toContain('2 回');
    expect(box).toContain('1 階');
    expect(box).toContain('スポットを見直す');
    expect(box).toContain('元の質問を見る（2 件）');
  });

  it('本体の行には場所以外と判定された回数、枠の行には場所と判定された回数の印を出す', () => {
    const { main, box } = render([
      ...entries('トイレはどこ', 'place', 2),
      ...entries('トイレはどこ', 'other'),
      ...entries('営業時間は', 'info', 3),
      ...entries('営業時間は', 'place', 2),
    ]);
    expect(main).toContain('>場所以外と判定 1 回</li>');
    expect(main).not.toContain('>場所と判定');
    expect(box).toContain('>場所と判定 2 回</li>');
    expect(box).not.toContain('>場所以外と判定');
  });

  it('枠の行に場所と判定された回数が無ければ、印を出さない', () => {
    const { box } = render([...entries('営業時間は', 'info', 2), ...entries('営業時間は', 'unknown')]);
    expect(box).not.toContain('>場所と判定');
  });

  it('案内所などのピンの印は、まとまりの行と元の質問の両方に出す', () => {
    const [pinned] = entries('営業時間は', 'info');
    const { box } = render([{ ...pinned, fallbackSpotIdUsed: 'spot-info' }]);
    expect(box).toContain('>案内所などのピン 1 回</li>');
    expect(box).toContain('>案内所などのピン</span>');
  });

  it('場所を聞いていないまとまりが 0 個なら、枠を出さない', () => {
    const { html, main, box } = render([
      ...entries('トイレはどこ', 'place'),
      ...entries('営業時間は', 'unknown', 2),
      ...entries('料金は', undefined),
    ]);
    expect(box).toBeNull();
    expect(main).toContain('「営業時間は」');
    expect(main).toContain('「料金は」');
    expect(main).not.toContain(NO_HIT_NO_PLACE_MESSAGE);
    expect(main).not.toContain('>場所以外と判定');
    // 枠が無くても、説明は分ける決まりとして正しく読める
    expect(html).toContain('「場所を聞いていない質問」の閉じた枠に分ける決まりです。');
    expect(html).not.toContain('下の「場所を聞いていない質問」');
  });

  it('本体が 0 個で枠だけあるときは、場所のほうが多いまとまりが無いと本体に出す', () => {
    const { main, box } = render([
      ...entries('営業時間は', 'info', 2),
      ...entries('営業時間は', 'place'),
    ]);
    expect(main).toContain(NO_HIT_NO_PLACE_MESSAGE);
    expect(main).not.toContain(NO_HIT_NO_PLACE_UNREAD_MESSAGE);
    expect(box).toContain('「営業時間は」');
  });

  it('上限で切れていて本体が 0 個なら、「ありません」と言い切らず、分け方も変わりうると知らせる', () => {
    const { main, box } = render(entries('営業時間は', 'info'), { truncated: true });
    expect(main).toContain(NO_HIT_NO_PLACE_UNREAD_MESSAGE);
    expect(main).not.toContain(NO_HIT_NO_PLACE_MESSAGE);
    expect(main).toContain(`注意：${formatNoHitTruncatedNotice(true, 1)}`);
    expect(box).toContain('「営業時間は」');
  });

  it('上限で切れていて本体に行があれば、注意の文と行を出し、枠が無くても注意の文は同じ', () => {
    const { main, box } = render(entries('トイレはどこ', 'place'), { truncated: true });
    expect(box).toBeNull();
    expect(main).toContain(`注意：${formatNoHitTruncatedNotice(true, 1)}`);
    expect(main).toContain('「トイレはどこ」');
    expect(main).not.toContain(NO_HIT_NO_PLACE_UNREAD_MESSAGE);
  });

  // 質問文は個人情報を含み得る。まとめた形は小文字になるので、大文字と小文字を区別せずに確かめる。
  it('質問文の 60 文字より後ろは、本体にも枠にも出さない', () => {
    const { html, main, box } = render([
      ...entries(`${'あ'.repeat(60)}MAINTAIL`, 'place'),
      ...entries(`${'い'.repeat(60)}BOXTAIL`, 'info'),
    ]);
    expect(main).toContain(`「${'あ'.repeat(60)}…」`);
    expect(box).toContain(`「${'い'.repeat(60)}…」`);
    expect(html.toLowerCase()).not.toContain('maintail');
    expect(html.toLowerCase()).not.toContain('boxtail');
  });

  it('本体と枠は、それぞれ上位 20 個と「ほかに n 個」を出す', () => {
    const list: ChatLogEntry[] = [];
    for (let i = 0; i < 21; i++) list.push(...entries(`料金${i}番`, 'info', 2));
    for (let i = 0; i < 22; i++) list.push(...entries(`売店${i}番`, 'place'));
    const { main, box, heading } = render(list);
    // 見出しの数は、上限で切る前のまとまりの数
    expect(heading).toContain('（21 個のまとまり）');
    expect(main.match(/元の質問を見る/g)).toHaveLength(20);
    expect(main).toContain('ほかに 2 個のまとまり（2 回）');
    expect(box!.match(/元の質問を見る/g)).toHaveLength(20);
    expect(box).toContain('ほかに 1 個のまとまり（2 回）');
  });

  it('記録が 0 件なら、枠も、枠だけのときの文も出さない', () => {
    const { html, box } = render([]);
    expect(box).toBeNull();
    expect(html).toContain('過去 7 日に、場所が出なかった質問はありません。');
    expect(html).not.toContain(NO_HIT_NO_PLACE_MESSAGE);
  });

  it.each([
    ['障害', { errorMessage: '失敗' }],
    ['未設定', { unavailableMessage: '未設定' }],
    ['0 件', {}],
    ['読み切れず 0 件', { truncated: true }],
  ])('枠が無いとき（%s）の説明は、分ける決まりとして書き、枠があるとは言わない', (_, options) => {
    const { html, box } = render([], options);
    expect(box).toBeNull();
    expect(html).toContain('「場所を聞いていない質問」の閉じた枠に分ける決まりです。');
    expect(html).not.toContain('下の「場所を聞いていない質問」');
  });

  it('個々の施設・設備の時間や料金だけの質問は枠に入ることがあるので、枠の中も確かめるよう説明する', () => {
    expect(render([]).html).toContain(
      '個々の施設・設備の時間や料金だけを聞く質問は、AI が場所以外と判定することが多く、この枠に入ることがあります。施設や設備の不足を調べるときは、枠の中も確かめてください。',
    );
  });

  it('調べる人向けの説明に、項目名 questionKind を出す', () => {
    expect(render([]).html).toContain('<code>jsonPayload.questionKind</code>');
  });
});
