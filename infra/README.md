# インフラ（Terraform）

Web アプリ kokodoko を動かす GCP 環境を Terraform で定義する。このフォルダ（リポジトリの `infra/`）の中で作業する。アプリの概要は [../README.md](../README.md)、アプリの設定（環境変数）と運用は [../docs/SETUP.md](../docs/SETUP.md) にあり、ここには重ねて書かない。GCP につながずにアプリを動かすだけなら、この README は要らない（[../README.md](../README.md) を見る）。

## 作られるもの

| ファイル | 内容 |
| --- | --- |
| `apis.tf` | 必要な API の有効化（destroy しても無効化しない） |
| `artifact_registry.tf` | コンテナイメージ用の Docker リポジトリ（タグ `live` / `previous` の付いた版を除き、作成から 1 日を過ぎたイメージを自動削除） |
| `firestore.tf` | Firestore の既定データベース（Native）と、自動インデックスを外すフィールド設定、`visitorUsage.expireAt` の TTL（期限切れ文書の自動削除） |
| `storage.tf` | ファイル置き場のバケット `<PROJECT_ID>-assets`（非公開） |
| `iam_runtime.tf` | Cloud Run 実行用サービスアカウントと権限 |
| `cloud_run.tf` | Cloud Run サービス（認証なしで公開）と環境変数 |
| `secrets.tf` | 管理画面の Google ログイン用シークレット 2 つ（入れ物だけ）と、実行用サービスアカウントへの読み取り権限 |
| `scheduler.tf` | 5 分おきに `/api/health` を叩くウォームアップ |
| `domain_mapping.tf` | 独自ドメインの割り当て（Cloud Run のドメインマッピング）。`custom_domain` を書いたときだけ作る。手順は「独自ドメインの割り当て」 |
| `monitoring.tf` | 監視アラート。`alert_email` を書くと、メールの通知先とチャットの上限超えのアラートを作り、`custom_domain` も書いているときだけ、稼働時間チェックとサイト停止のアラートを足す。手順は「監視アラート」 |
| `github_deploy.tf` | GitHub Actions からデプロイするための受け口（Workload Identity 連携とデプロイ用サービスアカウント）。デプロイのワークフローそのものは、このリポジトリに含まれない |

リージョンは既定で `asia-northeast1`。Cloud Run のコンテナイメージは、初回だけ仮のイメージ（hello）で作る。アプリのイメージへの差し替えは Terraform の外で行い（手元からの手順は「初回のデプロイ（手元から）」）、Terraform はイメージの変更を追わない。

## 必要なもの

- Terraform 1.14 以上
- gcloud CLI（状態用バケットの作成と、Terraform が使う認証のため）
- Docker（アプリのイメージの build と push のため）
- `jq`・`curl`・`openssl`（初回のデプロイ、デプロイ後の確認、シークレットの登録で使う）
- `gh`（任意。GitHub の数値 ID を調べるときと、GitHub Actions の variables を登録するときに使う）
- 対象プロジェクトのオーナー相当の権限
- 請求先アカウントが紐付いたプロジェクト。Cloud Run・Artifact Registry・Vertex AI は課金が要る。未設定なら、請求先アカウントの ID を調べて紐付ける。

  ```sh
  gcloud billing accounts list
  gcloud billing projects link <PROJECT_ID> --billing-account=<BILLING_ACCOUNT_ID>
  ```

- Service Usage API（`serviceusage.googleapis.com`）が有効なこと。Terraform は、これを使って他の API（`apis.tf` の一覧）を有効にする（Terraform の Google プロバイダーの文書に、API の有効化にこの API が要るとある）。次のコマンドは、手元では実行して確かめていない。

  ```sh
  gcloud services enable serviceusage.googleapis.com --project=<PROJECT_ID>
  ```

- OAuth の同意画面（Google Auth Platform）の設定。管理画面の Google ログイン用の OAuth クライアントを作る前に済ませる。手順は「管理画面の Google ログイン」の「OAuth クライアントの作成」を参照。

## 初回の手順

以降のコマンドは、リポジトリのルートから `cd infra` で入ったこのフォルダで実行する。流れは、次の手順 1〜6 で、認証・状態用バケット・OAuth クライアント・変数ファイルを用意して初期化する。続けて「管理画面の Google ログイン」の手順で適用し、「初回のデプロイ（手元から）」でアプリのイメージを載せ、「apply の後の確認」で確かめる。

1. gcloud にログインし、Terraform が使う認証を用意する。この 2 つは別のログインで、`gcloud` コマンド（手順 2 以降、「必要なもの」のコマンド、初回のデプロイ）には前者、Terraform には後者が使われる。

   ```sh
   gcloud auth login
   gcloud auth application-default login
   ```

2. 管理画面の Google ログインに使う値を、先に用意する。`admin_oauth_client_id` は必須の変数で、既定値が無く、手順 3 の変数ファイルと手順 5 以降の `terraform` のコマンドに要る。
   - `app_origin` を決める（「管理画面の Google ログイン」の「app_origin の決め方」）
   - OAuth の同意画面と OAuth クライアントを作り、クライアント ID を控える（同「OAuth クライアントの作成」）

3. 変数ファイルを作る。

   ```sh
   cp terraform.tfvars.example terraform.tfvars
   # terraform.tfvars の <...> を自分の値に書き換える
   ```

   - `project_id`：GCP のプロジェクト ID
   - `github_repository`：デプロイを許可するリポジトリ（`<所有者>/<リポジトリ名>`）
   - `github_repository_owner_id`：所有者の数値 ID（`<GITHUB_OWNER_ID>`）。`https://api.github.com/users/<所有者>` の `id` で調べる
   - `github_repository_id`：リポジトリの数値 ID（`<GITHUB_REPOSITORY_ID>`）。`gh api repos/<所有者>/<リポジトリ名> --jq .id` で調べる。リポジトリ名を付け替えても変わらない
   - 上の 3 つには、デプロイのワークフローを実行するリポジトリ（デプロイ元）のものを入れる。認証に使われるトークンには、ワークフローを動かしているリポジトリの名前と ID が入り、受け口はこの 3 つに一致するトークンだけを通す。公開用のリポジトリとデプロイ元のリポジトリが別なら、公開用の番号ではなく、デプロイ元の番号を入れる。デプロイ元が非公開のリポジトリなら、`gh` はそのリポジトリを読める認証で実行する。番号を間違えて適用すると、デプロイは認証の段で止まる（Cloud Run に触れる前に止まるので、動いているサービスは止まらない）。適用の前の確かめ方は、「管理画面の Google ログイン」の手順 3、適用の後の確かめ方は「GitHub Actions の設定」を参照
   - GitHub Actions からデプロイしない場合も、上の 3 つは必須（Workload Identity 連携の受け口を作るために使う）。自分のリポジトリの値を入れればよい
   - `app_origin`・`admin_oauth_client_id`・`admin_allowed_emails`：管理画面の Google ログイン用。手順 2 で決めた `app_origin` と、控えたクライアント ID を書く
   - `custom_domain`（任意）：独自ドメインを Cloud Run に割り当てるときだけ書く。初回の適用では書かず、アプリが動いた後に「独自ドメインの割り当て」の手順で足すほうが安全
   - `alert_email`（任意）：監視アラートの通知先のメールアドレス。書くと、通知先とチャットの上限超えのアラートを作り、`custom_domain` も書いているときだけ、稼働時間チェックとサイト停止のアラートを足す。未設定なら監視は作らない。初回の適用では書かず、独自ドメインの動作確認が済んだ後に「監視アラート」の手順で足す
   - デプロイを受け付けるのは、`github_repository` のリポジトリの `main` ブランチからの実行だけ

4. 状態ファイル用のバケットを手で作る（Terraform の管理外）。

   ```sh
   gcloud storage buckets create gs://<STATE_BUCKET> \
     --project=<PROJECT_ID> \
     --location=asia-northeast1 \
     --uniform-bucket-level-access \
     --public-access-prevention
   gcloud storage buckets update gs://<STATE_BUCKET> --versioning
   ```

5. 初期化する。状態用バケットの名前はここで渡す。

   ```sh
   terraform init -backend-config="bucket=<STATE_BUCKET>"
   ```

   そのプロジェクトに Firestore の既定データベース `(default)` がすでにある場合は、ここで Terraform に取り込む。取り込まずに適用すると、データベースの作成が失敗する。この取り込みは、手元では実行して確かめていない（取り込みの ID の形は、Terraform の Google プロバイダーの文書で確かめた）。

   ```sh
   terraform import google_firestore_database.default 'projects/<PROJECT_ID>/databases/(default)'
   terraform plan
   ```

   取り込んだ後の `plan` で、`google_firestore_database.default` が作り直し（replace）になっていないことを確かめる。なっていれば、すでにあるデータベースの場所や種類が、`region`（既定は `asia-northeast1`）と Native モードに合っていない。場所と種類は作った後に変えられないので、`region` を合わせる。`deletion_policy = "PREVENT"` により、作り直しの適用は止まり、データは消えない。

6. 適用は、次の「管理画面の Google ログイン」の手順で行う。管理画面のシークレットを参照する Cloud Run は、値の登録後でないと起動できないため、`terraform apply` を 1 回で済ませずに、順に進める。

## 管理画面の Google ログイン

管理画面は Google アカウントでログインし、`admin_allowed_emails` に載せたメールアドレスだけを通す。

### 作られるもの

- `secretmanager.googleapis.com` の有効化
- Secret Manager のシークレット 2 つ（値の入れ物だけ。版は作らない）
  - `kokodoko-admin-oauth-client-secret`：OAuth クライアントシークレット（環境変数 `ADMIN_OAUTH_CLIENT_SECRET`）
  - `kokodoko-admin-session-secret`：セッションの署名に使う乱数（環境変数 `ADMIN_SESSION_SECRET`）
- 各シークレットへの `roles/secretmanager.secretAccessor`（Cloud Run 実行用サービスアカウントだけ）
- Cloud Run の環境変数 `ADMIN_OAUTH_CLIENT_ID`・`ADMIN_ALLOWED_EMAILS`・`APP_ORIGIN`（変数から渡す）と、上の 2 つのシークレット参照（最新版を読む）

シークレットの値は Terraform の状態にもコードにも入れず、手で登録する。

### app_origin の決め方

`app_origin` は必須の変数で、最初の `terraform plan` / `apply` の前に値が要る。アプリが公開される URL のオリジンを、`https://<ホスト名>` の形で書く（末尾のスラッシュとパスは付けない。この形でないと `variables.tf` の検証で止まる）。

推奨の流れは、まず Cloud Run の URL（`run.app`）で動かし、その後に独自ドメインへ切り替える 1 つだけ。Cloud Run の URL は、サービスを作った後に、出力 `cloud_run_url` で分かる。そこで、1 回目の適用では仮の値（たとえば `https://example.com`）を入れて進め、サービスができた後に、出力された URL に直して、もう一度適用する（下の手順 4・5）。仮の値のあいだは、未ログインで `/admin` を開くと、仮の値のホストのログインへ転送されるので、管理画面にはログインできない。この「仮の値で進める」流れは、手元では実行して確かめていない。独自ドメインへの切り替えは、アプリが動いた後に「独自ドメインの割り当て」で行う。

最初から独自ドメインの値を入れる流れは勧めない。ドメインの割り当てはアプリを載せた後なので、それまでそのドメインでは開けず、ログインもできないため。

OAuth クライアントの承認済みのリダイレクト URI（`<app_origin>/auth/callback`）は、`app_origin` を変える前に、新しい値のものを足す（下の手順 4・5）。

### OAuth クライアントの作成

Google Cloud コンソールでの手作業。

- 先に、同意画面（「Google Auth Platform」）を設定する。手順は [../docs/SETUP.md](../docs/SETUP.md) の「管理画面の Google ログイン用 OAuth クライアントの作成」に従う。公開ステータスが「テスト中」の間は、テストユーザーに登録したアカウントだけが Google の認可を通れるので、テストユーザーには `admin_allowed_emails` と同じアドレスを登録する
- 「API とサービス」→「認証情報」で、OAuth クライアント ID を作る。アプリケーションの種類は「ウェブ アプリケーション」
- 承認済みのリダイレクト URI は `<app_origin>/auth/callback`（適用の後に出る `oauth_redirect_uri` の出力と同じ値）。`app_origin` が仮の値のときは、仮の値のまま（たとえば `https://example.com/auth/callback`）登録しておき、手順 4 で実際の URL のものを足す。クライアント ID は、リダイレクト URI を足しても変わらない
- 作成後に出る「クライアント ID」を `admin_oauth_client_id` に、「クライアント シークレット」を手順 2 で登録する値として控える

### 手順

Cloud Run は、版が 1 つも無いシークレットを参照するリビジョンを起動できない。そのため、初回の手順の 1〜5 を終えた後、次の順で進める。

1. 1 回目の適用で、API の有効化・シークレット・権限だけを作る（Cloud Run はまだ変えない）。

   ```sh
   terraform apply \
     -target=google_project_service.this \
     -target=google_secret_manager_secret.admin_oauth_client_secret \
     -target=google_secret_manager_secret.admin_session_secret \
     -target=google_secret_manager_secret_iam_member.admin_oauth_client_secret_runtime \
     -target=google_secret_manager_secret_iam_member.admin_session_secret_runtime
   ```

   実行用サービスアカウントは、権限の依存先として一緒に作られる。
2. シークレットの値を手で登録する。値をコマンドの引数に直接書くとシェルの履歴に残るので、標準入力から渡す（`--data-file=-` は、値を標準入力から読む指定で、公式文書で確かめた）。以下は bash の例で、この手順そのものは、手元では実行して確かめていない。

   ```sh
   # セッション用：32 文字以上の乱数を作って、そのまま渡す（48 バイトの乱数は base64 で 64 文字）
   openssl rand -base64 48 | tr -d '\n' | gcloud secrets versions add kokodoko-admin-session-secret --project=<PROJECT_ID> --data-file=-

   # OAuth クライアントシークレット：画面に出さずに読んで渡す
   printf 'OAuth クライアントシークレットを貼り付けて Enter: '
   read -rs OAUTH_CLIENT_SECRET; echo
   printf '%s' "${OAUTH_CLIENT_SECRET}" | gcloud secrets versions add kokodoko-admin-oauth-client-secret --project=<PROJECT_ID> --data-file=-
   unset OAUTH_CLIENT_SECRET
   ```

   値の末尾に改行を入れない（上の `tr -d '\n'` と `printf '%s'` がその書き方）。アプリは値を読むときに前後の空白を取るが、入れないほうが安全。
3. 2 回目の適用で、Cloud Run のシークレット参照と環境変数を反映する。ここで Cloud Run のサービスができる（イメージは仮のイメージ）。適用の前に、`plan` の中身を確かめる。GitHub Actions からデプロイする場合は、`google_iam_workload_identity_pool_provider.github` の `attribute_condition` に、デプロイ元のリポジトリの名前・所有者 ID・リポジトリ ID（`main` ブランチの指定を含む 4 つの条件）が入っていること。すでに適用した環境で値を直すときは、差分がこのプロバイダーの更新 1 件だけであること。

   ```sh
   terraform plan
   terraform apply
   ```

4. `app_origin` に仮の値を入れていた場合：サービスができた後に、実際の URL を調べ、OAuth クライアントの承認済みのリダイレクト URI に、先に足す。

   ```sh
   terraform output cloud_run_url
   ```

   Google Cloud コンソールで、`<cloud_run_url の値>/auth/callback` を足す（仮の値のものは、あとで消してよい）。Google の説明では、変更が効くまでに 5 分から数時間かかることがある。
5. 手順 4 が効くまで待ってから、`terraform.tfvars` の `app_origin` に、手順 4 の URL を書き、もう一度適用する。`plan` では、リソースの差分が `APP_ORIGIN` だけであること（出力 `oauth_redirect_uri` の変更も出る）を確かめる。反映の前に切り替えると、ログインが `redirect_uri_mismatch` で失敗することがある。失敗したら、待ってからやり直すか、`app_origin` を元に戻して適用する。

   ```sh
   terraform plan
   terraform apply
   ```

6. 出力を確かめる。

   ```sh
   terraform output
   ```

   - `workload_identity_provider`：`google-github-actions/auth` の `workload_identity_provider`
   - `deployer_service_account_email`：同じく `service_account`
   - `artifact_registry_repository`：イメージの push 先
   - `cloud_run_url`：公開 URL
   - `oauth_redirect_uri`：OAuth クライアントに登録するリダイレクト URI
   - `custom_domain_dns_records`：独自ドメインの DNS に登録するレコード。`custom_domain` が null のあいだは空のリスト（「独自ドメインの割り当て」）

この後、「初回のデプロイ（手元から）」でアプリのイメージを載せる。

値を差し替えるときは `gcloud secrets versions add` で新しい版を足す（上の手順 2 と同じく、標準入力から渡す）。Cloud Run は新しいリビジョンの起動時に最新版を読むため、反映には新しいリビジョンを作る（デプロイする）必要がある。

## 初回のデプロイ（手元から）

この手順は、デプロイのワークフローが行っていることを、手元のコマンドに写したもの。手元では実行して確かめていない。

このリポジトリにはワークフローを置いていない。適用の直後は、Cloud Run は仮のイメージ（hello）のままなので、アプリのイメージを build して Artifact Registry に push し、Cloud Run に載せる。ワークフローが行う、サービスの世代やイメージの照合は省いている。

前提：適用が済んでいること（Cloud Run のサービスと Artifact Registry のリポジトリができている）、`app_origin` が確定していること、コミット済みの状態であること（イメージのタグにはコミット ID を使うが、build には作業ツリーのファイルが入る）、gcloud にログインしていること（初回の手順の手順 1 の `gcloud auth login`）。

```sh
PROJECT_ID=<PROJECT_ID>
REGION=<REGION>              # 既定は asia-northeast1
SERVICE=kokodoko             # cloud_run.tf のサービス名
REPOSITORY=kokodoko          # artifact_registry.tf の repository_id
IMAGE_NAME=kokodoko-app      # イメージ名（任意。以降も同じ名前を使う）
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPOSITORY}/${IMAGE_NAME}"   # 出力 artifact_registry_repository と <イメージ名> をつなげた形
TAG="$(git rev-parse HEAD | cut -c1-7)"
REVISION_TAG="manual-${TAG}"  # この作業専用のリビジョンのタグ（確認用の URL に使う）
```

1. build する。`--platform linux/amd64` は、Apple Silicon（arm64）の Mac で Cloud Run 向けのイメージを作るために付ける。

   ```sh
   docker build --platform linux/amd64 -t "${IMAGE}:${TAG}" ../app
   ```

2. push する。サービスはイメージをダイジェストで参照する（タグは付け替えられるため）ので、push の出力からダイジェストを取り出す。

   ```sh
   gcloud auth configure-docker "${REGION}-docker.pkg.dev" --quiet
   set -o pipefail   # パイプの途中（docker push）の失敗も、失敗として扱う
   docker push "${IMAGE}:${TAG}" | tee /tmp/kokodoko-push.log
   DIGEST="$(grep -oE 'digest: sha256:[0-9a-f]{64}' /tmp/kokodoko-push.log | tail -n 1 | sed 's/^digest: //')"
   set +o pipefail
   if [[ "${DIGEST}" =~ ^sha256:[0-9a-f]{64}$ ]]; then echo "${DIGEST}"; else echo "ダイジェストを取り出せなかった。次の手順に進まない"; fi
   ```

   `sha256:...` が表示されなければ、push の失敗か、出力の形が違う。`DIGEST` が空のまま次へ進まない（ワークフローも、取り出せなければここで止める）。

3. 新しいリビジョンを、トラフィックなしで作る。指定するのはイメージだけで、環境変数など他の設定は Terraform が管理しているので変えない。`gcloud run deploy` ではなく `services update` を使う。

   ```sh
   gcloud run services update "${SERVICE}" \
     --project="${PROJECT_ID}" --region="${REGION}" \
     --image="${IMAGE}@${DIGEST}" \
     --no-traffic --quiet
   ```

4. 作られたリビジョンの名前を読み、この作業専用のタグを付ける。タグを付けるとリビジョンが起動し、そのリビジョン専用の URL（タグ付き URL）で開けるようになる。トラフィックはまだ向かない。

   ```sh
   REVISION="$(gcloud run services describe "${SERVICE}" --project="${PROJECT_ID}" --region="${REGION}" --format='value(status.latestCreatedRevisionName)')"
   echo "${REVISION}"
   gcloud run services update-traffic "${SERVICE}" \
     --project="${PROJECT_ID}" --region="${REGION}" \
     --update-tags="${REVISION_TAG}=${REVISION}" --quiet
   ```

5. 起動して Ready になるまで待ち、タグ付き URL を読む。次を数秒おきに繰り返し、`latestReady` が `${REVISION}` になるまで待つ（約 30 秒が目安。進まなければ、そのリビジョンのログを見る）。

   ```sh
   gcloud run services describe "${SERVICE}" --project="${PROJECT_ID}" --region="${REGION}" --format=json > /tmp/kokodoko-service.json
   jq -r '.status.latestReadyRevisionName' /tmp/kokodoko-service.json
   TAGGED_URL="$(jq -r --arg tag "${REVISION_TAG}" '[.status.traffic[]? | select(.tag == $tag) | .url][0] // ""' /tmp/kokodoko-service.json)"
   echo "${TAGGED_URL}"
   ```

6. タグ付き URL で、「apply の後の確認」の 5 つを行う（`BASE_URL` にタグ付き URL を入れて実行する。`/admin` の転送先と `og:url` は、タグ付き URL でなく `app_origin` の URL になる）。5 つとも通ったら、手順 7 へ進む。

   通らなかったときは、切り替えずに止める。タグを外して、原因を直し、手順 1 からやり直す。タグ付き URL は、トラフィックの割合に関係なく、そのリビジョンに届くので、外さずに残さない。手で `--to-latest` を実行しない（確かめていないリビジョンへトラフィックが向きうる）。

   ```sh
   gcloud run services update-traffic "${SERVICE}" --project="${PROJECT_ID}" --region="${REGION}" --remove-tags="${REVISION_TAG}" --quiet
   ```

7. 切り替える。先に、最後に作られたリビジョンと、最新の Ready なリビジョンが、どちらも確認したリビジョン（`${REVISION}`）であることを読んで確かめる（確認の間に別の操作でリビジョンが増えていると、確かめていないリビジョンに本番が向く）。そろっていれば、最新のリビジョンへの追従 100% に戻し、タグを外す。

   ```sh
   gcloud run services describe "${SERVICE}" --project="${PROJECT_ID}" --region="${REGION}" --format='value(status.latestCreatedRevisionName,status.latestReadyRevisionName)'
   echo "${REVISION}"   # 上の 2 つと同じであること

   gcloud run services update-traffic "${SERVICE}" \
     --project="${PROJECT_ID}" --region="${REGION}" \
     --to-latest --remove-tags="${REVISION_TAG}" --quiet
   ```

8. イメージに保持用のタグ `live` を付ける。**付け忘れると、稼働中のイメージが削除の対象になる。** `artifact_registry.tf` の掃除の決まりは、タグの有無を問わず作成から 1 日を過ぎたイメージを消し、タグが `live` か `previous` で始まる版だけを残す。`live` の付いていない稼働中のイメージも、1 日を過ぎれば消える対象になる（反映には 1 日ほどかかる）。初回は `live` がまだ無いので、`live` だけを作る（`previous` は、2 回目のデプロイから付く）。

   ```sh
   gcloud artifacts tags create live --version="${DIGEST}" \
     --package="${IMAGE_NAME}" --repository="${REPOSITORY}" \
     --location="${REGION}" --project="${PROJECT_ID}"
   ```

   付いたことを確かめる。`live` が、push したイメージ（`${DIGEST}`）を指していること。

   ```sh
   gcloud artifacts tags list --package="${IMAGE_NAME}" --repository="${REPOSITORY}" --location="${REGION}" --project="${PROJECT_ID}"
   ```

   すでに `live` がある場合（やり直しや、2 回目以降の手元からのデプロイ）は、先に今回のイメージへ `live` を付け替え（`gcloud artifacts tags update live --version="${DIGEST}" …`）、その後に、それまで `live` だった版へ `previous` を付ける（`previous` が無ければ `tags create`、あれば `tags update`）。順番は「運用上の注意」を参照。

`cloud_run.tf` は、イメージ（と、gcloud でデプロイすると書き換わる `client`・`client_version`）の変更を無視し、トラフィックの設定も持たないので、この手順の後に `terraform plan` しても差分にならない。

## apply の後の確認

アプリのイメージを載せた後（「初回のデプロイ（手元から）」の手順 6 を含む）と、`terraform apply` で環境変数やシークレット参照を変えた後に、次を確かめる。`terraform apply` で作られた新しいリビジョンは、そのまま本番になり、デプロイのワークフローの確認（ワークフローを使っている場合も）は走らない。起動に失敗するリビジョンにはトラフィックが向かないが、起動はするのに一部の機能が 503 や 500 になる設定の誤り（`app_origin` の形、`llm_model` の誤りなど）は、そのまま本番に出る。仮のイメージ（hello）のままでは確かめられないので、アプリのイメージを載せてから行う。

この節のコマンドは、手元では実行して確かめていない（確認の中身は、デプロイのワークフローが行っている確認と同じ）。`BASE_URL` には、本番なら `app_origin` の値、初回のデプロイの手順 6 ならタグ付き URL を入れる。

```sh
BASE_URL=<app_origin の値>

# 1. 200 が返る
curl -sS -o /dev/null -w '%{http_code}\n' "${BASE_URL}/api/health"

# 2. 307 で、<app_origin>/auth/login?next=%2Fadmin へ転送される（503 は認証の設定の誤り）
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' "${BASE_URL}/admin"

# 3. 302 で、https://accounts.google.com/o/oauth2/v2/auth?... へ転送される
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' "${BASE_URL}/auth/login"

# 4. 来館者画面で、データベース（Firestore）まで届く。
#    実在しない QR の ID が、status=200 で「QRが見つかりません」を返す（500 や、文言が出ないときは、届いていない）
curl -sS -w '\nstatus=%{http_code}\n' "${BASE_URL}/g/deploy-smoke-nonexistent-anchor" | grep -oE 'QRが見つかりません|status=[0-9]+'

# 5. 紹介ページが開ける。status=200 で、og:url が app_origin で始まる
curl -sS -w '\nstatus=%{http_code}\n' "${BASE_URL}/" | grep -oE 'property="og:url" content="[^"]*"|status=[0-9]+'
```

2 と 3 の転送先に、仮の値（`https://example.com` など）のホストが出ているときは、`app_origin` を直していない。`llm_model` などモデルの設定を変えたときは、これに加えて、管理画面か来館者画面でチャットを 1 回試す。

## 独自ドメインの割り当て

Cloud Run のドメインマッピングで、独自ドメイン（例: `app.example.com`）をサービスに割り当てる。`domain_mapping.tf` が、変数 `custom_domain` を書いたときだけ作る（null なら作らない）。この節の手順は、公式文書と、Terraform の Google プロバイダー 8.12.0 のソースから書いたもの。手順 1（所有の確認）は、実際に通った方法で、それ以外は手元では実行して確かめていない。

先に知っておくこと。

- ドメインマッピングはプレビューの機能で、公式は遅延の問題があるとして、本番には勧めていない。対応リージョンも限られる（`asia-northeast1` は含まれる。`region` を変えたときは、公式の一覧で確かめる）。ドメイン名は 64 文字まで。
- 前提は、「app_origin の決め方」の流れで、`app_origin` が `run.app` の URL になっていること。割り当てを作っても `app_origin` は変わらず、新しいドメインで動くことを確かめてから直す。
- 既定の `run.app` の URL は閉じない。ウォームアップの Cloud Scheduler（`scheduler.tf`）がこの URL を使っている。

手順：

1. 親ドメインの所有を、`terraform apply` を実行する Google アカウントで確認済みにする。`app.example.com` を割り当てるなら、親の `example.com` の所有を確認する。Terraform は `gcloud auth application-default login` のアカウントで動く（初回の手順 1）ので、このアカウントで Search Console にログインして確認する。`gcloud domains verify` と `gcloud domains list-user-verified` は使わない（使っていない App Engine Admin API の有効化を求められて失敗することがある）。
   1. Search Console（`https://search.google.com/search-console`）で、プロパティを追加する。種類は「ドメイン」を選び、親ドメイン（`example.com`）を入れる。
   2. 表示された TXT レコードを、DNS に登録する。DNS が Cloudflare のときは、Search Console から Cloudflare への連携を許可すると、TXT レコードが自動で足される。
   3. Search Console で「確認」を押し、確認済みになったことを見る。

   この TXT レコードは、消すと確認が外れるので、残しておく。確認済みになっていないと、手順 4 の apply が、所有の確認のエラーで止まる見込み。
2. `terraform.tfvars` に `custom_domain` を書く。`app_origin` は、まだ変えない。

   ```hcl
   custom_domain = "<CUSTOM_DOMAIN>"
   ```

   書式は、`https://`・パス・ポート・末尾のドット・空白・大文字を含まないホスト名（`variables.tf` の検証で確かめる）。
3. `terraform plan` で、リソースの差分が追加 1 件（`google_cloud_run_domain_mapping.custom[0]`）だけであることを確かめる（出力 `custom_domain_dns_records` の変更も出るが、リソースの差分ではない）。ほかに差分があるとき（特に、割り当ての作り直しや、既存の資源の変更）は、適用しない。割り当ての項目は、変えると作り直しになる。

   ```sh
   terraform plan
   ```

4. 適用する。

   ```sh
   terraform apply
   ```

   `apply` は、証明書の発行や DNS の反映を待たずに返る。プロバイダーのソースでは、状態が「証明書の発行待ち」（Ready が Unknown で、理由が `CertificatePending`）なら成功として扱う。それ以外は最大 20 分、状態を見て待ち、Ready が False ならエラーにする。
5. 出力の DNS レコードを、DNS に登録する。

   ```sh
   terraform output custom_domain_dns_records
   ```

   - サブドメイン（`app.example.com` など）：`CNAME` が 1 件になる見込み（手元では確かめていない）。`name` は親ドメインからの相対名（`app`）で、DNS の管理画面にはそのまま入れる。
   - 親ドメインそのもの（`example.com`）：`A` と `AAAA` が複数件になる見込み。`name` の書き方（`@` や空欄など）は、DNS の事業者ごとに違うので、管理画面の案内に従う。
   - 出力が空のリストのときは、割り当ての状態がまだ取れていないか、失敗している。まず `gcloud beta run domain-mappings describe --domain <CUSTOM_DOMAIN> --region <リージョン>` で、`conditions` の理由（`reason`）とメッセージ（`message`）を見て、失敗していないことを確かめる。失敗していなければ、少し待って `terraform apply -refresh-only` で状態を読み直し、出力を見直す（`resourceRecords` も describe で見られる）。
   - Cloudflare を使うなら、プロキシを無効にした「DNS のみ」で登録する。プロキシを有効にすると、証明書の発行に失敗することがある。公式は、CDN が検証のリクエストを横取りすることがあるとして、Cloudflare では SSL/TLS の「Edge Certificates」の「Always Use HTTPS」を切るように書いている。
   - CAA レコードを使っているドメインは、`pki.goog` と `letsencrypt.org` の両方を許可する。
6. 証明書の発行を待つ。通常は約 15 分、最大 24 時間かかる（公式の説明）。発行されたら、新しいドメインで `/api/health` が 200 を返すことを確かめる。

   ```sh
   curl -sS -o /dev/null -w '%{http_code}\n' https://<CUSTOM_DOMAIN>/api/health
   ```

   `app_origin` を直すまでは、「apply の後の確認」の 2・3・5 の転送先や `og:url` は、元の `app_origin` のままになる。ここで見るのは `/api/health` だけでよい。
7. OAuth クライアントの承認済みのリダイレクト URI に、`https://<CUSTOM_DOMAIN>/auth/callback` を足す。元のリダイレクト URI は残す（戻すときに使う）。Google の説明では、変更が効くまでに 5 分から数時間かかる。効くまで、手順 8 に進まない。
8. `terraform.tfvars` の `app_origin` を `https://<CUSTOM_DOMAIN>` に直す。`terraform plan` で、リソースの差分が Cloud Run サービスの環境変数 `APP_ORIGIN` だけであること（出力 `oauth_redirect_uri` の変更も出る）を確かめてから、適用する。反映の前に切り替えると、ログインが `redirect_uri_mismatch` で失敗することがある。失敗したら、待ってからやり直すか、`app_origin` を戻して適用する。

   ```sh
   terraform plan
   terraform apply
   ```

9. 「apply の後の確認」を、`BASE_URL=https://<CUSTOM_DOMAIN>` で行う。

戻し方：

- `app_origin` を元の値に戻して `terraform apply` する。元のリダイレクト URI を残しているので、管理画面のログインは、そのまま通る。
- 割り当てそのものは、残しておいてよい。外すときは、`custom_domain` の行を消して（または `null` にして）`terraform plan` し、割り当ての削除 1 件だけであることを確かめてから適用する。そのあと、DNS に登録したレコードも消す。

`plan` で、書いていない注釈（annotations）の差分が出たときは、適用せずに内容を確かめる。この資源の注釈は、設定に書いたものだけを Terraform が管理する作りなので、書かなければ差分は出ない見込み（手元では確かめていない）。

## 監視アラート

サイトの停止と、チャットの 1 日の上限超えを、メールで知らせる。`monitoring.tf` が、変数 `alert_email` を書いたときだけ作る（未設定なら作らない）。サイトの停止の監視（稼働時間チェックとアラート）は、`custom_domain` も書いているときだけ作る。設定の手順（`plan` が追加 5 件・変更 0 件・削除 0 件で、適用後の `plan` に差分がないこと）と、鳴ることの確かめ方（サイトの停止の発生と復旧のメール、チャットの上限超えのメール）は、実行して確かめた。「戻し方」は、実行して確かめていない。

見ているもの：

- サイトの停止：独自ドメインの `/api/health` を、5 分おきに 3 拠点から確認する。2 拠点以上の失敗が 10 分続くと通知し、復旧したときにも通知する。停止から通知まで、約 12〜17 分。
- チャットの 1 日の上限超え：全体の 1 日の上限を超えた質問が来たときのログに反応する。通知は 1 時間に 1 通まで。1 人あたりの上限は対象外。

先に知っておくこと。

- Firestore・AI・管理画面だけの故障では鳴らない（`/api/health` は、これらに触れない）。
- ウォームアップの Cloud Scheduler（`scheduler.tf`）は残る。`run.app` の URL を叩いてインスタンスを温める役割で、通知はしない。
- チャットの全体の上限を 0 にして止める運用をすると、質問が来るたびに上限超えのアラートが鳴る（通知は 1 時間に 1 通まで）。
- 通知先がグループのメールアドレスの場合は、`alerting-noreply@google.com` からの受信を許可する。
- メールの通知先に、確認の手続きは要らなかった（作ってすぐに届いた）。
- 模擬のログ（「鳴ることの確かめ方」）で開いたアラートは、1 日たつと自動で閉じる。

手順：

1. 独自ドメインの動作確認（「独自ドメインの割り当て」）が済んでから、`terraform.tfvars` に `alert_email` を書く。

   ```hcl
   alert_email = "<ALERT_EMAIL>"
   ```

2. `terraform plan` で、追加 5 件・変更 0 件・削除 0 件であることと、Cloud Run のサービスに差分がないことを確かめる。追加の内訳は、`monitoring.googleapis.com` の有効化、通知先（`google_monitoring_notification_channel.email`）、稼働時間チェック（`google_monitoring_uptime_check_config.site`）、アラート 2 つ（`google_monitoring_alert_policy.site_down` と `google_monitoring_alert_policy.chat_daily_limit`）。`monitoring.googleapis.com` の有効化がすでに Terraform の状態にある場合（この構成で初回の手順から進めた場合など）は、追加は 4 件になる。

   ```sh
   terraform plan
   ```

3. 適用する。API の有効化の直後に失敗したときは、数分待ってもう一度実行する。

   ```sh
   terraform apply
   ```

4. もう一度 `terraform plan` して、差分がないことを確かめる。

鳴ることの確かめ方：

- サイトの停止
  1. `monitoring.tf` の `google_monitoring_uptime_check_config.site` で、期待する文字列（`content_matchers`）を存在しない値に書き換える（確認のためだけの変更。コミットしない）。`terraform plan` で、稼働時間チェックが作り直しではなく、その場での更新（`update in-place`）であることを確かめてから、`terraform apply` する。作り直しと出たら、適用しない。試験のあいだは、本物の停止を検知できない。
  2. メールが届くことを確かめる。実際に試したときは、失敗が始まってから約 11 分で届いた。適用の直後の 1 巡は、変更が行き渡る前で成功することがあり、その場合は、適用からメールまでが長くなる（実際に試したときは、適用から約 16 分だった）。
  3. 元の値に戻して `terraform apply` し、復旧のメールが届くことも確かめる。実際に試したときは、稼働時間チェックが成功に戻ってから約 1〜2 分で届いた。
- チャットの 1 日の上限超え
  1. Google Cloud コンソールの Logs Explorer で、次のフィルタ（`google_monitoring_alert_policy.chat_daily_limit` の条件と同じ）を実行し、構文のエラーにならないことを確かめる。

     ```text
     resource.type="cloud_run_revision"
     resource.labels.service_name="kokodoko"
     jsonPayload.event="chat.rate_limited"
     jsonPayload.scope="global_daily"
     ```

  2. 模擬のログを 1 件書く。`location` は既定のリージョンで、`region` を変えている場合はその値にする。`revision_name` は試験用の名前でよい。

     ```sh
     gcloud logging write kokodoko-alert-test \
       '{"event":"chat.rate_limited","scope":"global_daily"}' \
       --project=<PROJECT_ID> \
       --payload-type=json \
       --monitored-resource-type=cloud_run_revision \
       --monitored-resource-labels=project_id=<PROJECT_ID>,service_name=kokodoko,revision_name=kokodoko-alert-test,location=asia-northeast1,configuration_name=kokodoko
     ```

  3. メールが届くことを確かめる。実際に試したときは、ログを書いてから約 2 分で届いた。

戻し方：

- `terraform.tfvars` の `alert_email` の行を消して `terraform plan` し、削除 4 件（`google_monitoring_notification_channel.email`、`google_monitoring_uptime_check_config.site`、`google_monitoring_alert_policy.site_down`、`google_monitoring_alert_policy.chat_daily_limit`）だけであることを確かめてから適用する。`monitoring.googleapis.com` は有効のまま残る。

費用：

- 稼働時間チェックは、月 100 万回の実行まで無料（5 分間隔・3 拠点で月約 2 万 7 千回）。
- 東京からの下り通信が、ごくわずかに増える。
- サイトの停止のアラートは、課金の対象外。
- チャットの上限超えのアラート（ログに一致したら通知するアラート）は、Google Cloud のアラートの課金が始まると（早くて 2027-09-01）、月 $0.35 の対象になる。開始の 90 日前と 30 日前に通知が来るので、そのとき続けるかを決める。

## GitHub Actions の設定

デプロイを GitHub Actions で行う場合の設定。手元からデプロイするなら、この節は読み飛ばしてよい。

このリポジトリには、デプロイのワークフローを置いていない。Terraform が作るのは、GitHub Actions から鍵なしで認証するための受け口（Workload Identity 連携とデプロイ用サービスアカウント）だけ。GitHub Actions でデプロイするには、自分でワークフローを用意し、`github_repository` で指定したリポジトリ（このリポジトリ、またはデプロイに使うリポジトリ）の `main` ブランチで実行する。

ワークフローが認証と接続先に使う値を、そのリポジトリの variables に 3 つ登録する（名前は例。自分のワークフローに合わせて決める）。Workload Identity 連携で認証するため鍵は無く、secrets は不要。3 つとも秘密の値ではない。

| variables の名前（例） | 値 |
| --- | --- |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | `terraform output` の `workload_identity_provider` |
| `GCP_DEPLOYER_SERVICE_ACCOUNT` | `terraform output` の `deployer_service_account_email` |
| `GCP_DEPLOY_PROJECT_ID` | GCP のプロジェクト ID（`project_id` と同じ） |

登録の例。

```sh
gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER --repo <GITHUB_OWNER>/<GITHUB_REPOSITORY> --body "<workload_identity_provider の値>"
gh variable set GCP_DEPLOYER_SERVICE_ACCOUNT --repo <GITHUB_OWNER>/<GITHUB_REPOSITORY> --body "<deployer_service_account_email の値>"
gh variable set GCP_DEPLOY_PROJECT_ID --repo <GITHUB_OWNER>/<GITHUB_REPOSITORY> --body "<PROJECT_ID>"
```

デプロイを受け付けるのは `main` ブランチからの実行だけ（初回の手順の「変数ファイルを作る」を参照）。リポジトリは名前に加えて数値 ID（`github_repository_id`）でも確かめるため、同じ名前で作り直したリポジトリや、名前を付け替えて元の名前を引き継いだ別のリポジトリからはデプロイできない。

`github_repository`・`github_repository_owner_id`・`github_repository_id` は、ワークフローを実行するリポジトリ（デプロイ元）のもの。公開用のリポジトリと別のリポジトリからデプロイするときは、公開用の番号を入れない。

適用の直後に、デプロイ元のリポジトリで、ワークフローを `main` ブランチから 1 回動かし（手動で動かせる設定にしておく）、Google Cloud への認証の段（`google-github-actions/auth`）が通ることを確かめる。ここが拒否されたら、3 つの値の誤りを疑う。番号の誤りで止まるのは、Cloud Run に触れる前の認証の段で、動いているサービスは止まらない。直すには、`gh api repos/<所有者>/<デプロイ元のリポジトリ名> --jq .id` で番号を確かめ直し、`terraform.tfvars` の値を直して `terraform apply` し、もう一度動かす。

## 運用上の注意

- イメージの削除: Artifact Registry は、タグが `live` または `previous` で始まる版を残し、それ以外の版（デプロイに失敗した版、古い版、コミット ID のタグだけの版）を作成から 1 日を過ぎると削除する（反映には 1 日ほどかかる）。保管量を無料枠（0.5GB）の内に収めるための設定。
  - 残すのは「稼働中」と「一つ前」の 2 回分だけ。デプロイの最後に、切り替えに成功した後、稼働中のイメージへ `live`、その前に稼働していたイメージへ `previous` を付け替える（手元からの手順は「初回のデプロイ（手元から）」。ワークフローを使う場合は、ワークフローがこの付け替えを行う）。
  - 前方一致なので、`live` や `previous` で始まる別のタグを付けた版も残る。コミット ID のタグ（16 進の 7 桁）は当たらない。
  - 保持される一覧（image index）が参照する子は削除されない。
- すでに稼働しているイメージがある環境へ、この設定を初めて適用する前（新しく立てる環境では要らない）に、稼働中のイメージへ `live` を付け、付いたことを確かめる。`live` の付いていないイメージで稼働している状態で適用すると、稼働中のイメージが削除の対象になる。
  1. 稼働中のイメージを調べる。出力される `<リポジトリ>/<イメージ名>@sha256:<ダイジェスト>` の形の値（`<リポジトリ>` は `<リージョン>-docker.pkg.dev/<PROJECT_ID>/<リポジトリ名>`）を、そのまま次の手順の 1 つ目の引数に使う。

     ```sh
     gcloud run services describe <サービス名> --region <リージョン> --project <PROJECT_ID> --format="value(spec.template.spec.containers[0].image)"
     ```

  2. そのイメージへ `live` を付ける。1 つ目の引数は、イメージの参照の書き方が 2 通りある。手順 1 の出力がダイジェスト付きなら前者、タグだけなら後者を使う。`@` の後ろにタグを入れると正しい参照にならず、付与に失敗する。

     ```sh
     # ダイジェストで指す場合
     gcloud artifacts docker tags add <リポジトリ>/<イメージ名>@sha256:<ダイジェスト> <リポジトリ>/<イメージ名>:live
     # タグで指す場合
     gcloud artifacts docker tags add <リポジトリ>/<イメージ名>:<タグ> <リポジトリ>/<イメージ名>:live
     ```

  3. `live` が付いたことを確かめる。一覧に `live` が出て、稼働中のイメージを指していることを見てから `terraform apply` する。

     ```sh
     gcloud artifacts tags list --package <イメージ名> --repository <リポジトリ名> --location <リージョン>
     ```

- 初回のデプロイでは、付け替える `live` がまだ無いので、`live` だけを付ける。`previous` は、2 回目のデプロイから付く。
- 手元でビルドして push したイメージは、Cloud Run のリビジョンが指すダイジェストと、サービスの表示や Artifact Registry のタグ一覧が示すダイジェストが違って見える。前者は amd64 用イメージの実体、後者はマニフェストリスト（複数の実行環境向けイメージをまとめた目次）のダイジェストであり、異常ではない。
- 手元から手動でデプロイした場合は、`live` と `previous` の付け替えも手で行う。順番は、先に稼働中のイメージへ `live` を付け、その後に、それまで `live` だったイメージへ `previous` を付ける。先に `live` を付けるのは、途中で止まっても稼働中のイメージが必ず保持されるようにするため。忘れると、そのイメージは 1 日後に削除の対象になる。
- トラフィックを手で前のリビジョンへ戻した場合も、同じ付け替えが要る。戻した先のイメージへ `live`、それまで `live` だったイメージへ `previous` を付ける。付け替えないと、次のデプロイで、実際に直前まで稼働していた版が保持の対象から外れる。
- デプロイが失敗した直後は `terraform apply` しない。確認が失敗した直後の Cloud Run は直前のリビジョンに固定されたままで、その状態で apply すると、失敗したイメージで新しいリビジョンが作られ、トラフィックも流れない。直した版のデプロイを先に済ませてから apply する。トラフィックの切り替えはデプロイ（手元の手順、またはワークフロー）が行い、Terraform は追わない。
- デプロイの実行中は、`terraform apply` や手作業でのサービスの更新をしない。デプロイは、新しいリビジョンを確かめてから、最新の Ready なリビジョンへの追従に戻す形で切り替える。切り替えの直前に別の操作で新しいリビジョンが作られると、確かめていないリビジョンへ本番のトラフィックが向く。ワークフローを使う場合、ワークフローは切り替えの前後にサービスを読み直して食い違いを検出するが、検出した時点では既に切り替わっている場合がある。ワークフロー同士の同時実行は直列化されているが、Terraform や手作業の更新はその対象外。

## 撤去

この節は、`.tf` の記述と公式文書から書いたもので、手元では実行して確かめていない。

`terraform destroy` は取り消せない。Firestore のデータ、Artifact Registry のイメージ、バケット内のファイルは、消えると戻せない。必要なものは先にほかへ控える。

削除を止めている資源が 2 つある。`destroy` の前に、保護を外して適用する。

- Cloud Run のサービス（`cloud_run.tf`）：`deletion_protection = true`。`true` のままだと、削除を含む `apply` / `destroy` が失敗する。
- Firestore のデータベース（`firestore.tf`）：`deletion_policy = "PREVENT"` と `delete_protection_state = "DELETE_PROTECTION_ENABLED"` の両方で止めている。`destroy` するには `deletion_policy` を `DELETE` にする必要があり、データベース側の削除保護も無効にする必要がある。

あわせて、ファイル置き場のバケット（`storage.tf`）は `force_destroy = false` なので、中身が残っていると `destroy` で消えない。手順 3 で先に空にする。

手順：

1. 次のように書き換える（撤去のためだけの変更。コミットしない）。
   - `cloud_run.tf`：`deletion_protection = false`
   - `firestore.tf`：`deletion_policy = "DELETE"`、`delete_protection_state = "DELETE_PROTECTION_DISABLED"`
2. 保護の変更を適用する。`plan` で、この 2 つの資源の保護の項目だけが変わることを確かめる。

   ```sh
   terraform plan
   terraform apply
   ```

3. バケット `<PROJECT_ID>-assets` を空にする。バケットは版管理を使っていない（`storage.tf`）ので、オブジェクトを消せばよい。`gcloud storage rm --recursive gs://<PROJECT_ID>-assets` は、バケットごと消すので使わない（この後の `destroy` が消す）。

   ```sh
   gcloud storage rm "gs://<PROJECT_ID>-assets/**"
   gcloud storage ls gs://<PROJECT_ID>-assets   # 何も出ないこと
   ```

4. 消すものを確かめて、`destroy` する。

   ```sh
   terraform plan -destroy
   terraform destroy
   ```

`destroy` で、次のことが起きる。

- API の有効化は、`destroy` でも無効にしない（`apis.tf`）。
- Artifact Registry のリポジトリは、中のイメージごと消える。
- Firestore のデータベース ID `(default)` は、削除の後、約 5 分は再利用できない。
- Workload Identity のプール `github-actions` は、削除しても 30 日間は取り消せる（undelete）状態で残り、その間は同じ名前で作り直せない。同じ構成をすぐ作り直すときは、削除済みのプールを元に戻すか、30 日待つ。
- Secret Manager のシークレット（入れ物）は Terraform の資源なので、`destroy` の対象になる。`destroy` の後、`gcloud secrets list --project=<PROJECT_ID>` で消えたことを確かめる。

Terraform の外にあるもの（`destroy` では消えない。手で消す）：

- 状態ファイル用のバケット `<STATE_BUCKET>`：手で作ったもの（初回の手順 4）。状態を失うと Terraform から資源を消せなくなるので、`destroy` が終わってから、不要なら消す。版管理が有効なので、`--recursive` で全部の版ごと消す。

  ```sh
  gcloud storage rm --recursive gs://<STATE_BUCKET>
  ```

- OAuth クライアント：Google Cloud コンソールの「Google Auth Platform」のクライアントの一覧から削除する。同意画面の設定は、プロジェクトに残る。
- シークレットの値の控え：手元に控えた OAuth クライアントシークレットなどがあれば、消す。
- GitHub Actions の variables（登録した場合）：リポジトリの設定から消す。
- Terraform で作っていないもの：独自ドメインの DNS レコード、Search Console の所有確認、OAuth クライアントに足したリダイレクト URI は、手で足したものなので `destroy` の対象に入らない。DNS レコードは不要なら消す（割り当て自体は `custom_domain` を書いていれば `destroy` で消える）。
