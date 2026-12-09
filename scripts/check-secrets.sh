#!/usr/bin/env bash
# ABOUTME: Scans files for accidentally included secrets (private keys, mnemonics, API keys).
# ABOUTME: Used by pre-commit hook to catch sensitive data before it enters git history.

set -euo pipefail

# Files where private keys or mnemonics are expected (local-dev tooling only)
ALLOWED_FILES=(
  "scripts/deploy-utils.ts"         # Anvil deny-list references addresses (not keys)
  "scripts/deploy_faucet.ts"        # Anvil default key for local faucet deployment
  "config/local.env"                # Local-only Anvil key (committed intentionally)
  "config/networks.ts"              # Anvil default key for local deployer
  "hardhat.config.ts"               # Anvil default key for Hardhat network config
  "scripts/check-secrets.sh"        # This script (contains patterns, not secrets)
  "scripts/derive_relayer_railgun_address.ts"  # Local-dev relayer key derivation
  "relayer/config.ts"               # Anvil default key for local relayer
  "specs/TX_SIGNING.md"             # BN254 field-order, Baby Jubjub subgroup order, and boundary test vectors (publicly known math)
  "config/secrets.env.template"  # Placeholder mnemonic ("word word word..."); real secret lives in gitignored secrets.env
  "relayer/test/modules/railgun-wallet.test.ts"  # Anvil's publicly-known test mnemonic — required to prove deterministic derivation
  "relayer/test/modules/armada-identity.test.ts"  # Anvil's and BIP39's publicly-known test mnemonics — deterministic derivation + address cross-check
  "scripts/multicall3-bytecode.ts"  # Canonical Multicall3 public runtime bytecode (not a key) — etched onto local Anvil
  "scripts/capture/vectors/keyset-vectors.json"  # Phase 0 keyset vectors derived from FIXED TEST SEEDS (not real secrets); the live-testnet crosscheck stores only the public 0zk address
  "scripts/capture/vectors/keyset-vectors-bls12381.json"  # BLS12-381 demo keyset vectors from the same FIXED TEST SEEDS (reference-generated; not real secrets)
  "scripts/capture/spike-claim-as-transfer.ts"  # Phase 0 spike — publicly-known Anvil + BIP-39 test mnemonics only
  "test/fixtures/tx-builder-checksum-vectors.json"  # Safe Transaction Builder's published checksum vectors (32-byte hashes, not keys)
  "contracts/privacy-pool/storage/PrivacyPoolStorage.sol"  # ZERO_VALUE: public Merkle zero-leaf consensus constant
  "specs/PRIVACY_POOL_CONTRACT.md"  # ZERO_VALUE constant + frozen event topic0 catalog (public consensus values)
  "specs/CONTRACT_REWRITE_DEVIATIONS.md"  # ZERO_VALUE constant + provenance register (public consensus values)
  "scripts/smoke_shield_sepolia.ts"  # Public Shield event topic0 constant (frozen ABI catalog value)
  "lib/poseidon_bytecode.json"  # Generated public Poseidon library bytecode (round constants), not keys
  "lib/bls/eip2537.ts"  # BLS12-381 base-field modulus (public curve constant)
  "scripts/gen-poseidon-bytecode.mjs"  # BN254 scalar-field modulus used to regenerate main's Poseidon bytecode (public constant)
)

# Directories whose entire contents are known non-secret data: captured differential test vectors
# derived from FIXED TEST SEEDS (not real secrets; the values — keys, commitments, proofs — are
# reproducible from known inputs), and script-generated deployment manifests.
ALLOWED_DIRS=(
  "scripts/capture/vectors/"  # Phase 0 SDK vectors (keyset, commitment, nullifier, EdDSA, merkle, ...)
  "deployments/"              # Script-generated manifests: public addresses and creation tx hashes (32-byte hex, not keys)
  "test-foundry/fixtures/contract-vectors/"  # M8 golden-vector corpus: deterministic public test vectors (calldata, commitments, EdDSA sig components)
  "test-foundry/fixtures/contract-vectors-v2/"  # M8 post-drift delta corpus (same rationale)
  "test-foundry/fixtures/snark/"  # Real Groth16 proof fixture: public verifying key, proof and public inputs (curve points, not keys)
)

# Patterns that indicate secrets. Each entry: "LABEL:::REGEX"
PATTERNS=(
  "Private key (hex):::0x[a-fA-F0-9]{64}"
  "Mnemonic phrase:::(test test test|abandon ){3,}"
  "AWS access key:::AKIA[0-9A-Z]{16}"
  "Generic secret assignment:::(SECRET|PRIVATE_KEY|MNEMONIC|API_KEY|AUTH_TOKEN)\s*=\s*['\"][^'\"]{8,}"
)

# Determine files to scan
if [[ $# -gt 0 ]]; then
  FILES=("$@")
else
  echo "Usage: $0 <file1> [file2] ..."
  echo "Typically called by the pre-commit hook with staged files."
  exit 0
fi

# Filter out allowed files
SCAN_FILES=()
for f in "${FILES[@]}"; do
  skip=false
  for allowed in "${ALLOWED_FILES[@]}"; do
    if [[ "$f" == "$allowed" ]]; then
      skip=true
      break
    fi
  done
  if [[ "$skip" == false ]]; then
    for adir in "${ALLOWED_DIRS[@]}"; do
      if [[ "$f" == "$adir"* ]]; then
        skip=true
        break
      fi
    done
  fi
  if [[ "$skip" == false ]]; then
    SCAN_FILES+=("$f")
  fi
done

if [[ ${#SCAN_FILES[@]} -eq 0 ]]; then
  exit 0
fi

FOUND=false

for entry in "${PATTERNS[@]}"; do
  LABEL="${entry%%:::*}"
  REGEX="${entry#*:::}"
  HITS=$(grep -nHE "$REGEX" "${SCAN_FILES[@]}" 2>/dev/null || true)
  if [[ -n "$HITS" ]]; then
    if [[ "$FOUND" == false ]]; then
      echo "ERROR: Potential secrets detected in staged files!"
      echo ""
      FOUND=true
    fi
    echo "  [$LABEL]"
    echo "$HITS" | sed 's/^/    /'
    echo ""
  fi
done

if [[ "$FOUND" == true ]]; then
  echo "If these are intentional (e.g. test fixtures), add the file to ALLOWED_FILES"
  echo "in scripts/check-secrets.sh."
  exit 1
fi
