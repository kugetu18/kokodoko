terraform {
  required_version = ">= 1.14.0, < 2.0.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }

  # 状態ファイルは GCS に置く。バケット名は環境ごとに違うため、
  # ここには書かず `terraform init -backend-config="bucket=..."` で渡す。
  backend "gcs" {
    prefix = "kokodoko"
  }
}
