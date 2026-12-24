'use client';

/**
 * 定番のラベルの API（足す・直す・消す）を呼ぶフック。LabelRequestProvider の中で使う。
 *
 * 成功したら、サーバー側の一覧を読み直す。busy は画面の全体で共有し、どこかの変更が始まってから読み直しが
 * 終わるまで true なので、これでボタンを押せなくして、古い一覧に続けて操作させない。
 * 失敗したときの文言（error）は共有せず、呼んだ部品だけが持つ。そのときは一覧を読み直さない。
 */
import { useId, useState } from 'react';
import { useLabelRequestState } from './LabelRequestProvider';

const LABELS_API_PATH = '/api/admin/label-catalog';

/** 応答を読めなかったときの文言。サーバーまで届いていることもあるので、確かめ方を伝える。 */
const NO_RESPONSE_MESSAGE =
  '応答を受け取れず、変更できたか分かりません。画面を読み込み直して確かめてください。';

/** 送る内容。labelId を付けると、その 1 個が対象になる。 */
interface LabelRequest {
  method: 'POST' | 'PATCH' | 'DELETE';
  labelId?: string;
  body?: object;
}

/** API を 1 回呼び、失敗したら管理者に見せる文言を返す。成功なら null。 */
async function callLabelsApi({ method, labelId, body }: LabelRequest): Promise<string | null> {
  try {
    const path = labelId === undefined ? LABELS_API_PATH : `${LABELS_API_PATH}/${encodeURIComponent(labelId)}`;
    const res = await fetch(path, {
      method,
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    const data = await res.json();
    return data.success ? null : data.error || '変更に失敗しました';
  } catch {
    return NO_RESPONSE_MESSAGE;
  }
}

export function useLabelRequest() {
  const id = useId();
  const { busy, owner, run } = useLabelRequestState();
  const [error, setError] = useState<string | null>(null);

  /** 送って、成功したかを返す。 */
  function send(request: LabelRequest): Promise<boolean> {
    setError(null);
    return run(id, async () => {
      const failure = await callLabelsApi(request);
      setError(failure);
      return failure === null;
    });
  }

  return {
    /** 画面のどこかで変更中か。ボタンを押せなくする判定に使う。 */
    busy,
    /** この部品が始めた変更の最中か。入力欄に使う（ほかの行の変更で、入力中の欄まで止めないため）。 */
    ownBusy: busy && owner === id,
    error,
    clearError: () => setError(null),
    send,
  };
}
