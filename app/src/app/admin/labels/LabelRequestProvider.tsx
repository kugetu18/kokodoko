'use client';

/**
 * 定番のラベルの画面で、「送信中・一覧の読み直し中」の状態を 1 つにまとめて持つ部品。
 *
 * フォームや行が別々に持つと、ある行を消した直後に、古い一覧のままの別の行を操作できてしまう
 * （同じ語が 2 つあるときに「同じ語が定番に残る」と案内したまま両方を消すなど）。
 */
import { createContext, useContext, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';

interface LabelRequestState {
  /** 画面のどこかの変更が始まってから、一覧の読み直しが終わるまで true。 */
  busy: boolean;
  /** 最後に変更を始めた部品の番号。まだ無ければ null。 */
  owner: string | null;
  /** 変更を行う。request が true（成功）を返したら一覧を読み直す。結果をそのまま返す。 */
  run: (owner: string, request: () => Promise<boolean>) => Promise<boolean>;
}

const LabelRequestContext = createContext<LabelRequestState | null>(null);

export default function LabelRequestProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [owner, setOwner] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // refreshing は、router.refresh() で読み直した一覧が画面に出るまで true になる。
  const [refreshing, startRefresh] = useTransition();

  async function run(nextOwner: string, request: () => Promise<boolean>): Promise<boolean> {
    setOwner(nextOwner);
    setSending(true);
    const succeeded = await request();
    // 送信中から読み直し中へは同時に切り替わるので、間に押せる瞬間はできない。
    if (succeeded) startRefresh(() => router.refresh());
    setSending(false);
    return succeeded;
  }

  return (
    <LabelRequestContext.Provider value={{ busy: sending || refreshing, owner, run }}>
      {children}
    </LabelRequestContext.Provider>
  );
}

/** まとめて持っている状態を得る。LabelRequestProvider の外では使えない。 */
export function useLabelRequestState(): LabelRequestState {
  const state = useContext(LabelRequestContext);
  if (!state) throw new Error('LabelRequestProvider の中で使ってください');
  return state;
}
