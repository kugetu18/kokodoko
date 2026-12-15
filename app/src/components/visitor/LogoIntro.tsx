import Logo from '../brand/Logo';

/**
 * 来館者画面を開いた直後だけ、地図の上に重ねて出すロゴ。
 *
 * - 出し方と消え方は visitor.css の .logo-intro（CSS だけで動く。JS の状態を持たない）。
 *   サーバーが返した HTML が描かれた時点で動き始め、検索などで画面が描き直されても繰り返さない。
 * - 数秒で消える飾りなので、読み上げには出さない（製品名はタブの題にある）。
 *   ほかの画面では消えないロゴとして使うこともあるので、aria-hidden は Logo ではなくこちらに付ける。
 */
export default function LogoIntro() {
  return (
    <div className="logo-intro" aria-hidden="true">
      <Logo />
    </div>
  );
}
