/**
 * ログアウト後と、ログインに失敗したとき（?reason=failed）の画面。reason のそれ以外の値は無視する。
 * 設定が無いときの 503 / 404 は middleware が返す（画面からは 503 を返せないため）。
 */
export const dynamic = 'force-dynamic';

export default async function AuthSignedOutPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { reason } = await searchParams;
  const failed = reason === 'failed';

  return (
    <main className="mx-auto max-w-md p-8 space-y-4">
      <h1 className="text-xl font-bold">
        {failed ? 'ログインに失敗しました。もう一度お試しください。' : 'ログアウトしました'}
      </h1>
      {/* next/link は先読みでログインを始めてしまうので、素の a 要素にする */}
      <a href="/auth/login" className="inline-block text-blue-600 hover:underline">
        ログイン
      </a>
    </main>
  );
}
