# 独自ドメインを Cloud Run のサービスに割り当てる。custom_domain が null のときは作らない。
# 割り当てが作る DNS レコードは、apply の後に出力 custom_domain_dns_records で分かる。DNS への登録は手で行う。
# 作成の apply は、証明書の発行や DNS の反映を待たずに返る（証明書の発行待ちは、そのまま成功として扱われる）。
#
# ドメインマッピングは Cloud Run のプレビュー機能で、対応リージョンが限られる。
# 公式は遅延の問題があるとして、本番には勧めていない。
resource "google_cloud_run_domain_mapping" "custom" {
  count = var.custom_domain == null ? 0 : 1

  name     = var.custom_domain
  location = google_cloud_run_v2_service.app.location

  # namespace は、プロジェクトの ID（またはプロジェクト番号）でなければならない。
  # 読み戻した値はプロバイダーのプロジェクトになるため、同じ値を渡して再作成の差分を避ける。
  metadata {
    namespace = var.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.app.name
  }

  # 注釈（annotations）は書かない。書かなければ Terraform は Cloud Run 側が足す注釈を追わないため、
  # 再実行のたびの差分は出ない。注釈を書くと、Cloud Run 側が足したものとの差分が出て、この割り当てが作り直しになりうる。
}
