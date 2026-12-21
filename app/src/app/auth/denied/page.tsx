/**
 * ログインしたアカウントが許可リストに無い（またはメールアドレスが未確認の）ときの画面。
 * 設定が無いときの 503 / 404 は middleware が返す（画面からは 503 を返せないため）。
 */
export const dynamic = 'force-dynamic';

// ログインへのリンクの色。明るい配色は白地で blue-600（5.17:1）。暗い配色の地（#0a0a0a）では blue-600 が 3.83:1 で
// 4.5:1 に届かないので、暗い配色のときだけ blue-500（5.38:1）にする
const LOGIN_LINK_CLASS = 'inline-block text-blue-600 hover:underline dark:text-blue-500';

export default function AuthDeniedPage() {
  return (
    <main className="mx-auto max-w-md p-8 space-y-4">
      <h1 className="text-xl font-bold">このアカウントでは利用できません</h1>
      {/* next/link は先読みでログインを始めてしまうので、素の a 要素にする */}
      <a href="/auth/login" className={LOGIN_LINK_CLASS}>
        別のアカウントでログイン
      </a>
    </main>
  );
}
