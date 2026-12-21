# Fee Structure
Subject to change! Let's discuss 👋

## Overview

> **Launch fee.** The privacy pool charges a single flat shield fee: `shieldFee` basis points of each shield, paid to the treasury, set by the pool owner and capped at `MAX_SHIELD_FEE_BPS` = 1000 (10%). The deploy sets it to 50 bps. Every shield pays it; no caller is fee-exempt. `shield`'s `integrator` argument is unused, so no integrator fee is charged or paid. K-4 (#683) adds per-shield integrator fees (`integratorBps`) and shielded protocol-fee notes owned by the armada-2 timelock. The Armada take tiers, integrator registry, custom terms and fee-module contract described in this document are the archived fee-module design (git tag `pre-launch-scope-cut`, see `ARCHIVED.md`). Yield is not in the launch product (Nitro takes that role later), so the yield fee, the shielded-lend row and the yield vault described here are archived design at the same tag.

Armada charges fees **only at shield (deposit)**. All operations inside the shielded pool are either free or minimal.

| Action | Fee |
|--------|-----|
| Shield (deposit) | Armada take + Integrator fee |
| Shielded transfer | Free |
| Shielded swap | Free or minimal |
| Shielded lend | Free |
| Unshield (withdraw) | Free |
| Yield redemption | 15% of yield |

---

## Shield Fee Components

Users pay two independent fees when shielding:

```
Total user fee = Armada take + Integrator fee
```

### Armada Take

Protocol fee that goes to treasury. Decreases as integrators drive volume.

| Integrator Volume | Armada Take |
|-------------------|-------------|
| $0 - $250k | 50 bps (0.50%) |
| $250k+ | 40 bps (0.40%) |

Governance can add additional tiers later.

### Integrator Fee

Fee set by integrator + bonus from Armada take reduction.

```
Integrator fee = Base fee (self-set) + Bonus (from tier)
```

| Integrator Volume | Integrator Bonus |
|-------------------|------------------|
| $0 - $250k | 0 bps |
| $250k+ | 10 bps (0.10%) |

---

## How It Works

### New Integrator (0% base fee)

1. Integrator registers, sets base fee to 0 bps
2. Users pay 50 bps total (all to Armada)
3. Integrator reaches $250k volume
4. Armada take drops to 40 bps, integrator gets 10 bps bonus
5. Users still pay 50 bps (40 to Armada, 10 to integrator)
6. Integrator can lower their fee â†’ users pay less
7. Or integrator keeps 10 bps â†’ earns revenue

### Premium Integrator (with base fee)

1. Integrator sets 20 bps base fee for premium features
2. At $0 volume: users pay 70 bps (50 Armada + 20 integrator)
3. At $250k+: users pay 70 bps (40 Armada + 30 integrator)

User cost stays constant. As Armada's share decreases, integrator captures more.

### Direct Shield (no integrator)

Users who shield directly without an integrator pay base Armada take only (50 bps).

---

## Integrator Registration

Integrators register by calling `setIntegratorFee(bps)` with their desired base fee.

```solidity
// Set base fee (can be 0)
function setIntegratorFee(uint256 feeBps) external {
    integratorBaseFee[msg.sender] = feeBps;
}
```

No approval required. No stake required. Permissionless.

Volume accumulates automatically when users shield **USDC** with integrator's address as referrer. Shields of any other token still pay the fee (in that token, to the treasury and integrator) but count toward neither volume tiers nor protocol revenue: tier thresholds and `cumulativeFeesCollected()` are USDC amounts (issue #605).

---

## Governance Controls

Governance can adjust:

| Parameter | Default | Governance Action |
|-----------|---------|-------------------|
| Base Armada take | 50 bps | `setBaseArmadaTake(bps)` |
| Volume threshold | $250k | `setTier(index, threshold, takeBps)` |
| Armada take after threshold | 40 bps | `setTier(index, threshold, takeBps)` |
| Yield fee | 15% (1500 bps) | `setYieldFee(bps)` |

`setYieldFee` takes **basis points**, not a percentage, bounded to `MIN_YIELD_FEE_BPS`–`MAX_YIELD_FEE_BPS` (see Safety Bounds). 15% is passed as `1500`.

Governance can add tiers via `addTier(threshold, takeBps)` and remove one by index via `removeTier(index)` (swap-and-pop, so the last tier's index changes on removal).

### Custom Integrator Terms

Governance can grant specific integrators custom terms:

```solidity
setIntegratorTerms(
    address integrator,
    uint256 customArmadaTakeBps,
    bool active
)
```

While active, the custom take applies to every shield the integrator routes, from the first dollar, and overrides the volume tiers. Custom terms carry no volume threshold of their own: volume-based discounts come from the global tiers.

Use cases:
- Strategic partnerships (reduced Armada take for integrator's users)
- Ecosystem grants (a tier-level discount without reaching the tier's volume)
- Promotional periods

### Safety Bounds

The contract hard-caps every governance-tunable fee input. All setters revert outside these bounds:

| Constant | Value | Applies to |
|----------|-------|-----------|
| `MAX_TIERS` | 10 | Max number of volume tiers (`addTier`) |
| `MAX_BPS` | 1000 (10%) | Any single Armada-take component — base take, tier take, custom take |
| `MIN_YIELD_FEE_BPS` | 100 (1%) | Lower bound on `setYieldFee` |
| `MAX_YIELD_FEE_BPS` | 5000 (50%) | Upper bound on `setYieldFee` |
| `MAX_INTEGRATOR_FEE_BPS` | 500 (5%) | Integrator base fee (`setIntegratorFee`) |

Harvest cadence is separately bounded by `MIN_HARVEST_INTERVAL`/`MAX_HARVEST_INTERVAL` (`setHarvestInterval`).

**Pool flat fee.** The pool's own `shieldFee` is capped at 10% (`MAX_SHIELD_FEE_BPS = 1000`), all to the treasury, with no integrator split; the pool owner can set it at any time (`setShieldFee`). The pool-side split check (D-27) and the emergency flat-fee mode (D-24) belong to the archived fee-module integration (see `ARCHIVED.md`).

---

## On-Chain Queries

```solidity
// Integrator stats & terms
// IntegratorInfo bundles { baseFee, cumulativeVolume, cumulativeEarnings, registered };
// CustomTerms bundles { customArmadaTakeBps, active }.
function getIntegratorInfo(address integrator) external view returns (IntegratorInfo memory);
function getIntegratorTerms(address integrator) external view returns (CustomTerms memory);
function getIntegratorBonus(address integrator) external view returns (uint256);

// Fee calculation
function calculateShieldFee(address integrator, uint256 amount)
    external view returns (uint256 armadaTake, uint256 integratorFee, uint256 totalFee);
function getArmadaTake(address integrator) external view returns (uint256);
function getUserFee(address integrator) external view returns (uint256);

// Tiers & yield config
function getTiers() external view returns (Tier[] memory);
function getTierCount() external view returns (uint256);
function getYieldFeeBps() external view returns (uint256);
function getHarvestInterval() external view returns (uint256);
```

---

## Events

All fee module events, as declared in `IArmadaFeeModule`. The per-shield fee event is `ShieldFeeRecorded`
(#167). It is separate from the pool's own `Shield` event (emitted by `ShieldModule` with the new
commitments, which wallets scan), so the two are deliberately not given the same name.

```solidity
// Emitted for every shielded asset; only USDC shields update cumulativeArmadaFees,
// cumulativeIntegratorFees and integrator volume/earnings (#605).
event ShieldFeeRecorded(
    address indexed asset,
    address indexed integrator,
    uint256 amount,
    uint256 armadaTakeBps,
    uint256 armadaTakePaid,
    uint256 integratorFeePaid,
    uint256 integratorCumulativeVolume
);

event IntegratorRegistered(
    address indexed integrator,
    uint256 baseFee
);

event TierAdded(
    uint256 index,
    uint256 volumeThreshold,
    uint256 armadaTakeBps
);

event TierUpdated(
    uint256 index,
    uint256 volumeThreshold,
    uint256 armadaTakeBps
);

event TierRemoved(
    uint256 index
);

event YieldFeeRecorded(uint256 amount);
event BaseArmadaTakeUpdated(uint256 oldBps, uint256 newBps);
event YieldFeeUpdated(uint256 oldBps, uint256 newBps);
event HarvestIntervalUpdated(uint256 oldInterval, uint256 newInterval);
event IntegratorTermsSet(address indexed integrator, uint256 takeBps, bool active);
event PrivacyPoolUpdated(address indexed oldPool, address indexed newPool);
event YieldVaultUpdated(address indexed oldVault, address indexed newVault);
```

---

## Yield Fee

> **Archived design.** No yield vault is deployed; this section describes the archived vault (see `ARCHIVED.md`).

Separate from shield fees. Charged when users redeem yield from the Aave integration.

| Parameter | Value |
|-----------|-------|
| Yield fee | 15% of yield earned |
| Recipient | Treasury |
| Governance | Adjustable |

Example: User earns $100 in yield. At redemption, $15 goes to treasury, $85 to user.

How the vault measures it (`ArmadaYieldVault`, issue #617):
- The fee applies to **all yield the vault earns**, measured from flows: what is still in the vault, swept to the treasury or paid to redeemers, minus everything deposited. It does not depend on who deposited or who redeems, so shares changing hands do not change the fee.
- The fee is collected when anyone redeems and by the permissionless periodic harvest.
- A **rate change applies only to yield earned after it.** `setYieldFeeBps` and `setFeeModule` lock in the fee on yield so far at the old rate. A rate changed inside the fee module applies to yield earned since the vault's last checkpoint, which is at most one harvest interval when harvests run on schedule.
- **No fee on recovering a loss.** Fees accrue only on yield above the previous high (a high-water mark), so yield that merely makes up an earlier loss is not charged again.

---

## Relayer Fees

Relayers operate independently from protocol fees.

| Aspect | Design |
|--------|--------|
| Who sets | Each relayer sets their own fee |
| Structure | Gas cost + markup (typically ~10% of gas) |
| Payment | Deducted from user's shielded balance |
| Protocol cut | None |

Users can self-relay (pay their own gas) to avoid relayer fees, trading privacy for cost savings.

---

## Summary

| Fee Type | Rate | Recipient | When |
|----------|------|-----------|------|
| Armada take | 40-50 bps (volume tiered) | Treasury | At shield |
| Integrator fee | 0+ bps (integrator-set) + bonus | Integrator | At shield |
| Yield fee | 15% of yield | Treasury | At redemption or harvest |
| Relayer fee | Market rate | Relayer | Per transaction |
