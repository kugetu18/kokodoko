variable "project_id" {
  description = "リソースを作る GCP プロジェクトの ID。"
  type        = string
}

variable "region" {
  description = "Cloud Run・Artifact Registry・Firestore・バケット・Cloud Scheduler を置くリージョン。"
  type        = string
  default     = "asia-northeast1"
}

variable "github_repository" {
  description = "デプロイを許可する GitHub リポジトリ。`<所有者>/<リポジトリ名>` の形で書く。"
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "github_repository は `<所有者>/<リポジトリ名>` の形で指定してください。"
  }
}

variable "github_repository_owner_id" {
  description = "github_repository の所有者（ユーザーまたは組織）の数値 ID。名前を付け替えても変わらない。"
  type        = string

  validation {
    condition     = can(regex("^[0-9]+$", var.github_repository_owner_id))
    error_message = "github_repository_owner_id は数字だけで指定してください。"
  }
}

variable "github_repository_id" {
  description = "github_repository の数値 ID。デプロイのワークフローを動かすリポジトリ（デプロイ元）の値を入れる。ほかのリポジトリ（たとえば公開用の写し）の値を入れると、デプロイが認証の段で止まる。リポジトリ名を付け替えても変わらず、同じ名前で作り直したリポジトリとは別の値になる。"
  type        = string

  validation {
    condition     = can(regex("^[0-9]+$", var.github_repository_id))
    error_message = "github_repository_id は数字だけで指定してください。"
  }
}

variable "llm_model" {
  description = "回答生成に使う Gemini のモデル ID（Cloud Run の LLM_MODEL に入る）。"
  type        = string
  default     = "gemini-3.5-flash-lite"
}

variable "llm_price_input_per_m_usd" {
  description = "回答生成モデルの入力の単価（100 万トークンあたりの米ドル。Cloud Run の LLM_PRICE_INPUT_PER_M_USD に入る）。管理画面の費用の見積もりの表示にだけ使い、請求には影響しない。モデルを変えたら単価も一緒に見直す。"
  type        = number
  default     = 0.30
}

variable "llm_price_output_per_m_usd" {
  description = "回答生成モデルの出力の単価（100 万トークンあたりの米ドル。Cloud Run の LLM_PRICE_OUTPUT_PER_M_USD に入る）。管理画面の費用の見積もりの表示にだけ使い、請求には影響しない。モデルを変えたら単価も一緒に見直す。"
  type        = number
  default     = 2.50
}

variable "llm_price_cached_input_per_m_usd" {
  description = "回答生成モデルのキャッシュから読んだ入力の単価（100 万トークンあたりの米ドル。Cloud Run の LLM_PRICE_CACHED_INPUT_PER_M_USD に入る）。管理画面の費用の見積もりの表示にだけ使い、請求には影響しない。モデルを変えたら単価も一緒に見直す。"
  type        = number
  default     = 0.03
}

variable "llm_price_cache_write_per_m_usd" {
  description = "回答生成モデルのキャッシュを作るときの入力の単価（100 万トークンあたりの米ドル。Cloud Run の LLM_PRICE_CACHE_WRITE_PER_M_USD に入る）。通常の入力と同じ単価。管理画面の費用の見積もりの表示にだけ使い、請求には影響しない。モデルを変えたら単価も一緒に見直す。"
  type        = number
  default     = 0.30
}

variable "cost_estimate_usd_jpy" {
  description = "費用の見積もりに使う為替（1 米ドルあたりの円。Cloud Run の COST_ESTIMATE_USD_JPY に入る）。管理画面の費用の見積もりの表示にだけ使い、請求には影響しない。為替は目安なので、大きく動いたときに見直す。"
  type        = number
  default     = 160
}

variable "embedding_model" {
  description = "ナレッジ検索の埋め込みに使うモデル ID（Cloud Run の EMBEDDING_MODEL に入る）。"
  type        = string
  default     = "gemini-embedding-001"
}

variable "app_origin" {
  description = "アプリの公開オリジン（Cloud Run の APP_ORIGIN に入る）。`https://` で始め、末尾のスラッシュとパスは付けない。Google ログインのリダイレクト先の組み立てに使う。"
  type        = string

  validation {
    condition     = can(regex("^https://[^/?#\\s]+$", var.app_origin))
    error_message = "app_origin は `https://<ホスト名>` の形で指定してください（末尾のスラッシュとパスは付けない）。"
  }
}

variable "admin_oauth_client_id" {
  description = "管理画面の Google ログインに使う OAuth クライアント ID（Cloud Run の ADMIN_OAUTH_CLIENT_ID に入る）。クライアントは Google Cloud コンソールで手作りする。"
  type        = string

  validation {
    condition     = can(regex("^\\S+\\.apps\\.googleusercontent\\.com$", var.admin_oauth_client_id))
    error_message = "admin_oauth_client_id は `.apps.googleusercontent.com` で終わる値を指定してください。"
  }
}

variable "admin_allowed_emails" {
  description = "管理画面へのログインを許可する Google アカウントのメールアドレス（Cloud Run の ADMIN_ALLOWED_EMAILS にカンマ区切りで入る）。"
  type        = list(string)

  validation {
    condition     = length(var.admin_allowed_emails) >= 1
    error_message = "admin_allowed_emails には 1 件以上のメールアドレスを指定してください。"
  }

  validation {
    condition     = alltrue([for email in var.admin_allowed_emails : can(regex("^[^@\\s,]+@[^@\\s,]+\\.[^@\\s,]+$", email))])
    error_message = "admin_allowed_emails の各要素はメールアドレスの形で指定してください（カンマと空白は使えません）。"
  }
}

variable "custom_domain" {
  description = "Cloud Run のサービスに割り当てる独自ドメイン（例: `app.example.com`）。null なら割り当てを作らない。`https://`・パス・末尾のドット・空白・大文字は付けない。親ドメインの所有を、apply を実行する Google アカウントで Search Console に確認済みであること。割り当てを作るだけでは `app_origin` は変わらない。"
  type        = string
  default     = null
  nullable    = true

  validation {
    condition     = var.custom_domain == null ? true : can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$", var.custom_domain))
    error_message = "custom_domain は `app.example.com` の形のホスト名で指定してください（`https://`・パス・ポート・末尾のドット・空白・大文字は使えません。ドットで区切った 2 つ以上の名前が要ります）。"
  }

  validation {
    condition     = var.custom_domain == null ? true : length(var.custom_domain) <= 64
    error_message = "custom_domain は 64 文字以内で指定してください（Cloud Run のドメインマッピングの上限）。"
  }
}

variable "alert_email" {
  description = "監視アラートの通知先のメールアドレス。null なら監視を作らない。"
  type        = string
  default     = null
  nullable    = true

  validation {
    condition     = var.alert_email == null ? true : can(regex("^[^@\\s,]+@[^@\\s,]+\\.[^@\\s,]+$", var.alert_email))
    error_message = "alert_email はメールアドレスの形で指定してください（カンマと空白は使えません）。"
  }
}
