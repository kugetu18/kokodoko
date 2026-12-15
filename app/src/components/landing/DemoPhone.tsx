/**
 * 動く見本（スマートフォンの枠の中に、地図・ピン・検索欄・回答のカードを重ねたもの）。
 *
 * - 飾りなので、本物のデータも AI も API も使わない。中身は demoScript.ts の定数だけ。
 * - 動きは landing.module.css の CSS だけで付ける。この部品はサーバー側で描く（'use client' を付けない）。
 * - 番号のピンと現在地のピンは、来館者画面の部品をそのまま使う（来館者画面の見た目が変わると見本も追いつく）。
 *   番号のピンは interactive={false} で、押せるボタンを出さない。
 * - 見本の全体を読み上げの対象から外す（aria-hidden）。中に押せる要素を置かないので、Tab でも移れない。
 *   代わりに読み上げ用の説明 1 文と、「動いているのは見本です」の注記を、呼ぶ側で枠の外に置く。
 */
import CurrentLocationPin from '@/components/visitor/CurrentLocationPin';
import NumberedPin from '@/components/visitor/NumberedPin';
import DemoAnswerCard from './DemoAnswerCard';
import DemoSearchPill from './DemoSearchPill';
import {
  DEMO_ANSWER_LEAD,
  DEMO_ANSWER_LINES,
  DEMO_CURRENT,
  DEMO_QUESTION,
  DEMO_SPOTS,
} from './demoScript';
import { demoMap } from './landingImages';
import styles from './landing.module.css';

// ピンの層の出し入れの動き（何番目のピンか → CSS の class）
const PIN_LAYER_CLASS = [styles.pin1, styles.pin2];

export default function DemoPhone() {
  return (
    <div
      aria-hidden="true"
      className={`${styles.phone} relative w-[272px] rounded-[2.75rem] border-[10px] border-brand-green bg-brand-green shadow-[0_20px_40px_-12px_rgba(8,60,36,0.45)] select-none`}
    >
      <div className="relative flex aspect-[9/18] flex-col overflow-hidden rounded-[2rem] bg-[#e7e5e4]">
        <DemoSearchPill question={DEMO_QUESTION} />
        <div className="relative flex-1 overflow-hidden">
          {/* 地図の箱は画像の縦横比のまま描く。ピンの位置は画像に対する割合なので、幅が変わってもずれない */}
          <div className="absolute inset-x-0 top-0">
            {/* Next の画像最適化（next/image）は使わない。サーバーで画像を変換して CPU を使ううえ、
                Cloud Run では変換の結果が残らず毎回変換し直すため。小さく書き出した画像をそのまま出す */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={demoMap.src}
              width={demoMap.width}
              height={demoMap.height}
              alt=""
              className="block h-auto w-full"
              draggable={false}
            />
            <CurrentLocationPin x={DEMO_CURRENT.x} y={DEMO_CURRENT.y} label={DEMO_CURRENT.label} />
            {DEMO_SPOTS.map((spot, i) => (
              // 拡大縮小の支点をピンの先端（画像に対する割合の位置）に合わせる
              <div
                key={spot.number}
                className={`${styles.pinLayer} ${PIN_LAYER_CLASS[i] ?? ''}`}
                style={{ transformOrigin: `${spot.x * 100}% ${spot.y * 100}%` }}
              >
                <NumberedPin
                  x={spot.x}
                  y={spot.y}
                  number={spot.number}
                  label={spot.label}
                  interactive={false}
                  showLabel={false}
                />
              </div>
            ))}
          </div>
        </div>
        <DemoAnswerCard lead={DEMO_ANSWER_LEAD} lines={DEMO_ANSWER_LINES} spots={DEMO_SPOTS} />
      </div>
    </div>
  );
}
