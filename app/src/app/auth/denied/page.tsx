/**
 * ログインしたアカウントが許可リストに無い（またはメールアドレスが未確認の）ときの画面。
 * 設定が無いときの 503 / 404 は middleware が返す（画面からは 503 を返せないため）。
 */
export const dynamic = 'force-dynamic';

export default function AuthDeniedPage() {
  return (
    <main className="mx-auto max-w-md p-8 space-y-4">
      <h1 className="text-xl font-bold">このアカウントでは利用できません</h1>
      {/* next/link は先読みでログインを始めてしまうので、素の a 要素にする */}
      <a href="/auth/login" className="inline-block text-blue-600 hover:underline">
        別のアカウントでログイン
      </a>
    </main>
  );
}
