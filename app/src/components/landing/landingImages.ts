/**
 * 紹介ページで使う画像。コードに取り込む方式にしている。
 *
 * 取り込んだ画像は、ビルドが /_next/static/media/<名前>.<ハッシュ>.<拡張子> に書き出して配る。
 * この経路は既にログインなしで開けて、実行用のイメージにも入るので、公開の許可リストもコンテナの定義も変えずに済む。
 * 画像を作り直すと URL のハッシュが変わるので、SNS 側に古い画像が残りにくい。
 *
 * - demo-map.webp: 動く見本の地図（架空の「ここドコ動物園」の地図の切り抜き。縦長）
 * - og-image.png: SNS で共有されたときに出る画像（1200×630）
 */
import demoMap from './demo-map.webp';
import ogImage from './og-image.png';

export { demoMap, ogImage };
