# Ignore BuildKit attestations (unknown/unknown). Require exactly one Linux image per CPU.
[.manifests[].platform | select(.os == "linux") | .architecture] | sort == ["amd64", "arm64"]
