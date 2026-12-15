# GitHub Actions からのデプロイ。
# GitHub が発行する OIDC トークンを Workload Identity 連携で受け、デプロイ用サービスアカウントになりすます。
# サービスアカウントの鍵は作らない（漏れても失効しない長期の鍵を持たないため）。

resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github-actions"
  display_name              = "GitHub Actions"

  depends_on = [google_project_service.this]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub"

  attribute_mapping = {
    "google.subject"                = "assertion.sub"
    "attribute.repository"          = "assertion.repository"
    "attribute.repository_id"       = "assertion.repository_id"
    "attribute.repository_owner_id" = "assertion.repository_owner_id"
    "attribute.ref"                 = "assertion.ref"
  }

  # GitHub の OIDC は誰のリポジトリにも同じ発行元からトークンを出すため、次の 4 つをすべて満たすトークンだけを受け付ける。
  # - リポジトリ名が一致する
  # - 所有者 ID が一致する（名前は付け替えられるので、変わらない所有者 ID でも確かめる）
  # - ref が main ブランチである（main 以外からはデプロイさせない）
  # - リポジトリ ID が一致する（リポジトリ名は付け替えや作り直しで別のリポジトリに移りうるので、変わらないリポジトリ ID でも確かめる）
  attribute_condition = join(" && ", [
    "assertion.repository == \"${var.github_repository}\"",
    "assertion.repository_owner_id == \"${var.github_repository_owner_id}\"",
    "assertion.ref == \"refs/heads/main\"",
    "assertion.repository_id == \"${var.github_repository_id}\"",
  ])

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "deployer" {
  account_id   = "kokodoko-deployer"
  display_name = "kokodoko GitHub Actions デプロイ用"

  depends_on = [google_project_service.this]
}

# 指定したリポジトリのワークフローだけが、デプロイ用サービスアカウントになりすませる。
# 付与はリポジトリ名で行い、リポジトリ ID はプロバイダーの条件で確かめる。条件（リポジトリ ID を含む）を満たさないトークンは、
# この付与の判定より前のトークン交換の段で拒否されるので、付与の側を変えずに絞れ、付与の付け替えの間にデプロイの認証が切れることもない。
resource "google_service_account_iam_member" "deployer_wif" {
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

# イメージの push 先はこのリポジトリだけなので、リポジトリ単位で付ける。
resource "google_artifact_registry_repository_iam_member" "deployer_writer" {
  location   = google_artifact_registry_repository.app.location
  repository = google_artifact_registry_repository.app.name
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deployer.member
}

# 更新するのはこのサービスだけなので、サービス単位で付ける（IAM の変更権限は含まない役割）。
resource "google_cloud_run_v2_service_iam_member" "deployer_developer" {
  name     = google_cloud_run_v2_service.app.name
  location = google_cloud_run_v2_service.app.location
  role     = "roles/run.developer"
  member   = google_service_account.deployer.member
}

# 新しいリビジョンを実行用サービスアカウントで動かすには、そのアカウントを使う権限が要る。
# プロジェクト内の他のサービスアカウントは使えないよう、実行用アカウント単位で付ける。
resource "google_service_account_iam_member" "deployer_act_as_runtime" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}
