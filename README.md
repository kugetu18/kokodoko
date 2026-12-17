<h1>
  <img src="docs/images/logo.svg" alt="KoKoどこ？" width="260">
</h1>

「KoKoどこ？」は、施設内に貼った QR コードを読み取ると現在地が地図に表示され、AI に場所や案内を質問できる Web アプリです。来館者向けの画面と、運用者向けの管理画面があります。

来館者は、QR コードから開いた地図上で現在地を確認し、検索欄に「トイレはどこ」のように質問します。AI の回答と、該当するスポットを示す番号付きのピンが地図に表示されます。運用者は管理画面で、マップ画像の登録、スポットと QR コードの設置位置の指定、AI が参照する案内文（ナレッジ）の登録を行います。

<p>
  <img src="docs/images/demo.gif" alt="検索欄に「トイレはどこ？」と入れると、地図に番号のピンが 2 つ立ち、答えのカードが上がってきます" width="300">
  <br>
  <sub>※ 見本です（架空の「ここドコ動物園」）。</sub>
</p>

## デモ

https://kokodoko-7vpxlbsv7a-an.a.run.app

紹介ページ（LP）が開き、そこから来館者向けのデモの画面に入れます。AI チャットは、ふだんは休止中です。質問を送ると「ただいまチャットは休止中です。」と返ります。

<p>
  <img src="docs/images/visitor.png" alt="デモの来館者画面（スマートフォンの幅）。動物園の地図に現在地のピンと検索欄が出ています" width="240">
  <br>
  <sub>実際に動いているデモの来館者画面です。</sub>
</p>

## 主な機能

来館者向け（認証なしで利用できる画面）

- QR コードのアンカーから開く地図画面（`/g/{anchorId}`）。現在地のピンを表示します
- 検索欄に自然文で質問すると、AI が該当するスポットを選び、回答文を返します。スポットは番号付きのピンとチップで表示されます
- 地図のドラッグ移動とズーム、ピンとチップの相互連動、ボトムシートでの回答表示
- 画像または URL を登録したスポットの詳細カード
- 登録したナレッジを根拠にした回答と、その出典の表示
- 紹介ページ（LP。`/`）。ログインなしで開けます。サービスの概要と、動く見本を載せています。運営する人向けの節では、入れたあとに管理画面で分かること（AI の費用の目安、場所が出なかった質問、エラーになった質問、1 日の上限とチャットのオン・オフ）を、固定の文で紹介しています。データベースも AI も呼ばず、ログインの設定（OAuth とセッション）も見ないので、その設定が無くても開けます。正規の URL と SNS で共有されたときの指定は、公開元 URL（`APP_ORIGIN`）から作ります（要求の Host からは作りません）。`APP_ORIGIN` が未設定か不正なときは、これらを出さず、題と説明だけを返します。「デモの画面をひらく」のリンクの下に、同じ画面をひらく QR コードを置きます（PC で見ている人がスマートフォンで読むと、来館者と同じ体験ができます）。QR は `APP_ORIGIN` が https のときだけ出し、未設定・不正・http（localhost を含む）のときは出しません（リンクは出ます）。スマートフォンの幅では QR を隠します。検索エンジンに載せてよいページです
- プライバシーポリシー（`/privacy`）。ログインなしで開けます。質問のログへの記録、外部の AI への送信、Cookie、回数制限、ログの保持期間を説明しています。来館者画面（`/g/*`）は、検索エンジンに載せない指定（noindex）つきです

管理者向け（`/admin` 配下。Google ログインで保護。許可リストにあるアカウントだけが入れます）

- エリアの作成・削除と、マップ画像のアップロード
- マップ画像上のクリックによるスポットと QR アンカーの配置。スポットには名前、ラベル、説明文、画像（PNG / JPEG / WebP、10 MB まで）、URL を設定できます。登録した画像（マップ画像を含む）はサーバーが自動で WebP に変換して保存します。大きい画像は縦横比を保ったまま縮め、写真の付帯情報（撮影場所など）は取り除きます
- アンカーごとの QR コード生成と画像としての保存
- 全エリアの QR の一覧（`/admin/anchors`）。管理画面（`/admin`）の右上のリンクから開けます
- ナレッジ（タイトルと本文）の登録。エリアごとのものと、全エリア共通のものがあります
- 答えられないときの返答（返す文と、ピンを立てるスポット）の設定
- 運用モニタリング画面（`/admin/operations`）。来館者の質問と、AI の費用の目安を見られます
  - 最近の質問（質問ごとの費用の目安つき）と、エラーになった質問
  - 場所が出なかった質問。過去 7 日分（新しい 2,000 件まで）を数え、書き方の違い（？の有無や「はどこですか」など）だけをそろえてエリアごとにまとめ、回数の多い順に出します。回数は人数ではありません。各まとまりに、答えられず、案内所などのピンを立てた回数の印が付き、元の質問は、回数の多い上位 20 個のまとまりについて、それぞれ新しい 20 件まで開いて見られます。各行の「スポットを見直す」から、そのエリアのスポットの編集へ移れます。AI は場所を探すときにスポットの名前とラベルを見るので、まずラベルを見直します
  - 最近の 10 件の費用の目安の平均、過去 24 時間に答えた質問の数、費用の目安の計算条件（モデル、単価、為替）
  - よく使われている自由ラベル（見るだけの一覧）。定番のラベル（コードのカタログ `SPOT_CATEGORIES`）に加えるかを決める材料になります
- チャットの切り替え画面（`/admin/chat`）。チャットの受付をオン・オフできます。今日の受付数と 1 日の上限も表示します

<p>
  <img src="docs/images/operations.png" alt="デモの運用モニタリング画面。よく使われている自由ラベル、費用の目安、最近の質問 10 件が並び、その下に場所が出なかった質問が回数つきで並んでいます。いちばん上のまとまりは、元の 3 つの質問が開いて見えています" width="720">
  <br>
  <sub>実際に動いているデモの運用モニタリング画面です。場所が出なかった質問は、書き方の違いだけをそろえてまとめ、回数の多い順に並べています。「スポットを見直す」から、そのエリアのスポットの編集へ移れます。</sub>
</p>

管理画面へは `/admin` を開きます（`/` は、ログインなしで開ける紹介ページです）。

## 費用を把握し、抑える工夫

- 運用モニタリング画面で、質問ごとの費用の目安（「最近の質問」）と、最近の 10 件の平均の費用（「まとめ（最近）」）が見られます。AI の応答が返したトークン数（入力と出力。1 回の質問で呼ぶ 2 回分の合計）に、設定した単価と為替を掛けて計算します。単価と為替は環境変数（`LLM_PRICE_*`、`COST_ESTIMATE_USD_JPY`）で設定し、同じ画面の「費用の目安の計算条件」に、モデル・単価・為替が出ます。数字は Cloud Logging のログから読むので、鍵なしの手元（`LOG_QUERY=none`）では出ません。
- 費用は、設定した単価と為替にもとづく目安で、実際の請求額そのものではありません。入力か出力の単価が未設定、または単価や為替の値が不正なときは、費用は「-」と表示され、理由が画面に出ます。過去の質問の費用は、その質問を受けた時点の設定で計算した値のままです。
- サービス全体で、1 日（日本時間）に受け付ける質問の数に上限があります（既定は 200 問）。管理画面からは、この上限を変えることも、今日の受付数を戻すこともできません。上限の値は導入するときに決められ、切り替えの文書（Firestore の `kokodoko/default/chatControl/current`）に `dailyLimit` を書くと、既定の 200 問より優先されます（チャットのオン・オフの操作は、この項目を書き換えません）。
- チャットは、管理画面からいつでもオン・オフできます。
- 来館者ごと（ブラウザの Cookie 1 つごと）にも回数の制限があります（既定は 1 分に 5 回、1 日に 30 回。環境変数で変えられます）。IP アドレスでは数えません。
- データはためこまないようにしています。
  - 来館者ごとの回数の記録には、質問を受けるたびに、次の日本時間 0 時を期限として書き込みます。期限を過ぎた記録は、Firestore の TTL（期限が来た記録を自動で消す機能）で消えます。削除は期限ぴったりではなく、遅れることがあります。回数の判定には期限を使わないので、遅れても動作は変わりません。
  - コンテナイメージは、稼働中の版と一つ前の版を残し、ほかは作成から 1 日を過ぎると自動で消す対象になります（反映に 1 日ほどかかります）。デプロイのたびに、この 2 つの版の目印（タグ）を付け替えます。
  - ログは、Cloud Logging の既定の保持期間（30 日）が過ぎると自動で消えます。

## 技術構成

| 領域 | 内容 |
|---|---|
| フレームワーク | Next.js 15（App Router、Route Handlers）、React 18、Tailwind CSS 3 |
| 言語 | TypeScript 5.9 |
| データ | Firestore（スポット・エリア・アンカー・ナレッジの索引） |
| ファイル | Cloud Storage の非公開バケット。画像は Route Handler 経由で配信します |
| ナレッジ検索 | BM25（MiniSearch、`Intl.Segmenter` による日本語の分かち書き）と埋め込みベクトルの cosine を RRF で統合するハイブリッド検索。環境変数で Vertex AI Search にも切り替えられます（本番は hybrid で、インフラは Vertex AI Search を用意していません） |
| LLM | 質問ごとに 2 回呼び出します。1 回目で該当スポットを選び、2 回目でスポットとナレッジをもとに回答文を作ります。Gemini（Vertex AI、既定）、OpenAI、Anthropic を `LLM_PROVIDER` で選べます |
| 保護 | 管理画面（全 QR の一覧 `/admin/anchors` を含む）と更新系 API は middleware の Google ログイン（許可リスト方式、セッションは 12 時間）。チャット API は、来館者の Cookie（質問の回数を数えるためだけの 1 つ）ごとの回数制限と、サービス全体の 1 日の上限つきで、管理画面でチャットを休止にできます。IP アドレスは回数の制限に使いません。利用者向けにログインなしで開けるのは、紹介ページ（`/`。完全一致だけ）、来館者画面、プライバシーポリシー（`/privacy`）と、来館者画面が呼ぶ API（チャット、地図画像）です。死活確認、ログインの入口、Next.js の内部の配信など、そのほかの公開パスは [docs/SETUP.md](./docs/SETUP.md) の「認証（Google ログイン）」の表にまとめています。表に無いパスはすべてログインが要ります |
| テスト | Vitest |
| CI | GitHub Actions（typecheck、lint、カバレッジつきテスト、build、Docker イメージのビルドと起動確認）。実装を選ぶ入口のファイルにはカバレッジのしきい値（100%）を設けています。起動確認では、画像変換（sharp）が WebP を書けること、`/privacy` がログインなしで開くこと、画像変換の入口（`/_next/image`）が閉じていること、テスト用の設定（`DATA_STORE=memory`）が本番モードで拒否されることも確かめます |
| デプロイ | このリポジトリには、デプロイのワークフローを置いていません。本番へのデプロイは、非公開のリポジトリから、GitHub Actions で行っています。Cloud Run にトラフィックなしで新しいリビジョンを作り、確認が通ってから切り替える流れです（[docs/SETUP.md](./docs/SETUP.md) の「品質ゲート」の節） |
| 実行環境 | Node.js 22（`app/package.json` の `engines` は `>=22.18`）。`app/Dockerfile` は `node:22-bookworm-slim` の multi-stage ビルドで、非 root で動かします。実行環境の設定（環境変数・シークレット・スケーリング）は、このリポジトリの `infra` フォルダの Terraform が管理します（[infra/README.md](./infra/README.md)） |

## 動かし方

必要なもの: Node.js 22.18 以上。GCP のアカウントや鍵なしで、管理画面での登録とマップの表示まで動きます。AI チャットの回答だけは、LLM の接続情報が要ります。

```bash
cd app
npm ci
cp .env.example .env.local
# .env.local の「実装の選択」にある次の 5 つを、鍵なしの値にする（すでにある同じ名前の行を直す。EMBEDDING_PROVIDER 以外の 4 つは、行頭の # を外す。EMBEDDING_PROVIDER の行は、もともと # が無いので、値だけを入れる）
#   DATA_STORE=memory
#   BLOB_STORE=memory
#   KNOWLEDGE_SEARCH=hybrid
#   EMBEDDING_PROVIDER=none
#   LOG_QUERY=none
npm run dev
```

ほかの変数は空のままで動きます。同じ手順を [docs/SETUP.md](./docs/SETUP.md) の「ローカル開発」にも載せています。

起動後、http://localhost:3000 を開くと紹介ページが表示されます。管理画面は http://localhost:3000/admin です。管理画面の認証設定（`ADMIN_OAUTH_CLIENT_ID`、`ADMIN_OAUTH_CLIENT_SECRET`、`ADMIN_SESSION_SECRET`、`ADMIN_ALLOWED_EMAILS`、`APP_ORIGIN`）がすべて未設定の場合、開発サーバーでは認証なしで開けます。本番（`NODE_ENV=production`）では閉じる（503）設計です。Google ログインを試すときの設定は [docs/SETUP.md](./docs/SETUP.md) の「保護とレート制限」と「管理画面の Google ログイン用 OAuth クライアントの作成」を参照してください。`ADMIN_SESSION_SECRET` は `openssl rand -base64 48` で作ります。

- 鍵なしの設定では、データとファイルはメモリ上にあります。開発サーバーを止めると消えます。本番用の起動（`next start`、コンテナ）では、メモリのモードは使えません。
- 管理画面でエリア、マップ、スポット、QR アンカーを作る流れは、[docs/SETUP.md](./docs/SETUP.md) の「動作確認」にあります。
- 紹介ページの「デモの画面をひらく」は、公開のデモ環境のアンカーの ID を指すので、手元では「QRが見つかりません」になります。手元で試すときは、`app/src/components/landing/landingConfig.ts` の `DEMO_ANCHOR_ID` を自分の環境のアンカーの ID に替えるか、空にします（空にするとリンクも QR も出ません）。手元の `APP_ORIGIN` は http なので、QR は出ません。
- AI チャットは、初めはオフです。`/admin/chat` でオンにするまで、`POST /api/chat` は 503「ただいまチャットは休止中です。」を返します。回答には、LLM の設定（`LLM_PROVIDER`、`LLM_MODEL` と、そのプロバイダの接続情報）が別に必要です。
- GCP リソースは、このリポジトリの `infra` フォルダの Terraform で作ります（[infra/README.md](./infra/README.md)）。環境変数の一覧は [docs/SETUP.md](./docs/SETUP.md) と `app/.env.example` にまとめています。

## 品質の確認

`app/` で実行します。

```bash
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint（警告も不可）
npm run test           # Vitest
npm run test:coverage  # カバレッジつき
npm run build          # next build
```

typecheck、lint、test、build は環境変数や GCP の認証情報なしで通ります。

## ディレクトリ構成

```
.
├── app/                         # Next.js 本体
│   ├── src/
│   │   ├── app/                 # 画面と Route Handlers
│   │   │   ├── page.tsx         #   紹介ページ LP（公開。データを読まない）
│   │   │   ├── g/[anchorId]/    #   来館者画面（QR の飛び先）
│   │   │   ├── privacy/         #   プライバシーポリシー（公開）
│   │   │   ├── admin/           #   管理画面（エリア、全 QR の一覧、ナレッジ、運用モニタリング、チャットの切り替え）
│   │   │   └── api/             #   チャット、エリア、スポット、アンカー、ナレッジ、画像配信、health
│   │   ├── components/          # 来館者画面・管理画面の UI
│   │   ├── lib/                 # chat / llm / search / embedding / data / blob / auth / rateLimit / ops など
│   │   └── middleware.ts        # Google ログイン
│   ├── scripts/                 # ナレッジの再索引と、検索・チャットの評価用 CLI
│   ├── Dockerfile
│   └── package.json
├── docs/
│   └── SETUP.md                 # セットアップ手順
├── infra/                       # Terraform（GCP 環境の定義）
├── LICENSE                      # MIT（コードのみ。下の「ライセンス」を参照）
└── .github/workflows/
    └── ci.yml                   # CI
```

## 現在の状態

デモが公開されています（上の「デモ」）。手元では、GCP なしで、管理画面・登録・マップの表示まで動かせます。AI チャットには、LLM の接続情報が要ります。

## ライセンス

- コードは MIT ライセンスです（[LICENSE](./LICENSE)）。コードとして読む・学ぶ・直して使うのは、MIT のとおり自由です。
- ただし、次のものを、ロゴや名前（ブランド）として使う権利は許していません。同じ名前やロゴで、自分のサービスを出すことはできません。
  - ロゴの形（SVG の path）が入っているファイル: `app/src/components/brand/Logo.tsx`、`app/src/app/icon.svg`、`app/src/app/favicon.ico`、`app/src/app/apple-icon.png`、`docs/images/logo.svg`。ロゴを表示する `app/src/components/visitor/LogoIntro.tsx` も、ロゴの扱いとして同じです。
  - 名前「KoKoどこ？」
  - 紹介ページの地図の画像: `app/src/components/landing/demo-map.webp`
  - OG 画像: `app/src/components/landing/og-image.png`（ロゴと地図の画像も入っています）
  - 画面の画像: `docs/images/demo.gif`、`docs/images/visitor.png`（紹介ページの地図の画像が写っています）、`docs/images/operations.png`（運用モニタリング画面。地図は写っていません）
- フォークして使うときは、ロゴ、名前、画像を、自分のものに差し替えてください。
- 書体 Zen Maru Gothic は SIL Open Font License です（ライセンス全文は [app/src/styles/brand/zen-maru-gothic/OFL.txt](./app/src/styles/brand/zen-maru-gothic/OFL.txt)）。
- 画像の変換に sharp（Apache-2.0）を使っています。sharp が同梱する libvips は LGPL-3.0-or-later です。

### 素材の出どころ

次の 5 点は、いずれも Claude と Gemini を使って作成しました。

- `app/src/app/icon.svg`: ブラウザのタブなどに出る SVG のアイコン
- `app/src/app/favicon.ico`: ブラウザ用の ICO 形式のアイコン
- `app/src/app/apple-icon.png`: iOS のホーム画面に追加したときのアイコン
- `app/src/components/landing/demo-map.webp`: 紹介ページの見本に使う、動物園を描いた地図のイラスト
- `app/src/components/landing/og-image.png`: SNS で共有されたときに出る OG 画像（1200×630）

`docs/images/demo.gif` は、紹介ページの見本を写したもの、`docs/images/visitor.png` は、デモの来館者画面を写したものです。写っている地図は、上の `demo-map.webp` と同じイラストです。`docs/images/logo.svg` は、アプリのロゴと動きを 1 つの SVG にまとめたもの、`docs/images/operations.png` は、デモの運用モニタリング画面を写したものです。
