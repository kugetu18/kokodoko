# 地図画像やナレッジのファイルの置き場所。
# 配信はアプリ経由で行うため、バケット自体は非公開にし、権限はバケット単位の IAM だけで管理する。
resource "google_storage_bucket" "assets" {
  name     = "${var.project_id}-assets"
  location = var.region

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # 中身が残っているバケットは destroy で消さない。
  force_destroy = false

  depends_on = [google_project_service.this]
}
