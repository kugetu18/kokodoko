# アプリのコンテナイメージの置き場所。GitHub Actions がビルドして push し、Cloud Run がここから取得する。
resource "google_artifact_registry_repository" "app" {
  location      = var.region
  repository_id = "kokodoko"
  format        = "DOCKER"
  description   = "kokodoko のコンテナイメージ"

  # true だと削除ポリシーが試行だけになり実際には消さないため、false を明示して削除を有効にする。
  cleanup_policy_dry_run = false

  # 作成から 1 日を過ぎたイメージを、タグの有無を問わず消す（反映には 1 日ほどかかる）。
  # 消えるのは、下の keep に当たらない版（デプロイに失敗した版、古い版、コミット ID のタグだけの版）。
  # 保管量を無料枠（0.5GB）の内に収めるための設定。
  # 保持条件と削除条件の両方に当たる版は保持される。保持される一覧（image index）が参照する子は削除されない。
  cleanup_policies {
    id     = "delete-older-than-1d"
    action = "DELETE"
    condition {
      tag_state  = "ANY"
      older_than = "86400s"
    }
  }

  # 残すのは「稼働中」と「一つ前」の 2 回分だけ。
  # デプロイ側が、切り替えに成功した後に、稼働中のイメージへ live、その前に稼働していたイメージへ previous を付け替える。
  # tag_prefixes は前方一致なので、live や previous で始まる別のタグを付けた版も残る。
  # コミット ID のタグ（16 進の 7 桁）はこれらの語で始まらないので当たらない。
  # tag_prefixes を使うには tag_state = "TAGGED" が必要。
  # 注意: live の付いていないイメージで稼働している状態でこの設定を適用すると、稼働中のイメージが削除の対象になる。
  # 適用の前に、稼働中のイメージへ live を付ける。
  cleanup_policies {
    id     = "keep-live-and-previous"
    action = "KEEP"
    condition {
      tag_state    = "TAGGED"
      tag_prefixes = ["live", "previous"]
    }
  }

  depends_on = [google_project_service.this]
}
