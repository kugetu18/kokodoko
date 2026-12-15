locals {
  # Cloud Run のサービス名。アプリはこの名前でログを絞り込むため、LOG_SERVICE_NAME にも同じ値を渡す。
  service_name = "kokodoko"

  # アプリに渡す環境変数。値が環境ごとに決まるものだけを書き、アプリの既定値で足りるものは書かない。
  # 足すときはこの map に 1 行追加する（秘密の値はここに書かず、下の app_secret_env にシークレット参照として足す）。
  app_env = {
    # 接続先のプロジェクトとバケット
    FIRESTORE_PROJECT_ID = var.project_id
    GCS_BUCKET           = google_storage_bucket.assets.name
    LOG_GCP_PROJECT_ID   = var.project_id
    LOG_SERVICE_NAME     = local.service_name

    # Gemini（回答生成と埋め込み）。モデルのエンドポイントはリージョンでなく global を使う。
    GEMINI_PROJECT_ID = var.project_id
    GEMINI_LOCATION   = "global"
    LLM_MODEL         = var.llm_model

    # 管理画面の費用の見積もりの表示にだけ使う単価（100 万トークンあたりの米ドル）と為替。請求には影響しない。
    # 単価はモデルごとに違うため、llm_model を変えたら一緒に見直す。環境変数の値は文字列なので tostring で渡す。
    LLM_PRICE_INPUT_PER_M_USD        = tostring(var.llm_price_input_per_m_usd)
    LLM_PRICE_OUTPUT_PER_M_USD       = tostring(var.llm_price_output_per_m_usd)
    LLM_PRICE_CACHED_INPUT_PER_M_USD = tostring(var.llm_price_cached_input_per_m_usd)
    LLM_PRICE_CACHE_WRITE_PER_M_USD  = tostring(var.llm_price_cache_write_per_m_usd)
    COST_ESTIMATE_USD_JPY            = tostring(var.cost_estimate_usd_jpy)

    # ナレッジ検索は全文検索と埋め込みの併用。併用時は埋め込みの実装とモデルが必須になる。
    KNOWLEDGE_SEARCH   = "hybrid"
    EMBEDDING_PROVIDER = "gemini"
    EMBEDDING_MODEL    = var.embedding_model

    # 管理画面の Google ログイン。許可するメールアドレスはカンマ区切りで渡す。
    # APP_ORIGIN は Cloud Run サービス自身の uri を参照すると循環するため、変数から渡す。
    ADMIN_OAUTH_CLIENT_ID = var.admin_oauth_client_id
    ADMIN_ALLOWED_EMAILS  = join(",", var.admin_allowed_emails)
    APP_ORIGIN            = var.app_origin
  }

  # Secret Manager の最新版を読み込むシークレット参照の環境変数。値は Terraform では扱わず、手で登録する。
  # 版が 1 つも無いシークレットを参照するとリビジョンが起動できないため、値の登録を済ませてから適用する。
  app_secret_env = {
    ADMIN_OAUTH_CLIENT_SECRET = google_secret_manager_secret.admin_oauth_client_secret.secret_id
    ADMIN_SESSION_SECRET      = google_secret_manager_secret.admin_session_secret.secret_id
  }
}

resource "google_cloud_run_v2_service" "app" {
  name     = local.service_name
  location = var.region
  ingress  = "INGRESS_TRAFFIC_ALL"

  # 公開サイトが消えないよう、Terraform からの削除を止める。消すときは false にして apply してから destroy する。
  deletion_protection = true

  template {
    service_account                  = google_service_account.runtime.email
    max_instance_request_concurrency = 80
    timeout                          = "60s"

    # アクセスが無いときは 0 台まで落とし、上限は 1 台にする。
    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    containers {
      # 初回作成用の仮イメージ。以降はデプロイ側が Artifact Registry のイメージに差し替える。
      image = "us-docker.pkg.dev/cloudrun/container/hello"

      # PORT は Cloud Run が予約している名前のため env には書かず、ここでポートを指定する。
      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
        # 要求を処理していない間は CPU を割り当てない。
        cpu_idle = true
      }

      dynamic "env" {
        for_each = local.app_env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.app_secret_env
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }
    }
  }

  # traffic ブロックは意図して書いていない。書かなければ、外で行われたトラフィックの変更を Terraform は差分として扱わない。
  # トラフィックの切り替えはデプロイ側が行う。デプロイは新しいリビジョンをトラフィックなしで作り、
  # 確認が通ったら最新リビジョンへの追従に戻す。
  # デプロイの確認が失敗した直後は、直前のリビジョンに固定されたままになる。
  # その状態で apply すると、失敗したイメージで新しいリビジョンが作られ、トラフィックも流れない。
  # そのため、直した版のデプロイを先に済ませてから apply する。
  lifecycle {
    # イメージはデプロイのたびに変わるため Terraform では追わない。
    # client / client_version は gcloud でデプロイすると書き換わるため、差分として扱わない。
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]
  }

  depends_on = [
    google_project_service.this,
    google_project_iam_member.runtime,
    google_storage_bucket_iam_member.runtime_assets,
    google_secret_manager_secret_iam_member.admin_oauth_client_secret_runtime,
    google_secret_manager_secret_iam_member.admin_session_secret_runtime,
  ]
}

# 公開サイトのため、認証なしで誰でも呼び出せるようにする。
# 管理画面などの保護はアプリ側で行う。
resource "google_cloud_run_v2_service_iam_member" "public_invoker" {
  name     = google_cloud_run_v2_service.app.name
  location = google_cloud_run_v2_service.app.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}
