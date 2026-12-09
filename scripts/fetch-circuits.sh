#!/usr/bin/env bash
# ABOUTME: Fetches the pinned armada-circuits release artifacts (WASM/ZKEY/VKEY) and installs
# ABOUTME: them where lib/sdk/armada-artifacts.ts expects them (<repo-parent>/armada-circuits/build/ by default).
set -euo pipefail

# The trusted setup is non-reproducible: the release asset IS the canonical artifact
# set. Every consumer (local dev, CI, deployments) must use this exact release.
# To bump: cut a new release in ship-armada/armada-circuits, then update the three
# pins below (hashes are in the release's SHA256SUMS + `shasum -a 256 SHA256SUMS`).
CIRCUITS_REPO="ship-armada/armada-circuits"
CIRCUITS_TAG="v0.1.0-bls-dev"  # BLS12-381 demo branch (#674): UNSAFE dev setup
TARBALL="armada-circuits-${CIRCUITS_TAG}.tgz"
TARBALL_SHA256="ca17925938f7f011628abef573b2d210c52601e2b7797a58b3d8fe747ce0cc08"
SUMSFILE_SHA256="0aac7c7971031e0cbb4188ce702d2a25e17b8c517451ddb4631fb47ead81493b"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(dirname "$SCRIPT_DIR")"
# Destination, matching lib/sdk/armada-artifacts.ts: $ARMADA_CIRCUITS_DIR/build when set,
# otherwise a sibling of the repo checkout. An explicit $1 overrides both.
CIRCUITS_DIR="${ARMADA_CIRCUITS_DIR:-"$(dirname "$REPO_ROOT")/armada-circuits"}"
DEST="${1:-"$CIRCUITS_DIR/build"}"
STAMP="$DEST/.fetched-${CIRCUITS_TAG}"

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

if [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$TARBALL_SHA256" ]; then
  echo "Armada circuits ${CIRCUITS_TAG} already present at $DEST"
  exit 0
fi

echo "Fetching armada-circuits ${CIRCUITS_TAG} → $DEST"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

gh release download "$CIRCUITS_TAG" --repo "$CIRCUITS_REPO" --dir "$WORKDIR" \
  --pattern "$TARBALL" --pattern SHA256SUMS

actual_tarball_sha="$(sha256 "$WORKDIR/$TARBALL")"
if [ "$actual_tarball_sha" != "$TARBALL_SHA256" ]; then
  echo "ERROR: $TARBALL sha256 mismatch" >&2
  echo "  expected: $TARBALL_SHA256" >&2
  echo "  actual:   $actual_tarball_sha" >&2
  exit 1
fi

actual_sums_sha="$(sha256 "$WORKDIR/SHA256SUMS")"
if [ "$actual_sums_sha" != "$SUMSFILE_SHA256" ]; then
  echo "ERROR: SHA256SUMS sha256 mismatch" >&2
  echo "  expected: $SUMSFILE_SHA256" >&2
  echo "  actual:   $actual_sums_sha" >&2
  exit 1
fi

mkdir -p "$DEST"
tar -xzf "$WORKDIR/$TARBALL" -C "$DEST"

# Belt-and-braces: verify every extracted file against the per-file manifest
# (the tarball's own line refers to the archive, not an extracted file).
(cd "$DEST" && grep -v "$TARBALL" "$WORKDIR/SHA256SUMS" | \
  if command -v sha256sum >/dev/null 2>&1; then sha256sum -c --quiet -; else shasum -a 256 -c -; fi >/dev/null)

echo "$TARBALL_SHA256" > "$STAMP"
echo "Done: $(ls "$DEST" | grep -c 'x') circuit shapes installed at $DEST"
