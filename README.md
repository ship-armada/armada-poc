# Armada

**Private USDC** — an in-house ZK shielded pool: shield, transfer privately, unshield. The pool is single-chain; the cross-chain (CCTP), fee-module and yield designs are archived at git tag `pre-launch-scope-cut` (see [`ARCHIVED.md`](ARCHIVED.md)).

The project is transitioning from POC to production and ships in two launches:

1. **Crowdfund + Governance** (near-term) — the token sale and on-chain governance stack. Apps live in `crowdfund-ui/` (committer, admin); see `specs/` for the governance, crowdfund, and operations specs.
2. **Shielded Pool** (later) — the privacy pool. The pool charges a flat shield fee on every shield; integrator fees and shielded protocol-fee notes come in K-4 (#683). Deploys after the sale via governance proposals. The user app (shield/unshield/payments) lives in its own repo: [ship-armada/armada-interface](https://github.com/ship-armada/armada-interface).

This README covers the **local privacy-pool demo**. For the crowdfund/governance apps and their deploy flows, see `CLAUDE.md`, `crowdfund-ui/`, and `specs/`.

Mainnet launch runbooks live in `docs/`: [`ledger-deploy.md`](docs/ledger-deploy.md) (deploying with a Ledger), [`safe-launch-batches.md`](docs/safe-launch-batches.md) (launch-team seeds/invites and the security-council cancel from their Safes, via `npx hardhat cf-safe-batch` / `cf-safe-cancel`), and [`interrupted-launch-recovery.md`](docs/interrupted-launch-recovery.md).

## Quick Start

### Prerequisites

- Node.js 20+
- [Foundry](https://book.getfoundry.sh/getting-started/installation) (for Anvil local chains)
  ```bash
  curl -L https://foundry.paradigm.xyz | bash
  foundryup
  ```
- MetaMask or similar browser wallet

### Setup & Run

```bash
# 1. Install dependencies(Atm might need some legacy dep support to avoid npm errors)
npm install --legacy-peer-deps

# 2. Set permissions
chmod +x ./scripts/setup_chains.sh

# 3. Start the local chain (one Anvil instance: the hub)
npm run chains

# 4. In a new terminal: compile & deploy contracts
npm run setup

# 5. Start the Armada Relayer (HTTP fee API + CCTP relay)
npm run armada-relayer

# 6. The user app (shield/unshield/payments) lives in its own repo:
#      https://github.com/ship-armada/armada-interface
#    Clone it alongside this checkout and point it at these local deployments —
#    set ARMADA_POC_DIR to this repo's path (see that repo's LOCAL_VS_DEPLOY.md).
```

### Add the Local Chain to MetaMask

| Chain | RPC URL | Chain ID |
|-------|---------|----------|
| Hub | `http://localhost:8545` | `31337` |

Use the **Debug** page in the app to get test USDC and ETH from the faucet.

## What This Demonstrates

Privacy flows using real ZK cryptography:

| Flow | Description |
|------|-------------|
| **Shield** | Deposit USDC on the hub → Create shielded commitment |
| **Transfer** | Move value privately within the shielded pool (ZK proof) |
| **Unshield** | ZK proof to withdraw → Receive USDC |

### Architecture

```
Hub Chain
┌────────────────────────────────┐
│                                │
│  User USDC ── Shield ─────────▶│
│                                │
│  PrivacyPool                   │
│  ┌────────────────────────┐    │
│  │ Poseidon Merkle Tree   │    │
│  │ Groth16 Verification   │    │
│  │ Shielded Commitments   │    │
│  └────────────────────────┘    │
│           │                    │
│     Transfer (private)         │
│           │                    │
│  User USDC ◀── Unshield ───────│
│                                │
└────────────────────────────────┘
```

## Yield

Yield is not part of the launch product; Nitro takes that role later. The yield vault and adapter design is archived at git tag `pre-launch-scope-cut` (see [`ARCHIVED.md`](ARCHIVED.md)).

## NPM Scripts

| Script | Description |
|--------|-------------|
| `npm run chains` | Start the local Anvil chain (hub, port 8545) |
| `npm run setup` | Compile & deploy all contracts |
| `npm run armada-relayer` | Start the unified relayer (HTTP fee API + CCTP relay) |
| `npm run relayer` | Start legacy CCTP-only relay (no HTTP API) |
| `npm run test` | Run integration tests |
| `npm run clean` | Remove local deployments and build artifacts (keeps Sepolia/mainnet manifests) |

## Cryptography

| Component | Implementation |
|-----------|----------------|
| Hash Function | Poseidon (BN254 curve) |
| Signatures | EdDSA over BabyJubJub curve |
| ZK Proofs | Groth16 SNARKs via snarkjs |
| Merkle Tree | Incremental Poseidon tree (depth 16) |
| Commitments | `Poseidon(npk, token, value)` |
| Nullifiers | `Poseidon(nullifyingKey, leafIndex)` |

## Project Structure

```
poc/
├── contracts/              # Solidity contracts
│   ├── privacy-pool/       # Hub chain shielded pool
│   │   ├── PrivacyPool.sol
│   │   └── modules/        # Modular pool components
│   ├── governance/         # Governance, treasury, crowdfund, revenue contracts
│   ├── cctp/MockUSDCV2.sol # Local USDC mock (EIP-2612 permit)
│   └── Faucet.sol          # Test token faucet
├── crowdfund-ui/           # Crowdfund committer + admin apps (Launch 1)
├── governance-ui/          # Standalone governance proposal builder
├── packages/               # Shared workspace packages (@armada/ui design system)
├── relayer/                # CCTP message relay + HTTP fee API
├── scripts/                # Deployment scripts
├── tasks/                  # Hardhat CLI tasks (crowdfund, governance)
├── specs/                  # Specifications (governance, crowdfund, fees, ops)
├── deploy/                 # Crowdfund indexer deployment infra
├── deployments/            # Generated contract addresses
└── lib/                    # SDK integration modules
```

## Troubleshooting

**Tests fail with "deployment not found"**
- Run `npm run setup` first to deploy contracts

**Relayer errors or transactions not completing**
- Ensure the Armada Relayer is running: `npm run armada-relayer`
- Check that the hub Anvil chain is running (`npm run chains`)

**Frontend shows `ERR_CONNECTION_REFUSED` on `/fees`**
- The frontend requires the Armada Relayer's HTTP API (`localhost:3001`)
- Make sure you started `npm run armada-relayer`, **not** `npm run relayer` — the legacy `relayer` script has no HTTP API

**Frontend shows "Error Loading Stats"**
- Chains may not be running - start with `npm run chains`
- Contracts may not be deployed - run `npm run setup`

**Fresh start**
```bash
# Stop all terminals, then:
npm run clean
# Restart from step 2
```
