#!/usr/bin/env bash
set -euo pipefail
docker run --rm -i \
  -v "$(cd "$(dirname "$0")" && pwd)/infra:/infra" -w /infra \
  -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e TF_IN_AUTOMATION=1 -e TF_CLI_ARGS="-no-color" \
  hashicorp/terraform:1.13.3 "$@"
