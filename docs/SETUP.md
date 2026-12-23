# KoKoどこ？ セットアップ手順

ローカル開発・アプリの設定・運用の手順。GCP リソースは、このリポジトリの `infra` フォルダの Terraform で作る（手順は [infra/README.md](../infra/README.md)）。

> `<PROJECT_ID>`、`<DATASTORE_ID>`、`<GITHUB_OWNER>` などの山括弧の値は、自分の環境の値に読み替える。

## 概要

- **目的**: デモ用の最小実装。マップ画像 + スポット配置 + 検索 + ナレッジ検索（BM25 ＋ 埋め込み）と Gemini チャットの動作検証
- **構成**: Cloud Run サービス `kokodoko`（`asia-northeast1`）。Next.js 本体は `app/` 配下

## 前提

| 項目 | 値 |
|---|---|
| GCP プロジェクト ID | `<PROJECT_ID>` |
| リージョン | `asia-northeast1` |
| GitHub リポジトリ | `<GITHUB_OWNER>/kokodoko` |
| Node.js ランタイム | `app/Dockerfile` の `node:22-bookworm-slim`。`engines.node` は 22.18 以上 |
| Next.js バージョン | 15.5.x |

## 事前準備（GCP リソース）

GCP リソースは `infra` フォルダの Terraform が作る。API の有効化（`aiplatform`、`artifactregistry`、`cloudresourcemanager`、`cloudscheduler`、`firestore`、`iam`、`iamcredentials`、`logging`、`monitoring`、`run`、`secretmanager`、`storage`、`sts`）、Cloud Run、Artifact Registry、Firestore（フィールドの索引除外を含む）、Secret Manager、Cloud Scheduler、バケット `<PROJECT_ID>-assets`（`asia-northeast1`）、実行用サービスアカウント `kokodoko-run` とその権限、GitHub からのデプロイ用の認証連携が対象。監視アラートは任意で、インフラ側の Terraform の変数 `alert_email` を設定すると、メール通知先とチャットの上限超えのアラートが作られ、`custom_domain` も設定しているときだけ、稼働時間チェックとサイト停止のアラートが加わる。Firestore と Cloud Run には削除保護が掛かっている。

権限は `infra` フォルダの Terraform が付与する（実行用アカウント `kokodoko-run` に `roles/aiplatform.user`、`roles/datastore.user`、`roles/logging.viewer`、バケット単位の `roles/storage.objectUser`）。

> **配信方式**: バケットは非公開にし、画像は Next.js の Route Handler（`/api/maps/[...path]`）が Cloud Run の実行用サービスアカウント `kokodoko-run` の ADC でバケットから読み、ストリーム配信する設計。配信するのは `areas/` と `spots/` で始まる、版つきのキーだけ。登録した画像は自動で WebP に変換され、`areas/<エリアの ID>/<内容のハッシュ 16 桁>.webp`（スポットは `spots/<スポットの ID>/…`）という版つきのパスに保存される。版つきのパスは中身が変わるとパスも変わるので `Cache-Control: public, max-age=31536000, immutable` で長くキャッシュさせる。版つきでないパス（`areas/<ID>.png` など）は、保存先を見ずに 404 を返す。見つからない・エラーの応答には長いキャッシュを付けない。

### Vertex AI Search Data Store（使う場合のみ。インフラは未対応）

`KNOWLEDGE_SEARCH=vertex` を使う場合だけ必要。Terraform は `discoveryengine` API の有効化もデータストアの作成も、`kokodoko-run` への Discovery Engine の権限の付与もしないので、手で行う。本番（`hybrid`）では使わない。Generic（unstructured）、ロケーション `global` で作り、取込元は Cloud Storage（`gs://<PROJECT_ID>-assets/knowledge/*.txt`）にする。UI が displayName に timestamp を自動付与するので、作成後に表示される実 ID を `VERTEX_SEARCH_DATASTORE_ID` に指定する。

## ローカル開発

環境変数の見本は `app/.env.example` の 1 つだけ。各変数の説明と、必須になる条件が書いてある。これを `app/.env.local` にコピーして使う（`.env.local` は git の管理外）。

### 鍵なしで動かす（GCP を使わない）

```bash
cd app
npm ci
cp .env.example .env.local
```

`app/.env.local` の「実装の選択」にある次の 5 つを、鍵なしの値にする。すでにある同じ名前の行を直す（`DATA_STORE`・`BLOB_STORE`・`KNOWLEDGE_SEARCH`・`LOG_QUERY` は行頭の `#` を外して値を入れる。`EMBEDDING_PROVIDER` の行は、もともと `#` が無いので、値だけを入れる。同じ変数を 2 回書かない）。そのほかの変数は空のままでよい。

| 変数 | 鍵なしの値 |
|---|---|
| `DATA_STORE` | `memory` |
| `BLOB_STORE` | `memory` |
| `KNOWLEDGE_SEARCH` | `hybrid` |
| `EMBEDDING_PROVIDER` | `none` |
| `LOG_QUERY` | `none` |

`hybrid` と `EMBEDDING_PROVIDER=none` の組み合わせは、キーワード検索（BM25）だけで動く（日本語も引ける）。`KNOWLEDGE_SEARCH=memory` は互換のために残してあるが、空白区切りの語の一致で採点するため、日本語の質問ではほぼ当たらない。

```bash
npm run dev
# http://localhost:3000
```

- データとファイルはメモリ上にあり、開発サーバーを止めると消える。本番用の起動（`next start`、コンテナ）では、`memory` の設定は選べない（`NODE_ENV=production` では最初の呼び出しでエラーになる）。`LOG_QUERY=none` は本番でも選べる。
- 認証の 5 つの環境変数（「保護とレート制限」節）がすべて未設定なら、開発サーバーでは管理画面に認証なしで入れる。
- チャットの回答には、LLM の接続情報が別に要る（下の「GCP につないで動かす」の LLM）。チャットは初めはオフで、管理画面の `/admin/chat` でオンにするまで、`POST /api/chat` は 503「ただいまチャットは休止中です。」を返す。今のコードは、デモを公開するための設定で、オンにしても 3 時間で自動的にオフに戻る（「チャットの切り替えと 1 日の上限」節）。
- 紹介ページ `/` の「デモの画面をひらく」は、公開のデモ環境のアンカーの ID（`app/src/components/landing/landingConfig.ts` の定数 `DEMO_ANCHOR_ID`）を指すので、手元では「QRが見つかりません」になる。手元で試すときは、この定数を自分の環境のアンカーの ID に替えるか、空文字にする（空文字ならリンクも QR も出ない）。リンクの下の QR は、`APP_ORIGIN` が https のときだけ出るので、手元（http の localhost か未設定）では出ない。
- 管理画面での登録の流れは、末尾の「動作確認」節。

### GCP につないで動かす

ADC で認証する。

```bash
gcloud auth application-default login
```

`app/.env.local` で、「実装の選択」の 5 つは既定のまま（コメントのまま）にし、`EMBEDDING_PROVIDER` だけを `gemini` にする。そのうえで、次を設定する。説明は `app/.env.example` にある。プロジェクトは ADC や他の変数から推定しない。接続先ごとに指定する。

| 用途 | 変数 |
|---|---|
| Firestore / GCS | `FIRESTORE_PROJECT_ID=<PROJECT_ID>`、`GCS_BUCKET=<PROJECT_ID>-assets` |
| ログ照会（運用画面） | `LOG_GCP_PROJECT_ID=<PROJECT_ID>`。照会するサービス名は任意の `LOG_SERVICE_NAME`（未設定は `kokodoko`） |
| LLM | `LLM_PROVIDER`（`gemini`・`openai`・`anthropic`。未設定は `gemini`）、`LLM_MODEL`（どのプロバイダでも必須）、任意の `LLM_EFFORT`。`gemini` のときは `GEMINI_PROJECT_ID=<PROJECT_ID>` と `GEMINI_LOCATION=global`。`openai` / `anthropic` のときは、それぞれの `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` |
| 埋め込み | `EMBEDDING_PROVIDER=gemini`、`EMBEDDING_MODEL=gemini-embedding-001`。任意で `EMBEDDING_DIMENSIONS`。認証は ADC |
| Vertex AI Search（使う場合のみ） | `KNOWLEDGE_SEARCH=vertex`、`VERTEX_SEARCH_PROJECT_ID`、`VERTEX_SEARCH_LOCATION=global`、`VERTEX_SEARCH_DATASTORE_ID`（UI が displayName に timestamp を自動付与するので、作成後に表示される実 ID）、任意の `VERTEX_SEARCH_BUCKET`、`KNOWLEDGE_MIN_SCORE=0.5` の明示 |
| 保護・レート制限 | 認証の 5 つ（「保護とレート制限」節）と、任意の `CHAT_RATE_LIMIT_PER_MINUTE` / `CHAT_RATE_LIMIT_PER_DAY` |

- `LLM_EFFORT` の Gemini への写像は `app/src/lib/llm/effort.ts` の表（モデル ID の完全一致）にある。表に無いモデルは、最初のチャット（LLM の呼び出しの準備）のときにエラーになる。
- `ANTHROPIC_BASE_URL` は、Claude Code など他のツールが同名の変数をシェルに設定していることがある。評価や dev の前にシェルの値を確認する（接続先は起動ログ `llm.provider_selected` の `endpointHost` に出る）。
- `KNOWLEDGE_MIN_SCORE` と、検索方式ごとの設定は「ナレッジ検索の設定と切り替え」節。
- `ADMIN_OAUTH_CLIENT_SECRET` と `ADMIN_SESSION_SECRET` は秘密で、本番は Secret Manager で渡す（`.env.local` にも本番の値を書かない）。

#### コスト試算用の単価と為替

単価 4 つ（`LLM_PRICE_INPUT_PER_M_USD`、`LLM_PRICE_OUTPUT_PER_M_USD`、`LLM_PRICE_CACHED_INPUT_PER_M_USD`、`LLM_PRICE_CACHE_WRITE_PER_M_USD`。USD / 100 万トークン）と為替（`COST_ESTIMATE_USD_JPY`）は、いずれも任意。

- 管理画面の費用の見積り（`estimatedCostJpy`）にだけ使う。請求には影響しない。単価が未設定・不正でも、チャットは動き、見積りを載せないだけ。
- 単価は、使うモデルの公式の料金表の値を入れる。プロバイダを替えるときは、`LLM_MODEL` と単価 4 つをそろえて替える。
- キャッシュ読みとキャッシュ書き込みの単価が両方そろったときだけ、キャッシュを考慮した式で見積もる。キャッシュ書き込みの単価は、書き込みの使用量を返さないプロバイダ（Gemini）では計算に使われない。
- 為替の既定は、アプリでは 150（未設定のとき）。インフラの変数の既定は 160。
- 本番の Cloud Run には、この 5 つを、インフラ（Terraform の変数 `llm_price_*` の 4 つと `cost_estimate_usd_jpy`）から渡している。具体的な単価はインフラの変数で決める（変わるので、この文書には書かない）。ローカルでは、見積りを見たいときだけ設定する。

## ナレッジ検索の設定と切り替え

ナレッジ検索の既定は `KNOWLEDGE_SEARCH=hybrid`。アプリ内で BM25（`Intl.Segmenter('ja')` の分かち書きと MiniSearch）と埋め込みの cosine を RRF で統合し、Vertex AI Search は使わない。文書の登録は同期で終わるので、登録直後から検索に出る。

### 設定の組み合わせ

| 用途 | 設定 |
|---|---|
| GCP なしの開発 | `DATA_STORE=memory` `BLOB_STORE=memory` `KNOWLEDGE_SEARCH=hybrid` `EMBEDDING_PROVIDER=none` `LOG_QUERY=none`（BM25 だけ。鍵も ADC も要らない） |
| GCP につないで hybrid（既定） | `EMBEDDING_PROVIDER=gemini` `EMBEDDING_MODEL=gemini-embedding-001`、任意で `EMBEDDING_DIMENSIONS`。`GEMINI_PROJECT_ID` / `GEMINI_LOCATION` は LLM と共有し、認証は ADC（`roles/aiplatform.user` で足りる） |
| Vertex AI Search を使う（インフラは未対応） | `KNOWLEDGE_SEARCH=vertex`（`VERTEX_SEARCH_*` が必要）と `KNOWLEDGE_MIN_SCORE=0.5` を明示する |

- 本番は `KNOWLEDGE_SEARCH=hybrid`、`EMBEDDING_PROVIDER=gemini` を Terraform が Cloud Run に渡している。
- `EMBEDDING_PROVIDER` に既定は無い。hybrid で未設定だと、書き忘れを黙って BM25 だけで動かさないよう、最初の検索か登録で throw する。`none` は明示したときだけ選ばれる。
- 埋め込みは Gemini（Vertex AI）を使う。モデルは `gemini-embedding-001`（入力 2,048 トークン、3072 次元）。埋め込み空間はモデルの間で互換が無い。
- ベクトルと索引用の本文は Firestore の別コレクション `kokodoko/default/knowledgeIndex/{docId}`（と、無効化用の `knowledgeIndexMeta/{scope}`）に置く。管理画面と `GET /api/knowledge` は読まない。検索はスコープ（エリア + `_global`）ごとにプロセス内にキャッシュする（LRU で最大 20 件、TTL 10 分）。全件（`areaId` 省略）の検索も `_all` の revision 1 件で照合してキャッシュする。upsert / 削除はスコープと `_all` の revision を +1 する。存在しないエリア ID が指定されたときは `_global` だけを検索する。
- `knowledgeIndex` の `embedding.vector` と `text` の自動索引の除外は、インフラ側の Terraform が適用する。インフラの適用後に文書を登録する。どちらも問い合わせには使わない。
- 除外が未適用だと、ベクトル（3072 要素の配列）にも自動で索引が付き、1 文書あたり約 3,000 の索引エントリを書くので、書き込みが重くなり索引の保存量も増える。文書の登録（`knowledge:reindex` を含む）は、インフラの適用の後にする。
- `KNOWLEDGE_MIN_SCORE` の意味が変わる。hybrid では埋め込みの cosine（0〜1）の下限で、`EMBEDDING_PROVIDER=none` や、ベクトルの無い文書は score が付かず足切りされない。vertex では従来どおり `relevance_score`（0.1 刻み）の下限。

### `knowledge:reindex`（索引の作成・作り直し）

```bash
cd app
npm run knowledge:reindex -- [--dry-run] [--area <id>] [--force] [--limit N]
```

- `knowledgeDocs` の全件を `syncStatus` に関わらず処理し、本文を読んで索引（と埋め込み）を作る。内容・モデル・次元が変わっていない文書は埋め込みを作り直さないので、何度流してもよい。成功した文書は `synced` になる。
- `--dry-run` は何も書かず、対象の件数・総文字数・モデルが合わない件数を表示する。`--area` でエリアを絞り、`--limit` で件数を絞る。
- `--force` は索引を消して埋め込みを作り直す（モデルを変えたとき用）。
  - `KNOWLEDGE_SEARCH=hybrid` のときだけ使える（それ以外は終了コード 2）。`EMBEDDING_PROVIDER=none` とも併用できない（終了コード 2。保存済みのベクトルを捨てるだけになるため）。
  - 消すのは `removeBySource` を通すので、revision が上がる。
  - dry-run でも埋め込みの設定（`EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` / `GEMINI_*`）は検証し、誤りがあれば失敗する。
  - `DATA_STORE` か `BLOB_STORE` が memory のときは、何も永続化されないので警告を出す（拒否はしない）。
- `.env.local` は読まない（`eval:chat` と同じ）。実行前にシェルで `export` するか、`env $(grep -v '^#' .env.local | xargs) npm run knowledge:reindex -- --dry-run` のように渡す。Firestore と Vertex AI につなぐので `gcloud auth application-default login` を済ませておく。
- モデルや `EMBEDDING_DIMENSIONS` を変えたときも `knowledge:reindex` を流す。索引には使った `model` / `dims` を保存してあり、現在の設定と合わないベクトルは「無い」ものとして扱う（その文書は BM25 だけで検索され、warn ログ `knowledge_search.vector_mismatch` が出る）。

### `eval:knowledge`（検索の測定）

```bash
cd app
# 合成データ（架空の日本語ナレッジと質問セット）を memory に入れて測る。実際の Firestore・GCS には書かない
# （DATA_STORE と BLOB_STORE の両方が memory でないと拒否される。未設定なら memory を補う）
DATA_STORE=memory BLOB_STORE=memory KNOWLEDGE_SEARCH=hybrid \
  EMBEDDING_PROVIDER=gemini EMBEDDING_MODEL=gemini-embedding-001 \
  GEMINI_PROJECT_ID=<プロジェクト> GEMINI_LOCATION=global \
  npm run eval:knowledge -- [--limit <N|all>] [--out <ディレクトリ>]

npm run eval:knowledge -- --help
```

- LLM は使わず、検索を直接呼ぶ。正解の文書が上位 3 件に入る率（hit@3）、MRR、score の分布、`KNOWLEDGE_MIN_SCORE` を動かしたときの残存率を表にする。結果は `app/eval-results/knowledge/<runId>/` の `summary.md` と `result.json`。
- `--real --questions <質問の JSON>` は、合成データを入れず、実際の索引に自分の質問を流す。
- 合成データの seed 実行は `DATA_STORE=memory` と `BLOB_STORE=memory` の両方が必須（未設定なら memory を補う）なので、`KNOWLEDGE_SEARCH=vertex`（`BLOB_STORE=gcs` が必須）では実行できない。`KNOWLEDGE_SEARCH` 未設定は hybrid、`EMBEDDING_PROVIDER` 未設定は none になる。
- `EMBEDDING_PROVIDER=none` で流すと BM25 だけの数値が取れる。
- `.env.local` は読まない（`knowledge:reindex`、`eval:chat` と同じ）。シェルで `export` するか、`env $(grep -v '^#' .env.local | xargs) npm run eval:knowledge` のように渡す。

### 管理画面の表示

| 表示 | 意味 |
|---|---|
| 反映待ち | 索引への登録が済んでいない（Vertex は取り込み完了まで。`syncStatus` の `pending`） |
| 検索可 | 索引に入っている（`synced`。hybrid は登録の直後にこうなる） |
| 失敗 | 登録に失敗した（`failed`）。文書を保存し直すか、`knowledge:reindex` で登録し直す |

- 「再読み込み」ボタンは一覧の `syncStatus` を取得し直す（`pending` は索引への反映を確認して `synced` に昇格する）。`failed` は再読み込みでは直らない。
- 埋め込みの作成だけに失敗した文書は、ベクトルなしで保存されて `failed` になり、「埋め込みの作成に失敗しました。キーワード検索だけで使われます」と出る（BM25 では検索できる）。`knowledge:reindex` を流し直すと埋め込みが作られる。
- 入力の上限: 本文は 50,000 文字、タイトルは 200 文字まで（超えると 400）。登録・更新時の埋め込みは、タイムアウト 15 秒・再試行 1 回（管理画面の登録を Cloud Run のリクエストタイムアウト 60 秒に収めるため）。
- 保存済みの `syncError: 'GCS source file missing'` は、表示のときに「本文ファイルが見つかりません」に読み替える。
- `syncError` に保存するのは `KnowledgeSearchError` の文言だけ。設定の誤りなどは固定文言「索引への登録に失敗しました。サーバーのログを確認してください」になり、詳細はサーバーのログにだけ出る。

## 保護とレート制限

### 認証（Google ログイン）

`app/src/middleware.ts` が、公開パス以外のすべての要求に Google ログインを求める。公開と保護の判定は `app/src/lib/auth/accessPolicy.ts` の許可リストで行い、リストに無いものは保護される。新しいページや API を足したら、来館者に見せるものだけをこの許可リストに足す（足さない限り保護される）。

公開（認証なし）のパス:

| パス | メソッド |
|---|---|
| `/`（紹介ページ LP。完全一致だけで、`/index` や `//` は保護される。データも AI も見ず、OAuth とセッションの設定も見ないので、その設定が無くても 200 で開く。`APP_ORIGIN` が正しく設定されていれば、それから正規の URL と SNS 用の指定を作る。未設定か不正なら、それらを出さずに開く。デモの画面をひらく QR は、`APP_ORIGIN` が https のときだけ、それとデモのリンク先から作って出す） | GET / HEAD |
| `/g/*`（来館者画面） | GET / HEAD |
| `/privacy`（プライバシーポリシー。完全一致だけで、`/privacy/xxx` や `/privacyabc` は保護される。`/privacy/` は 308 で `/privacy` に転送される） | GET / HEAD |
| `/api/chat` | POST |
| `/api/maps/*` | GET / HEAD |
| `/api/health` | GET / HEAD |
| `/_next/*` | すべて |
| `/favicon.ico` | GET / HEAD |
| `/icon.svg`、`/apple-icon.png`（アイコン。完全一致だけ） | GET / HEAD |
| `/auth/login`、`/auth/callback`、`/auth/denied`、`/auth/signed-out` | GET / HEAD |
| `/auth/logout` | POST |

- `/auth/*` の 5 つは、セッションなしで届く認証用のルート。パスは完全一致で比べるので、`/auth/login/x` のような別のパスは保護される。末尾にスラッシュを付けた `/auth/denied/` のような要求は、Next が middleware より前に、スラッシュを外したパスへ 308 で転送するので、転送先の公開パスとして扱われる（`/privacy/` と `/g/<ID>/` も同じ。保護されたパスの `/admin/` は 308 のあと、未ログインなら 307 でログインへ向かう）。5 つの認証変数がすべて未設定のとき、これらのルートは開発では 404、本番では 503 を返す。一部だけの設定や不正な値は、どの環境でも 503。ログイン済みで GET / HEAD 以外のメソッドの要求を保護されたパスに送るときは、`Origin` ヘッダーが `APP_ORIGIN` と等しい必要があり、違う場合は 403 になる。`POST /auth/logout` も同じ `Origin` の条件を満たす必要がある。
- `/g/*` の画面は、検索エンジンに載せない指定（`<meta name="robots" content="noindex">`）を返す。`robots.txt` で `/g/` の巡回を止めると、この指定が読まれなくなるので止めない（`robots.txt` は置いていない）。`/`（紹介ページ）と `/privacy` は検索エンジンに載ってよいので、この指定は付けない。
- `/privacy` の本文は `app/src/app/privacy/policyContent.ts`、運営者の表記・問い合わせ先・削除の方針は `app/src/app/privacy/operatorInfo.ts` にある。本文は、質問のログへの記録、Vertex AI への送信、来館者の Cookie（`kokodoko_visitor`。質問の回数を数えるためだけの 1 つ）、Cookie の番号ごとの回数制限と Firestore への回数の記録・自動削除、サービス全体の 1 日の上限とチャットの休止、アクセスログに残る IP アドレス、ログの保持期間（30 日）、管理者ログインの Cookie、紹介ページのアクセス解析（Google アナリティクス）を述べているので、これらの実装を変えたら本文も合わせて直す。回数の数字（1 分 5 回・1 日 30 回・全体 200 問）も本文に書いてあるので、既定値を変えたら本文も直す。
- 上記以外はすべて Google ログインが要る。管理画面（`/admin` ほか。全 QR の一覧 `/admin/anchors` を含む）、ナレッジ・スポットなどの更新系 API が含まれる。全 QR の一覧は許可リストに載せないので、ログインが要る。
- 設定は 5 つの環境変数で行う。`ADMIN_OAUTH_CLIENT_ID` / `ADMIN_OAUTH_CLIENT_SECRET`（Google の OAuth クライアント）、`ADMIN_SESSION_SECRET`（セッションの署名鍵。32 文字以上のランダムな文字列で、`openssl rand -base64 48` で作る。自分で考えた文字列は使わない）、`ADMIN_ALLOWED_EMAILS`（入れるメールアドレスのカンマ区切りの許可リスト）、`APP_ORIGIN`（このアプリのオリジン。`https://<host>` の形で、パスと末尾のスラッシュは付けない。http が使えるのは localhost だけ）。`APP_ORIGIN` は、ログインの転送先と Cookie の決め方のほかに、紹介ページ `/` の正規の URL（canonical）と SNS で共有されたときの指定（`og:url`・`og:image` など）を作るのにも使う。紹介ページは OAuth とセッションの設定は見ないが、`APP_ORIGIN` は読み、未設定か不正なら、これらを出さずに題と説明だけで開く。URL は要求の `Host` からは作らない。`ADMIN_OAUTH_CLIENT_SECRET` と `ADMIN_SESSION_SECRET` は秘密なので、本番は Secret Manager に置く。Cloud Run への注入は、`infra` フォルダの Terraform で行う。
- 5 つすべて未設定: 開発では認証なしで通す。本番（`NODE_ENV=production`）では保護対象のパスが 503 になる。一部だけの設定や不正な値は、どの環境でも 503。
- 設定済みで未ログイン: 保護されたページ（例 `/admin`）は `<APP_ORIGIN>/auth/login?next=%2Fadmin` への 307。転送先は `Host` ヘッダーではなく `APP_ORIGIN` から作る。更新系 API（例 `POST /api/areas`）は 401。
- `GET /auth/login` は Google の認可 URL（`https://accounts.google.com/o/oauth2/v2/auth?...`）への 302 で、`redirect_uri` は `<APP_ORIGIN>/auth/callback`。
- ログインできるのは `ADMIN_ALLOWED_EMAILS` に含まれるアカウントだけで、それ以外には「このアカウントでは利用できません」と表示する（本番の許可リストは Terraform の変数 `admin_allowed_emails` で管理する）。セッションは 12 時間で、管理画面にログアウトのボタンがある。セッションを急いで止めたいときは、`ADMIN_SESSION_SECRET` を作り直して新しい値で起動し直す。全員のログインが切れる。
- セッションの Cookie は、`APP_ORIGIN` が http のとき `kokodoko_session`、https のとき `__Host-kokodoko_session`。値は `v1.<P>.<S>` で、`P` は `{"v":1,"email":"<小文字のメール>","iat":<発行の UNIX 秒>,"exp":<iat+43200>}` の base64url、`S` は鍵を `ADMIN_SESSION_SECRET`（UTF-8）、メッセージを `"session.v1." + P` とした HMAC-SHA256 の base64url。
- middleware は Node ランタイムで動き、standalone のイメージにも含まれる。

### 管理画面の Google ログイン用 OAuth クライアントの作成

Google Cloud コンソールで、使うプロジェクトに次の手順で OAuth クライアントを作る（手作業）。

1. 「Google Auth Platform」を開く。ユーザーの種類は「外部」にする（「対象」の画面）。アプリ名とサポートのメールアドレスを入力し、スコープに `openid` と `email` を追加する（それ以外のスコープは要らない）。公開ステータスが「テスト中」の間は、同意画面（Google Auth Platform の「対象」）のテストユーザーに登録したアカウントだけが Google の認可を通れる。テストユーザーには、許可リスト（Terraform の変数 `admin_allowed_emails`）と同じアドレスを登録する。2 つの一覧は別物で、テストユーザーに無いアカウントは Google 側で止まり（アプリには届かない）、許可リストに無いアカウントはアプリの `/auth/denied` になる。管理者を追加するときは、`admin_allowed_emails` とテストユーザーの両方に足す。
2. 「API とサービス」→「認証情報」→「認証情報を作成」→「OAuth クライアント ID」を選び、アプリケーションの種類を「ウェブ アプリケーション」にする。
3. 「承認済みのリダイレクト URI」に `<APP_ORIGIN>/auth/callback` を登録する。ローカル開発では `http://localhost:3000/auth/callback`。本番のオリジンと開発のオリジンの両方を使うなら、両方登録する。
4. 作成後に表示されるクライアント ID とクライアント シークレットを控える。クライアント ID を `ADMIN_OAUTH_CLIENT_ID`、クライアント シークレットを `ADMIN_OAUTH_CLIENT_SECRET` に設定する。シークレットはリポジトリに書かず、本番は Secret Manager に置く。
5. `ADMIN_SESSION_SECRET`（`openssl rand -base64 48` で作ったランダムな文字列）、`ADMIN_ALLOWED_EMAILS`、`APP_ORIGIN` も設定する。登録したリダイレクト URI の `<APP_ORIGIN>` 部分は、`APP_ORIGIN` と 1 文字も違わないようにする。

### レート制限と本文の大きさ（`POST /api/chat`）

`app/src/app/api/chat/route.ts` が、費用のかかる処理（AI の呼び出し）の前に次の順で確かめる。断った質問の文はログに書かない。

| 順 | 確かめること | 通さないときの応答 |
|---|---|---|
| 1 | 本文の大きさ（`app/src/lib/chat/requestGuard.ts`）。`Content-Length` が無い・数字でない | 411 |
| 1 | 本文が 16KB（`MAX_CHAT_BODY_BYTES`）超 | 413 |
| 2 | 来館者の Cookie の読み取り。正しい番号が無ければこの要求で発行する（`app/src/lib/chat/visitorCookie.ts`） | （断らない） |
| 3 | 来館者の番号ごとの 1 分あたりの回数（連打止め） | 429 と `Retry-After`（秒） |
| 4 | 本文と `message`・`areaId` の形 | 400 |
| 5 | 受付（`app/src/lib/chat/admission.ts`）。全体のオン、来館者の 1 日の上限、全体の 1 日の上限を、Firestore の 1 回のトランザクションで確かめて数を増やす | 503 または 429 |
| 6 | エリアの読み込み | 存在しなければ 404 |

- 411・413 は、回数に数えず、Cookie も発行しない。本文は `{ success: false, error: '送信された内容が大きすぎます' }`。ブラウザーの fetch は `Content-Length` を付けるので、通常の来館者画面は影響を受けない。
- 3 の連打止めは、本文を読む前に数える（4 で断られる入力の誤りも回数に入る）。429 の本文の文言は「続けて質問できる回数を超えました。1 分ほど待ってから、もう一度お試しください。」で、`Retry-After` は窓があくまでの秒数。
- 5 で断るときの応答は次のとおり。受け付けたら、数は後から戻さない（その後に 404 や 500 になっても数えたまま）。いずれも `{ success: false, error: <文言> }`。

| 理由 | 応答 | 文言（`error`） | `Retry-After` |
|---|---|---|---|
| オフ・期限切れ・設定が無い・設定の異常・受付の読み書きの失敗 | 503 | ただいまチャットは休止中です。 | なし |
| 来館者の 1 日の上限 | 429 | この端末（ブラウザー）から今日質問できる回数（`CHAT_RATE_LIMIT_PER_DAY` の値）回に達しました。明日（日本時間の 0 時から）また質問できます。 | 次の日本時間 0 時までの秒数 |
| 全体の 1 日の上限 | 429 | 本日の受付は終了しました。明日またお試しください。 | 次の日本時間 0 時までの秒数 |

- 429 は 3 種類（1 分の連打止め、来館者の 1 日、全体の 1 日）で文言が別。来館者の画面は `error` をそのまま表示する。
- ログ: 429 は warn の `chat.rate_limited`（`scope` は `minute`・`visitor_daily`・`global_daily` の 3 つと、`retryAfterSec`）。`scope` が `global_daily` のものは監視アラートの通知対象。503 は warn の `chat.closed`（`reason`）。受付の読み書きの例外は error の `chat.admission_failed`（例外の文言の中の来館者の番号は伏せる）。来館者の番号、IP アドレス、断った質問の文はどのログにも出さない。
- 回数は、来館者の Cookie の番号ごとに数える。IP アドレスでは数えないので、施設の Wi-Fi など同じネットワークのほかの人の利用で質問できなくなることはない。`x-forwarded-for` は読まない。
- 上限は `CHAT_RATE_LIMIT_PER_MINUTE`（既定 5）と `CHAT_RATE_LIMIT_PER_DAY`（既定 30）。0 を指定するとその上限は使わない（1 日の 0 では、来館者ごとの記録も読み書きしない）。不正値（数値でない・負・小数）は chat が 500 になる。1 分あたりはサーバーのメモリの中だけで数え、1 日あたりは日本時間の日付ごとに数える。
- 1 分あたりの回数はプロセス内で数えるので、インスタンスが複数あれば実際の上限は「設定値 × インスタンス数」になり、インスタンスが止まると数え直しになる。厳密な課金上限ではなく、連打の抑止が目的。数える番号は最大 10,000 件で、満杯になったら古いものから消える。
- Cookie は、本文の大きさの確認を通った要求で、正しい番号（小文字の v4 UUID）が無いときにサーバーが発行する（質問が 400 や 429 で断られる要求でも発行する）。名前は `APP_ORIGIN` が http のとき `kokodoko_visitor`、https のとき `__Host-kokodoko_visitor`。中身はサーバーが作ったランダムな番号（UUID）だけで、署名は付けない。HttpOnly、`SameSite=Lax`、有効期限は日本時間のその日の終わり（次の 0 時）まで。Cookie を消したり受け付けなかったりしても質問はでき、はじめて質問したときと同じ扱いになる（Cookie を受け付けない端末は毎回はじめての扱いになるので、その端末には来館者ごとの制限が効かない。サービス全体の 1 日の上限が最後の歯止めになる）。localStorage など、ほかに端末へ保存する仕組みは使わない。
- `npm run eval:chat`（run）は、子プロセスで `CHAT_RATE_LIMIT_PER_MINUTE` / `CHAT_RATE_LIMIT_PER_DAY` が未設定なら `0`（制限なし）にする。評価の要求は Cookie を付けないので毎回新しい来館者として数えられ、0 にしておけば 1 分の制限器に番号をためず、来館者ごとの文書も書かない。評価の送信の速さは別の設定で抑えている。親で値を設定していればその値を使う。評価の要求には本文のバイト数の `Content-Length` を付けている。

### チャットの切り替えと 1 日の上限

- サービス全体で、1 日（日本時間）に受け付ける質問の数に上限がある。既定は 200 問（仮の値で、1 問あたりの AI の費用が分かってから見直す）。全体の数は、切り替えの文書 `kokodoko/default/chatControl/current` に日付とあわせて記録し、誰が送ったかは含めない。上限に達すると、その日は質問を送れない（429）。
- 全体の 1 日の上限を変えるには、同じ文書 `kokodoko/default/chatControl/current` に、数値の項目 `dailyLimit` を直接書く。Firestore のコンソールで足すときの型は `int64`（整数）。管理画面からは変えられず、チャットのオン・オフの操作も、この項目を書き換えない。
  - 項目が無いときは、定数 `DEFAULT_CHAT_DAILY_LIMIT`（200。`app/src/lib/chatControl/policy.ts`）を使う。ふだんは項目を作らない。項目があれば、定数より優先される。
  - 書ける値は 0 以上の整数だけ。0 は「その日は 1 問も受け付けない」（429）。文字列・小数・負の値だと、文書の形の異常として、オフ扱い（503）になる。
  - 変えた後の最初の質問から効く。質問ごとに文書を読み直すので、再デプロイも再起動も要らない。今日の受付数がすでに新しい上限以上なら、その日はもう受け付けない。
  - 今日の受付数と上限は、`/admin/chat` に「受付数 / 上限 問」の形で出るので、書いた後はここで確かめる。
- 管理画面 `/admin/chat`（管理者だけ）で、チャットを 3 時間だけオンにする・今すぐオフにする、ができる。3 時間たつと自動でオフに戻る。これはデモを公開するための設定で、長さは `app/src/lib/chatControl/policy.ts` の定数 `CHAT_ENABLE_DURATION_MS` で決めている。設定が無い・読めないときはオフになり、来館者には「ただいまチャットは休止中です。」と表示される（503）。記録の日付の項目の形がおかしいとき、未来の日付のときも、オフ扱い（503）になる。デプロイしただけではチャットは受け付けないので、公開前に一度オンにする。
- 全体の 1 日の上限（200 問）の対象は、来館者のチャットの受付だけ。管理者が知識の文章を登録・更新するときの AI の呼び出し（検索用の数値への変換）は、この上限の対象外で、数にも入らない。
- 来館者に見せる文言（回数、休止、上限）は `/privacy` の本文にも書いてあるので、挙動を変えたら本文も直す。

### 答えの後検査（`POST /api/chat`）

2 段目の AI の答えは、返す前にサーバーが確かめる（`app/src/lib/chat/groundedFacts.ts`。呼び出しは `app/src/app/api/chat/route.ts`）。

- 答えの中の時刻・金額・「無料」が、その回に AI に渡したデータ（選ばれたスポットの名前・ラベル・説明・位置の手がかり、ナレッジのタイトルと本文、エリア名、現在地の名前、エリアの案内文）に無ければ、その文を外し、確かな情報が無いことを伝える文を最後に足す。日本語は「時間・料金については、確かな情報がありません。」とエリアの案内文（未登録なら既定の文）、英語・韓国語・中国語（簡体字・繁体字）は固定の文。距離は差し替えの対象にしない。
- 文を外した答えでも場所のピンは残し、ほかのピンが無ければ、エリアに設定した案内窓口のスポットのピンを立てる。
- 扱いは `app/src/lib/chat/constants.ts` の定数 `FACT_CHECK_MODE` で切り替える（環境変数ではない）。`replace`（今の値）は差し替え、`record` は答えを変えずに件数だけを残す。
- ログ: `chat.answer_generated` の `factCheck` に、データにも質問にも無い値の数（`time`・`price`・`free`）、質問にだけある値の数（`questionOnly`）、差し替えたか（`replaced`）を書く。外した文は残さない。
- 拾えないものは、[README.md](../README.md) の「主な機能」にまとめている。

### 応答時間の上限と所要時間のログ（`POST /api/chat`）

Cloud Run は要求を 60 秒で打ち切る（504）。チャットはその前に必ず応答を返すよう、次の上限で AI の呼び出しなどを打ち切る。数値はコードの定数で、環境変数では変えない。

| 対象 | 上限 | 切れたとき |
|---|---|---|
| 要求全体（受け取りから） | 55 秒（`CHAT_DEADLINE_MS`。`app/src/lib/chat/constants.ts`） | 下の各段は、それぞれの上限と期限までの残りの短い方で打ち切る。残りが 2 秒未満なら AI を呼ばない |
| エリアの読み込み（Firestore の読み取り） | 5 秒（`PRE_LLM_LOAD_TIMEOUT_MS`） | 500（下の文言）。ログは `chat.failed` に `reason: 'timeout'`・`stage: 'areaLoad'` |
| スポットとアンカーの読み込み（Firestore の読み取り） | 5 秒（同上） | 同上（`stage: 'spotsAnchorsLoad'`） |
| Stage1 の生成（キャッシュの作成の待ちを含む） | 25 秒 | 同上（`stage: 'stage1'`） |
| Stage2 の生成 | 25 秒 | 同上（`stage: 'stage2'`） |
| ナレッジの検索と本文の読み込み | 期限までの残り | 同上（`stage: 'knowledge'`） |
| ナレッジのメタと本文の読み込み（Firestore・GCS） | 合わせて 10 秒 | 間に合わなかった文書だけを除き、warn `chat.knowledge_meta_load_failed` / `chat.knowledge_body_load_failed` に `reason: 'timeout'` |
| Gemini の明示的なキャッシュの作成の待ち | 5 秒 | キャッシュなしで続ける（warn `chat.cache_create_timeout`）。作成そのものは 30 秒まで続け、結果を覚える |

- 時間切れの応答は、ほかの失敗と同じ 500 の `{ success: false, error: '回答の生成に失敗しました。時間をおいて再度お試しください。' }`。受付の数は戻さない。AI の呼び出しの再試行はしない。
- ふだんの最悪の組み立ては、受付と読み込み（合わせて 2 秒程度）＋ Stage1 の 25 秒 ＋ Stage2 の 25 秒 ＝ 約 52 秒。各段の上限を足すと 60 秒を超えるが、受付より後の段はどれも期限までの残りで打ち切るので、受付までが 55 秒以内に終われば、応答は 55 秒を超えない。
- 読み込みとナレッジの時間切れは待つのをやめるだけで、Firestore・GCS の読み取りは裏で続く（読み取りだけなので害は無い）。
- リクエスト本文の読み取りと、受付の記録（Firestore のトランザクション）には時間切れを付けていない。待つのをやめた後に書き込みが成功した場合の扱いを決めていないため。ここで止まったときは、こちらからは応答できず、Cloud Run の 60 秒で 504 になり、その要求の `chat.failed`・`chat.timing` は出ない（受付の失敗が後から返れば `chat.admission_failed` だけは出る）。受付が 55 秒近くまで延びたときは、その後の段を呼ばずに時間切れで返す。
- 時間切れは Gemini の実装だけが守る。OpenAI・Anthropic の実装は今は使わず、それぞれのクライアントの既定（OpenAI は 20 秒、Anthropic は 30 秒。どちらも再試行 1 回）で打ち切る。そのため、この 2 つでは 60 秒より前に終わることを保証できない。
- Gemini の明示的なキャッシュの作成に失敗したら、同じ内容では作成をしばらく試さない（プロセスのメモリで覚える。内容が変わればまた試す）。400（内容が最小トークン数に届かないなど）はキャッシュの TTL と同じ 1 時間、それ以外（403・429・5xx・通信の失敗・時間切れ）は 5 分。判定は「有効なキャッシュ → 進行中の作成 → 最近の失敗」の順。同じ内容の作成が別の質問で進行中のとき（5 秒の待ちを打ち切った後に裏で続いている作成を含む）は、待たずに進み `chat.cache_status` の `status` は `skipped_in_flight`、最近の失敗を覚えていて作成を試さなかったときは `skipped_recent_failure` になる（どちらも warn は出さない）。
- 5 秒の待ちを打ち切った後も作成は裏で続き、終われば結果を覚え直す（400 なら 1 時間、成功ならそのキャッシュを使う）。ただし、この反映は保証しない（できれば反映する）。要求の処理中だけ CPU が割り当てられる実行環境では、応答を返した後の処理が次の要求まで進まないことがあり、その間に 30 秒の打ち切りを過ぎると 5 分の短い失敗の記憶のままになる。そのときは数分おきに、最大 5 秒の待ちが起きうる。

所要時間のログ `chat.timing`（INFO）は、受付を通った質問が成功・失敗（500）・時間切れで終わるたびに 1 件出る（受付で断った質問と、エリアが見つからない 404 には出ない）。質問文は含まない。

| 項目 | 内容 |
|---|---|
| `outcome` | `success`・`failed`・`timeout` |
| `timeoutStage` | 時間切れのときだけ。`areaLoad`・`spotsAnchorsLoad`・`stage1`・`stage2`・`knowledge` |
| `areaId` | エリアの ID |
| `admissionMs` | 受付（Firestore のトランザクション） |
| `areaLoadMs` / `spotsAnchorsLoadMs` | エリア / スポットとアンカーの読み込み |
| `knowledgeSearchMs` | ナレッジの検索（内訳は `knowledge_search.hybrid` の `embedMs`・`totalMs`） |
| `knowledgeMetaMs` / `knowledgeBodyMs` | ナレッジのメタ（Firestore）/ 本文（GCS）の読み込み。ヒットが無ければ出ない |
| `stage1CacheCreateMs` | Gemini の明示的なキャッシュの作成を試したときの待ち時間。試さなかったときは出ない |
| `stage1Ms` / `stage2Ms` | Stage1（キャッシュの作成の待ちを含む）/ Stage2 の生成 |
| `totalMs` | 要求の受け取りから、このログまで |

- 失敗・時間切れのときは、そこまでに終わった段階だけが出る（並走中で終わっていない段階は出ない）。
- 運用画面が読む `chat.answer_generated` には、所要時間の項目を足していない（所要時間は `chat.timing` にだけ出す）。

### Firestore の TTL（インフラ側の設定）

- 来館者ごとの 1 日の回数の記録は、`kokodoko/default/visitorUsage/{来館者の番号}` に、日付・回数・`expireAt`（次の日本時間 0 時）を保存する。質問の内容は含めない。
- 古い記録は、コレクショングループ `visitorUsage` の `expireAt` 項目の TTL（有効期限による自動削除）で消す。`expireAt` から TTL の削除までにはおよそ 1 日の幅があり、`/privacy` の本文も「日付が変わってからおよそ 1 日のうちに自動で消える」と述べている。
- この TTL ポリシーは、アプリではなくインフラ側（`infra` フォルダの Terraform）で設定する。設定前でも回数の判定は正しく動き、古い記録が消えずに残るだけ。本文の「自動で消える」と食い違うので、公開前に設定を確かめる。

## アクセス解析（Google アナリティクス）

紹介ページ（`/`）だけに、Google アナリティクス 4（GA4）のタグを入れている。来館者画面、管理画面、`/privacy`、404 の画面では動かない。

- **動く条件**: `APP_ORIGIN` が本番の公開元 URL（`https://kokodoko.kugetsu.com`）で、要求の `Host` も本番のホスト名で、パスが `/` のとき。手元の開発、CI のコンテナ、画面の試験、デプロイ前の確認用の URL（Cloud Run のタグ付き URL。`Host` が違う）では動かない。環境変数は増やしていない。判定は `app/src/lib/security/analytics.ts`、呼び出しは `app/src/middleware.ts`。測定 ID は `app/src/components/landing/landingAnalyticsTag.ts` の定数。
- **公開元のドメインを変えるとき**: 次をすべて変える。本番の `APP_ORIGIN`、独自ドメインの向き先、`analytics.ts` の定数がそろっていないと、計測が止まる（誤った送信は起きない）。試験と CI の値がそろっていないと、CI が通らず、デプロイされない。
  - 本番の環境変数 `APP_ORIGIN`
  - 独自ドメインと DNS
  - `app/src/lib/security/analytics.ts` の定数 `ANALYTICS_ORIGIN`
  - `.github/workflows/ci.yml` のアクセス解析の手順の値（コンテナに渡す `APP_ORIGIN` と、要求に付ける `Host`）
  - 本番の URL を直接書いている試験 `app/src/lib/security/analytics.test.ts`（ほかの試験は定数 `ANALYTICS_ORIGIN` を使う）
  - `README.md` の本番の URL と、この文書に書いた本番の URL
  - GA4 のデータストリームの URL
  - Google の OAuth クライアントのリダイレクト URI（`<APP_ORIGIN>/auth/callback`。古いままだと管理画面にログインできない）
  - 施設に貼った QR コード（URL にドメインが入るので、作り直して貼り替えるか、古いドメインから転送する）
- **止め方**: 判定（`isAnalyticsEnabled`）が常に偽を返す変更を出す。動くことを前提にした試験と CI の手順は失敗するようになるので、同じ変更で直す（直さないと CI が通らず、デプロイされない）。`/privacy` の本文も合わせて直す。
- **GA4 の管理画面で保つ設定**: `/privacy` の本文の記載と一致させるため、次のとおりにする。
  - データ保持の期間は、イベントデータもユーザーデータも 2 か月（本文が、この期間で削除されると述べている）。
  - データ保持の「新しいユーザー アクティビティのたびにリセット」はオフ（オンだと、再訪のたびに期限が延び、本文に書いた 2 か月で消えなくなる）。
  - 拡張計測機能の「ブラウザの履歴イベントに基づくページの変更」はオフ（本文が、紹介ページでだけ使うと述べている）。
  - Google シグナルは無効、Google 広告とはリンクしない（本文が、広告のための機能を使わないと述べている）。
  - データ収集の、広告のパーソナライズは、すべての地域で許可しない（本文が、広告のための機能は使わない設定と述べている。タグ側でも無効にしている）。
  - Google タグの設定の「ユーザー提供データ機能を許可する」はオフ（本文に書いていない情報を送らないため）。
  - データ共有設定の「Google のプロダクトとサービス」はオフ（本文に書いた目的の外へ、データの使い道を広げない）。

## 品質ゲート

変更後は `app` ディレクトリで次の 4 コマンドを、この順に実行する。いずれも失敗したら先へ進まない。あわせて `npm run test:coverage` で網羅の抜けを確かめる。CI でもテストの段はカバレッジ付き（`npm run test:coverage`）で実行する。

| 順 | コマンド | 役割 |
|---|---|---|
| 1 | `npm run typecheck` | `tsc --noEmit`。テストファイルを含む型検査 |
| 2 | `npm run lint` | ESLint を警告 0 で通す（`--max-warnings 0`）。自動修正は `npm run lint:fix` |
| 3 | `npm test` | Vitest（`vitest run`）。監視実行は `npm run test:watch` |
| 4 | `npm run build` | 本番ビルド。型検査は `app/tsconfig.build.json` を使い、テストファイルと `vitest.config.mts` を除外する |
| 任意 | `npm run test:coverage` | `vitest run --coverage`（`@vitest/coverage-v8`）。変更したモジュールの未通過の行を確認し、正常系・異常系・境界の抜けがあればテストを足す。計測対象は `src/**` と `scripts/**` の `.ts` / `.tsx` で、テスト本体・試験だけが使う補助（`testing.ts` など）・`page.tsx`・`layout.tsx` は除く（`types.ts` は計測する。`app/vitest.config.mts`） |

- **画面の試験（Playwright）**: `npm run test:e2e`（`app/e2e/` の `*.spec.ts`。Vitest の対象外）。初回だけ `npx playwright install --only-shell chromium` でブラウザーを取る。試験が専用のポート 3210 で開発サーバーを自分で起動する（`app/playwright.config.ts`。手元の開発サーバーは使い回さない）ので、同じフォルダで `npm run dev` と同時に走らせない（`.next` を取り合う）。保存先はすべてメモリ上で、AI は呼ばない（`/api/chat` の応答は試験の中で差し替える）。CI では `e2e` ジョブが走り、デプロイの条件にもなる。失敗時は `playwright-report` と `test-results` が成果物に残る。
- **Node.js**: 22.18 以上が必要（`app/package.json` の `engines.node`。評価スクリプト `app/scripts/eval-chat/cli.mjs` が TypeScript の型除去を使うため）。
- **postcss の `overrides`**: `app/package.json` の `overrides` で next 配下の postcss を 8.5.31 以上にしている。next 15 が固定する 8.4.31 に既知の脆弱性があるため。next 16 へ更新するときに外す。
- **テストの置き方**: 対象モジュールの隣に `*.test.ts` を置く（例: `src/lib/types.ts` の隣に `src/lib/types.test.ts`）。設定は `app/vitest.config.mts`（対象は `src/**/*.test.ts`、`@` エイリアス有効）。
- **React のフックの試験**: Vitest の環境は `node` なので、ファイルの先頭に `// @vitest-environment jsdom` を付ける（jsdom と Testing Library は開発用の依存）。拡張子は `.test.ts`（`.test.tsx` は対象外）で、JSX を使わずに `renderHook` で書き、後片付けが自動で走らないので `afterEach(cleanup)` を入れる。手本は `app/src/components/visitor/hooks/`（jsdom に無い `matchMedia` などの偽物は、同じフォルダの `testing.ts`）。
- **offline テストの書き方**: 外部サービスはすべて偽実装に差し替え、`afterEach` で `null` を渡して戻す（`__set*ForTest` は `NODE_ENV=production` では throw するので本番では呼べない）。
  - データ: `__setRepositoriesForTest(createMemoryRepositories(seed))`（`@/lib/data` と `@/lib/data/memory`）。
  - ファイル: `__setBlobStoreForTest(createMemoryBlobStore(seed))`（`@/lib/blob` と `@/lib/blob/memory`）。
  - LLM: `__setLlmProviderForTest(createFakeLlmProvider({ respond }))`（`@/lib/llm` と `@/lib/llm/fake`）。`respond` は応答の配列（Stage1 → Stage2 の順。想定より多く呼ばれたら Error で落ちる）か、`(request, index) => 応答` の関数。応答は文字列（text として返す）、`Error`（reject する）、または `jsonResult(value, usage?)` で作った結果（`value` を JSON 文字列にした text、`finishReason: 'stop'`、省略した項目を 0 で埋めた usage）。受け取ったリクエストは `calls` に残るので、プロンプトの検証に使う。`prefixCache: 'failed'` などを渡すと、Context Cache の状態（既定は `'unsupported'`）を再現できる。
  - 埋め込み: `__setEmbeddingClientForTest(createFakeEmbeddingClient({ concepts }))`（`@/lib/embedding` と `@/lib/embedding/fake`）。外部に接続せず、同じ入力には同じベクトルを返す。`concepts`（言い換えのグループ。例 `[['トイレ','お手洗い']]`）に含まれる語を持つ文は互いに cosine が高くなる。`failNext(kind)` で次の 1 回を `EmbeddingError` で失敗させ、`calls` で受けた入力を確かめる。hybrid 検索は `createHybridKnowledgeSearch({ store, embedding, getBlobStore })` に偽の store（メモリ版 Repository の `knowledgeIndex`）と偽の埋め込み（または `null`）を渡して試す。
  - ナレッジ検索: `__setKnowledgeSearchForTest(createMemoryKnowledgeSearch(seed, options?))`（`@/lib/search` と `@/lib/search/memory`）。`seed` は `{ docId, areaId, sourceKey, indexed?, score? }` の配列（`score` を指定するとその値に固定）。`options.getBlobStore` を渡すと本文との照合でスコアを付ける。`upsert` 直後は取り込み中（pending）で、`markIndexed(sourceKey)` で取り込み済みにする。`failNext(operation, message?)` で次の 1 回を `KnowledgeSearchError` で失敗させる。`dump()` で中身を確かめる。
  - ログ照会（運用画面）: `__setChatLogQueryForTest(createFakeChatLogQuery({ ... }))`（`@/lib/ops` と `@/lib/ops/fake`）。結果を固定でき、`failNext` で次の 1 回を失敗させ、受けた引数を記録する。照会できない状態（LOG_QUERY=none）は `createNoneChatLogQuery()`（`@/lib/ops/none`）。
  - アダプタの契約テスト: SDK を直接は呼ばず、偽の client（SDK のうちアダプタが使う部分だけを写した構造型 `OpenAiClientLike` / `AnthropicClientLike` / `GenAiClientLike`）を渡し、送った本文と応答の変換を検証する。新しいアダプタは `app/src/lib/llm/openAiLlmProvider.ts`（OpenAI）と `app/src/lib/llm/anthropicLlmProvider.ts`（Anthropic）で、それぞれの隣の `*.test.ts` が手本。本文の組み立てと応答の変換は SDK を import しない純関数（`openAiResponses.ts` / `anthropicMessages.ts`）に置き、同じく隣の `*.test.ts` で検証する。
  - 手本: chat は `app/src/app/api/chat/route.test.ts`（4 つの偽実装をすべて差し込み、env を `vi.stubEnv` で与え、ログは `process.stdout.write` の spy で受ける）、knowledge は `app/src/app/api/knowledge/route.test.ts`（リポジトリ・BlobStore・検索の 3 つで、取り込みの失敗と pending → synced の昇格を検証する）。
  - route handler は `new NextRequest(...)` と `{ params: Promise.resolve({...}) }` で直接呼ぶ。
- **GCP / Gemini の SDK を直接 import してよいファイル**: 次の表以外のファイルでは ESLint（`app/eslint.config.mjs` の制限の表）が拒否する。サブパス（`firebase-admin/firestore` など）と動的 import（`import('...')`）も同じ扱い。各アダプタのテストファイル（`*.test.ts`）も許可に含む。

  | SDK | 許可ファイル | 代わりに使う取得口 |
  |---|---|---|
  | `firebase-admin`、`@google-cloud/firestore` | `app/src/lib/admin/**`、`app/src/lib/data/firestoreRepositories.ts` | `getRepositories()`（`@/lib/data`） |
  | `@google-cloud/storage` | `app/src/lib/blob/gcsBlobStore.ts` | `getBlobStore()`（`@/lib/blob`） |
  | `@google/genai` | `app/src/lib/llm/geminiLlmProvider.ts`、`app/src/lib/embedding/geminiEmbeddingClient.ts` | `getLlmProvider()`（`@/lib/llm`）、`getEmbeddingClient()`（`@/lib/embedding`） |
  | `openai` | `app/src/lib/llm/openAiLlmProvider.ts` | `getLlmProvider()`（`@/lib/llm`） |
  | `@anthropic-ai/sdk` | `app/src/lib/llm/anthropicLlmProvider.ts` | `getLlmProvider()`（`@/lib/llm`） |
  | `google-auth-library` | `app/src/lib/search/vertexKnowledgeSearch.ts`、`app/src/lib/ops/cloudLoggingChatLogQuery.ts` | `getKnowledgeSearch()`（`@/lib/search`）、`getChatLogQuery()`（`@/lib/ops`） |
  | `@google-cloud/discoveryengine` | なし（依存は削除済み。再導入しない） | `getKnowledgeSearch()`（`@/lib/search`） |
  | `@google-cloud/logging` | なし（依存は削除済み。再導入しない） | `getChatLogQuery()`（`@/lib/ops`） |
- **ESLint の設定**: `app/eslint.config.mjs`（flat config）。`next build` 中の lint は `app/next.config.mjs` で無効にしてあるため、lint は必ず `npm run lint` で別に実行する。
- **ログの出し方**: `app/src/lib/logger.ts` の構造化ロガー（`logger.info` / `warn` / `error`）で出す。`console` は ESLint で禁止（例外は `logger.ts` の `console.error` だけ）。イベント名（`event`）は `領域.スネークケース`（例: `spots.list_failed`）。例外はそのまま項目に入れると JSON で空になるので、`formatError(e)`（`app/src/lib/chat/errors.ts`）で整形するか、文言の文字列にする。項目名に `message` と `severity` は使わない（ロガーが付ける値を上書きする）。試験でログを確かめるときは、`captureLogs()`（`app/src/lib/auth/testing.ts`）などで `process.stdout.write` を受ける。
- **CI**: GitHub Actions（`.github/workflows/ci.yml`）が、main 向け PR と main への push で、次の 3 ジョブを並列に実行する。
  - `quality-gates`: 依存を `npm ci` で入れたあと、`app` の 4 段（typecheck → lint → test → build。test の段は `npm run test:coverage`）を 1 ジョブで順に実行する。いずれかが失敗した時点で後続は実行しない。
  - `container`: `docker build -t kokodoko-app:ci app` でイメージを作り、次の確認を上から順に行う。サードパーティの action は使わず、`run:` のコマンドだけで書いている。失敗したときはコンテナのログを出力する。手元で同じ確認をする手順は「コンテナでの確認」節を参照。
    1. 実行イメージ上で `Intl.Segmenter('ja')` が日本語を語に分割できること（ハイブリッド検索の BM25 の前提。ICU が full-icu であること）。
    2. 実行イメージ上で sharp と libvips が読み込め、PNG から WebP を書き出せること（管理者が登録した画像の変換に使う）。
    3. 起動して（待ち受けを最大 30 秒待つ）`/api/health` が 200 と `Cache-Control: no-store` を返すこと。
    4. 認証の環境変数なしで起動したコンテナの `/admin` と `/admin/anchors` が 503 を返すこと。
    5. 認証の 5 つの環境変数（CI 専用のダミー値。`APP_ORIGIN` は `http://localhost:<ポート>`）を渡したコンテナで、`/admin` が `<APP_ORIGIN>/auth/login?next=%2Fadmin` への 307 になり（偽の `Host` ヘッダーを付けても転送先は変わらない）、`POST /api/areas` が 401、`/auth/login` が Google の認可 URL（`redirect_uri` は `<APP_ORIGIN>/auth/callback` のエンコード）への 302 になること、`x-middleware-subrequest` ヘッダーや改ざんしたセッション Cookie を付けても通らないこと、ダミーの秘密から作った正しいセッション Cookie ならルートの無いパスが 404（middleware を通る）になること。
    6. `/privacy` が、ログインなしで 200 で開き、検索に載せない指定（noindex）が付かないこと。`/privacy/xxx` と `/privacyabc` はログインへ 307 になること。
    7. 紹介ページ `/` が、GCP の設定も認証の設定も無いコンテナで 200 になり、noindex が付かず、公開元 URL が無いので SNS 用の URL（`og:url`）も出ないこと。認証の設定を渡したコンテナで、`og:url` が `APP_ORIGIN` から作った値（ビルド時の値で固まっていない）になり、`og:url` と `og:image` が `</head>` より前にあり、`og:image` の URL が取得できて `image/png` であること。偽の `Host` と `X-Forwarded-Host` を付けて取っても、200 で、`og:url`・canonical・`og:image` が `APP_ORIGIN` のままで、本文に偽のホスト名が現れないこと（URL を要求の `Host` から作る退行を検出する）。`POST /` が 401 で、`/admin/anchors` が `<APP_ORIGIN>/auth/login?next=%2Fadmin%2Fanchors` への 307 になること。
    8. 画像変換の入口 `/_next/image` が 404 を返すこと（`app/next.config.mjs` の `images.unoptimized` で塞いである。`/_next/` 配下は静的ファイルの配信のために公開のパスなので、認証では塞がれず、この確認で閉じていることを守る）。
    9. 認証の設定を渡したコンテナで、固定のセキュリティヘッダー（`app/next.config.mjs`）が、応答の作られ方によらず出ること。画面 `/`、API `/api/health`、middleware を通らないビルド成果物のファイル（`/_next/static/` 配下）、middleware が自分で返す応答（未ログインの `/admin` の 307）で、`Strict-Transport-Security: max-age=31536000`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: strict-origin-when-cross-origin` がこの値のとおりで（2 行になるとブラウザーがどちらを使うかを当てにできないので、同じヘッダーが 2 行出ても失敗）、`Permissions-Policy` が 1 行で `microphone=(self)` と `clipboard-write=(self)`（画面が使う機能）を含み、`X-Powered-By` が出ないこと。
    10. 認証の設定を渡したコンテナで、middleware が応答ごとに作る CSP のヘッダーがちょうど 1 つ付くこと（今は実際に止める `Content-Security-Policy` を出している。記録だけの `Content-Security-Policy-Report-Only` へ戻すときにこの確認を書き換えずに済むように、どちらの名前でも受け付ける）。画面は `/`、`/privacy`、`/auth/signed-out`、`/_next/` 配下（`/_next/static/` を除く）の存在しないパス（404 の画面）を 2 回ずつ取り、HTML の全 `<script`（と、あれば `<style`）の nonce がヘッダーの nonce と一致し、2 回の nonce が違うこと（実際に止める指定では、一致しない script のある画面は動かなくなる。画面がビルド時の作り置きになる退行も検出する）。このコンテナは公開元 URL が本番ではないので `/` の CSP が Google Analytics の送信先を許さないことと、画面でない応答の `/api/health` の CSP が `default-src 'none'` で始まることも確かめる。
    11. アクセス解析（「アクセス解析（Google アナリティクス）」節）が、本番の条件でだけ動くこと。`APP_ORIGIN` を `https://kokodoko.kugetsu.com` にしたコンテナを別に起動し（ほかの値は CI 専用のダミー値）、本番の `Host` ヘッダーを付けた `/` で、CSP が Google の送信先を許し、HTML にタグの指定が出て、全 `<script` の nonce が CSP の nonce と一致すること。同じコンテナの `Host` を付けない `/` と本番の `Host` を付けた `/privacy`、公開元 URL が本番でないコンテナに本番の `Host` を付けて取った `/` では、CSP に Google の送信先が無く、タグも出ないこと。curl でヘッダーと HTML を読むだけで、Google へは何も送らない（タグがブラウザーで読み込まれて動くことは、ここでは確かめない）。
    12. 本番のイメージ（`NODE_ENV=production`）に `DATA_STORE=memory` を指定すると、データ保存を最初に使うとき（`/g/<ID>` の表示）に拒否され、その文言がコンテナのログに出ること。
    13. 実行ユーザーが uid 1000（非 root）であること。
  - `e2e`: 依存を `npm ci` で入れ、`npx playwright install --with-deps --only-shell chromium` でブラウザーを取り、`npm run test:e2e` で画面の試験を実行する（上の「画面の試験（Playwright）」を参照）。失敗したときだけ `playwright-report` と `test-results` を成果物に 7 日残す。
- **CI の実行環境**: Node は 22 系（`app/Dockerfile` の Node 22 に合わせる）、依存は `npm ci`（`app/package-lock.json` のハッシュで npm キャッシュを再利用）。1 回あたり約 2〜3 分。
- **CI のビルド**: `npm run build` は環境変数・GCP 認証情報なしで実行する。環境変数不足で落ちた場合は、モジュールのトップレベルや静的生成で `env.*` を読んでいないかを確認する（`env.ts` の getter は関数内でのみ読む）。ダミー値を足して回避しない。
- **CI の取り消し**: 同じ PR への連続 push では古い実行を自動で取り消す。
- **デプロイ**: このリポジトリにはデプロイのワークフローを置いていない（[README.md](../README.md) の「技術構成」の「デプロイ」の行）。以下は、非公開のリポジトリで本番へデプロイしている `deploy.yml` の説明。CI 自身はデプロイを行わないが、CI は Deploy ワークフローからも呼ばれる（デプロイの前に通す関門として、同じ実行の中で動く）。本番は Cloud Run のサービス `kokodoko`（`asia-northeast1`）で、デプロイは GitHub Actions の `.github/workflows/deploy.yml` が行う。
  - **起動のしかた**: main への push（PR のマージ）で自動で動く。ただし、変更に `app/` 配下か `.github/workflows/deploy.yml` 自身が含まれる push のときだけで、文書だけの変更では動かない。手動でも実行できる（Actions の画面の「Deploy」→「Run workflow」で main を選ぶ）。手動の実行でも CI は必ず動く。main 以外を選ぶと CI だけが動き、deploy のジョブはスキップされる。push では動かない直しの後や、一時的な失敗の後に本番を作り直すときは手動で実行する（手動の実行は、その時点の main の最新をデプロイする）。
  - **やり直し**: 失敗した実行の「Re-run」は、その実行のコミットをもう一度デプロイする。「Re-run failed jobs」は、deploy だけが失敗していたら deploy だけを再実行し、CI は前回の成功が使われる。CI が失敗していたら、CI とそれを待つ deploy が再実行される。どちらも元の実行と同じコミットで動く。その後に新しい版がデプロイされていると、本番が古い版に戻るので、最新の実行でないときは「Re-run」ではなく手動の実行を使う。
  - **続けてマージしたとき**: デプロイは同時に 1 つだけで、実行中のものは取り消さず、後続を待たせる。前のデプロイが動いている間は、次の実行は CI も含めて待つ。待てるのは 1 つだけなので、待っている実行があるところへ次の実行が来ると、待っていた方は取り消される（実行一覧では取り消しと表示されるが、異常ではない）。各実行は push された時点の main の全体をビルドするので、通常は最後の push の版が本番になる。
  - **CI との関係**: デプロイは同じ実行の中で CI（`ci.yml`）を呼び、その成功を待ってから動く。CI が失敗すると deploy のジョブはスキップと表示され、本番には触れていない。デプロイが起動する push（変更に `app/` 配下か `.github/workflows/deploy.yml` 自身が含まれる main への push）では、CI が単独で 1 回、Deploy の中で 1 回の計 2 回走る。それ以外の push では単独の 1 回だけ走る。main の全コミットの CI 結果を残すために、この重複を許容している。
  - **流れ**: CI の 3 ジョブ（`quality-gates`・`container`・`e2e`）が通ってから、`app` のイメージをビルド（CI の `container` ジョブと同じ指定）→ Workload Identity 連携で認証（鍵ファイルは使わない）→ Artifact Registry へ push（タグはコミット ID の 7 桁）→ そのダイジェストを指定して、トラフィックなし・タグなしで新しいリビジョンを作る → サービスを読み、(1) 状態が今の設定を反映している（観測済みの世代がサービスの世代と一致する）(2) 設定のイメージが今回のダイジェスト (3) 最後に作られたリビジョンの名前がリビジョン名の形（英小文字・数字・ハイフン）、の 3 点を確かめる → 確かめたリビジョン名を明示して、この実行専用のタグを付ける（このとき新しいリビジョンが起動する）→ 最新の Ready なリビジョンが今回のリビジョンに進むまで読み直して確かめる（5 秒おきに最大 6 回。進まなければ失敗）→ タグ付き URL で次の 6 点を確かめる（転送は追わない。6 点がそろうまで 5 秒おきに最大 24 回、約 2 分）→ 切り替えの直前にサービスを読み直し、最後に作られたリビジョンと最新の Ready なリビジョンがどちらも確かめたリビジョンであることを確かめる → 最新のリビジョンへの追従 100% に戻し、タグを外す → 切り替えの後の状態（最後に作られたリビジョンと最新の Ready なリビジョンが確かめたリビジョンで、最新追従が 100%）を読み直して確かめる → イメージの保持用タグ（`live` / `previous`）を付け替える（下記）。
    - `/api/health` が 200
    - `/admin` が `/auth/login?next=%2Fadmin`（本番の `APP_ORIGIN` 基準）への 307（503 は認証の設定の誤り）
    - `/auth/login` が Google の認可エンドポイント（`https://accounts.google.com/o/oauth2/v2/auth`）への 302
    - `/g/deploy-smoke-nonexistent-anchor`（実在しない QR の ID）が 200 で、本文に「QRが見つかりません」を含む（Firestore の読み取りまで届いた印。`/api/health` が通った試行でだけ確かめる。500 や文言なしは、DB まで届いたことを確かめられていない。実行用サービスアカウントの権限、`FIRESTORE_PROJECT_ID` の設定、描画の失敗、文言の変更を確かめる）
    - `/`（紹介ページ）が 200 で、本文の SNS 用の URL（`og:url`）が `https://` で始まり、そのホストが確認に使っているタグ付き URL のホストと違う（公開元 URL `APP_ORIGIN` を実行時に読めていて、要求のホストから作っていない印。`/api/health` が通った試行でだけ確かめる。紹介ページの文言には頼らない）
    - `/` の応答に CSP のヘッダー（記録だけの `Content-Security-Policy-Report-Only` か、実際に止める `Content-Security-Policy` のどちらか）が 1 つあり、HTML の全 `<script` の nonce がヘッダーの nonce と一致する（外れるのは、middleware がヘッダーを付けていないか、画面がビルド時の作り置きになった場合。`/api/health` が通った試行でだけ、1 つ上の確認で取った `/` の応答を使って確かめる）
  - **タグを作成と同時に付けない理由**: リビジョンの作成と同時にタグを付けると、gcloud がリビジョン名をサービスの設定に固定で書き込み、Terraform の差分になるため。作られたリビジョンを確かめてから、そのリビジョン名を明示してタグを付ける（最新追従を指す値にすると、後から作られた別のリビジョンへタグが移りうる）。タグの名前は `ci-<コミット ID の 7 桁>-<実行 ID>-<試行回数>`で、同じコミットを再実行しても前回のタグと取り違えない。
  - **作成直後に Ready を確かめない理由**: トラフィックもタグも無いリビジョンは、Cloud Run が退役扱いにして起動させず、サービスの「最新の Ready なリビジョン」も進まない（直前のリビジョンのまま）。そのため、タグを付ける前に確かめるのは上の 3 点で、Ready ではない。起動の成功は、タグを付けて起動させた後に、最新の Ready なリビジョンが今回のリビジョンに進むことで確かめる。(2) でリビジョン側のイメージを比べないのは、リビジョンには Cloud Run が解決した実行環境別のダイジェストが入り、push した目次（イメージインデックス）のダイジェストと一致しないため。
  - **変えるもの**: イメージとトラフィックだけ。環境変数・シークレットなどサービスの他の設定はインフラ側の Terraform が管理しているので、ワークフローでは変えない。
  - **イメージの保持用タグ**: Artifact Registry は、タグ `live`（稼働中の版）か `previous`（一つ前の版）が付いた版だけを残し、それ以外を作成から 1 日で消す。ワークフローは切り替えの後に、先に今回の版へ `live` を移し、その後に、それまで `live` が付いていた版へ `previous` を移す（同じ版の再デプロイでは何もしない。`live` が無い初回は `live` だけ付ける）。この順にするのは、途中で失敗しても稼働中の版には必ず `live` が付いているようにするため（守れなくなりうるのは一つ前の版だけ）。付け替えは `gcloud artifacts tags update`（既にあるタグ）と `gcloud artifacts tags create`（無いタグ）で行い、終わったらタグ一覧を読み直して、`live` が今回の版、`previous` が想定の版を指していることを確かめる（違えば失敗）。`gcloud artifacts docker tags add` は、既にあるタグを削除してから作り直すため削除の権限が要り、デプロイ用アカウント（書き込みの役割）では失敗するので、ワークフローでは使わない。付け替えに失敗した場合、本番は切り替え済みのままジョブが失敗し、要約に手で付け直すコマンドが出る。削除は作成から 1 日を過ぎた版が対象なので、古い版はすぐにでも消えうる。すぐに付け直す。
    - 手元からデプロイした場合や、手で前の版へ戻した場合など、ワークフローを通さずに本番のイメージを変えたときは、同じ付け替えを手で行う（プロジェクトの所有者が、この順に実行する。`docker tags add` は所有者の権限なら動く）:

      ```bash
      IMAGE=asia-northeast1-docker.pkg.dev/<PROJECT_ID>/kokodoko/kokodoko-app
      # 1. 今 live が付いている版のダイジェストを控える（version の末尾の sha256:...）
      gcloud artifacts tags list --project=<PROJECT_ID> --location=asia-northeast1 --repository=kokodoko --package=kokodoko-app --format=json
      # 2. 本番に出した版に live を移す
      gcloud artifacts docker tags add --project=<PROJECT_ID> "${IMAGE}@<本番に出した版のダイジェスト>" "${IMAGE}:live"
      # 3. 1 で控えた版に previous を移す（1 で live が無かったか、2 と同じ版なら不要）
      gcloud artifacts docker tags add --project=<PROJECT_ID> "${IMAGE}@<1 で控えたダイジェスト>" "${IMAGE}:previous"
      ```
  - **GitHub 側の設定**: デプロイ元のリポジトリの variables（Settings > Secrets and variables > Actions > Variables）に次の 3 つを入れる。secrets は使わない。

    | 名前 | 値の出どころ |
    |---|---|
    | `GCP_WORKLOAD_IDENTITY_PROVIDER` | インフラ側の Terraform の出力 `workload_identity_provider`（`projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/<POOL_ID>/providers/<PROVIDER_ID>` の形） |
    | `GCP_DEPLOYER_SERVICE_ACCOUNT` | インフラ側の Terraform の出力 `deployer_service_account_email`（`<SA_NAME>@<PROJECT_ID>.iam.gserviceaccount.com` の形） |
    | `GCP_DEPLOY_PROJECT_ID` | GCP のプロジェクト ID（`<PROJECT_ID>`） |

    いずれかが空だと、ワークフローは最初の段で未設定の名前を出して止まる（プロジェクト ID は形も確かめる）。GCP 側は、デプロイ元のリポジトリ（非公開）の main ブランチから実行されたワークフローのトークンだけを受け付ける。リポジトリは、名前と、変わらない数値の ID の両方で確かめる（インフラの変数 `github_repository` と `github_repository_id`）。公開しているこのリポジトリや、フォークからは、デプロイできない。
  - **失敗したとき**: 確認が 1 つでも外れたら切り替えないので、本番は直前のリビジョンに固定されたまま残る（本番の URL のトラフィックは新しいリビジョンへ向かない）。タグを付けて待っても最新の Ready なリビジョンが今回のリビジョンに進まなかったときは、新しいリビジョンが起動に失敗した可能性が高い。そのリビジョンのログを見て原因を直す。確認の間に別の操作で別のリビジョンが作られていた場合も、確かめていない版へ切り替えないよう止まる（切り替え直前の読み直しに失敗した場合も切り替えない。要約で「不一致」と「読み取りの失敗」を分けて示す。読み取りの失敗なら、そのままもう一度実行すればよい）。切り替えの後の確認で止まった場合は、本番の状態を確かめ、新しい版が本番になっていれば保持用タグを上の手順で手で付ける（要約にもコマンドが出る）。どの確認が外れたか（最後の応答）と次にすることは、実行結果の要約（Summary）に出る。リビジョンを作る段で止まった場合は、サービスが変わったかどうかが確定しないので、`gcloud run services describe kokodoko --project=<PROJECT_ID> --region=asia-northeast1` でトラフィックの状態を確かめる。
    - 直し方: 原因を直したコミットを main に入れる（`app/` か `deploy.yml` の変更なら、その push でワークフローが動く。それ以外の直しなら、入れた後に手動で実行する）。通れば最新への追従に戻る。
    - Terraform の apply は、直した版のデプロイが通った後にする。失敗の後はサービスの設定が失敗したイメージを指しているため、先に apply すると、そのイメージでリビジョンが作られる。
    - 手で `--to-latest` を実行しない。確認に落ちてタグを外した後も、最新の Ready なリビジョンは確認に落ちたリビジョンのまま残るので、最新追従へ戻すと、そのリビジョンへトラフィックが向く。
    - 本番を特定のリビジョンへ戻す（運用者の手元で実行する）。戻した後も、`app/` か `deploy.yml` を変える次のマージで main の最新が自動でデプロイされるので、戻した原因の変更は先に main で取り消しておく。トラフィックだけ戻すと保持用タグが実際の本番とずれ、次のデプロイで、直前まで稼働していた版が保持の対象から外れるので、タグも付け直す:
      1. トラフィックを向ける: `gcloud run services update-traffic kokodoko --project=<PROJECT_ID> --region=asia-northeast1 --to-revisions=<リビジョン名>=100`。戻す先のリビジョン名は、デプロイの要約に出る「今回のデプロイの直前に本番だったリビジョン」を使う。
      2. 保持用タグを付け直すダイジェストを、タグ一覧（`gcloud artifacts tags list --project=<PROJECT_ID> --location=asia-northeast1 --repository=kokodoko --package=kokodoko-app --format=json`）で、`previous` が付いている版から読む。リビジョンに入っているダイジェストは実行環境別のもので、保持用タグを付ける対象（push した目次のダイジェスト）とは別なので、リビジョンから調べない。
      3. 上の「イメージの保持用タグ」の手順（プロジェクトの所有者が実行する）で、2 で読んだ版（戻し先）へ `live` を先に移し、その後、それまで `live` だった版へ `previous` を移す。
    - 失敗した実行（取り消しを含む）のタグ（`ci-` で始まる）は、ワークフローが外す（サービスは誰でも開ける設定で、タグ付き URL は確認に通らなかった版にも届くため）。調べるときは、実行のログと要約の最後の応答を見る。外すのに失敗した場合は要約にその旨が出るので、`gcloud run services update-traffic kokodoko --project=<PROJECT_ID> --region=asia-northeast1 --remove-tags=<タグ>` で外す。

## コンテナでの確認

`app/Dockerfile` で作るイメージ（Node 22、Next.js の standalone 出力、非 root）が起動し、ヘルスチェックに答えることを手元で確かめる手順。リポジトリのルートで実行する（ビルドコンテキストは `app/`）。CI の `container` ジョブも同じ確認をする。

```bash
docker build -t kokodoko-app:local app

# 環境変数なしで起動する。/api/health だけ確認できる（DB・LLM・環境変数に触れない）
docker run --rm -p 8080:8080 kokodoko-app:local

# 別の端末で。200 と Cache-Control: no-store が返る
curl -i http://localhost:8080/api/health

# PORT に追従する（待ち受けのポートは PORT で決まる。既定は 8080）
docker run --rm -e PORT=9090 -p 9090:9090 kokodoko-app:local
# 別の端末で
curl -i http://localhost:9090/api/health

# 非 root で動く（1000 が表示される）
docker run --rm kokodoko-app:local id -u
```

実際の GCP リソースにつなぐ場合（任意）は、`.env.local` を `--env-file` で渡し、ADC のファイルをマウントする。

```bash
docker run --rm -p 8080:8080 --env-file app/.env.local \
  -v "$HOME/.config/gcloud/application_default_credentials.json:/tmp/adc.json:ro" \
  -e GOOGLE_APPLICATION_CREDENTIALS=/tmp/adc.json kokodoko-app:local
```

- `--env-file` は引用符を外さず、行末のコメントも値に入る。そのため `.env.local`（`app/.env.example` の写し）には、「`KEY=値` の行」と「`#` で始まる行」だけを書き、行末コメントは足さない。
- コンテナは `NODE_ENV=production` で動くので、認証の 5 つの環境変数（`ADMIN_OAUTH_CLIENT_ID` など。「保護とレート制限」節）が無いと管理画面（`/admin` と `/admin/anchors`）は 503 になる（`/api/health` と紹介ページ `/` は公開なので 200）。管理画面を試すときは、`.env.local` に 5 つを入れて `--env-file` で渡し、`APP_ORIGIN` を `http://localhost:8080` にして、そのリダイレクト URI（`http://localhost:8080/auth/callback`）を OAuth クライアントに登録する。
- コンテナは `NODE_ENV=production` で動くので、`DATA_STORE=memory` などの memory 実装は選べない（起動後の最初の呼び出しで throw する）。「ローカル開発」の鍵なしの設定（`DATA_STORE=memory` など）は、コンテナでは使えない。コンテナに渡す `.env.local` では、その行をコメントに戻しておく。
- ADC のファイルがホストで 600 権限だと、コンテナ内の uid 1000 から読めないことがある（ホストの uid が 1000 でない場合）。その場合は一時的に `--user "$(id -u)"` を付けて起動する。ADC のファイルの権限は広げない。
- Apple Silicon で Cloud Run 向けのイメージを作るときは `--platform linux/amd64` を付ける。

## 動作確認

鍵なしの設定（「ローカル開発」の「鍵なしで動かす」）で開発サーバーを起動したあと、次の順に確かめる。データはメモリ上にあるので、開発サーバーを止めると消える。

1. ルート `/` にアクセス → 紹介ページ（LP）が表示される（ログインは要らない。ログインの設定が未設定でも 200。`APP_ORIGIN` が未設定なら、SNS 用の指定と正規の URL は出ない。デモの画面をひらく QR は、`APP_ORIGIN` が https のときだけ、PC の幅で「デモの画面をひらく」の下に出る）。
2. `/admin` を開く（本番では Google ログインが要る。認証の設定が未設定なら 503。「保護とレート制限」節）。「新規エリア」にエリア名を入れて「エリアを作成」を押す。作成に成功すると、そのままそのエリアの画面に移る（あとからは、エリア一覧のエリア名のリンクから開ける）。
3. 「マップ画像」の「マップ画像をアップロード」で、マップの画像（PNG / JPEG / WebP、10 MB まで）を登録する。
4. 登録すると「スポット・QR アンカー配置」が出る。スポットは、マップ上をクリックして位置を決め、「スポット名」を入れて「スポットを保存」を押す。QR アンカーは、「QR アンカー」に切り替え、マップ上をクリックして位置を決め、「名前」を入れて「QR アンカーを保存」を押す。
5. 管理画面（`/admin`）の右上の「QR の一覧 →」から `/admin/anchors` を開く。作ったアンカーの行の「QR表示」で、QR コードを表示できる。
6. 同じ一覧の行のリンクから、来館者画面 `/g/<アンカーの ID>`（ID は `anchor_` で始まる）を開く。現在地のピンがマップに出る。アドレスを直接 `/g/<アンカーの ID>` と入力しても開ける。チャットの回答は、LLM の接続情報と、`/admin/chat` でのオンが要る（それまでは「ただいまチャットは休止中です。」）。

## クリーンアップ

環境の撤去は、[infra/README.md](../infra/README.md) の「撤去」の節の手順（削除保護の解除を含む）に従う。
