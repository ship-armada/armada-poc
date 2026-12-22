# Archived code

Features removed from the launch product are kept in git history, not in the working tree. The
pre-cut code is preserved at:

- tag `pre-launch-scope-cut` (annotated)
- branch `archive/pre-launch-scope-cut`

Both point at commit `a1eb1778`. Browse or restore a file with, for example:

```bash
git show pre-launch-scope-cut:contracts/privacy-pool/PrivacyPoolClient.sol
git checkout pre-launch-scope-cut -- <path>   # restore into the working tree
```

The launch scope and its tracker are in #677.

## CCTP and cross-chain (#681)

The pool is single-chain: one `PrivacyPool` on the hub, with no client chains.

| Area | Archived |
|---|---|
| Client chain | `contracts/privacy-pool/PrivacyPoolClient.sol`, `interfaces/IPrivacyPoolClient.sol`, `contracts/GaslessShieldWrapperClient.sol` |
| CCTP integration | `contracts/cctp/CCTPHookRouter.sol`, `contracts/cctp/ICCTPV2.sol`, `contracts/privacy-pool/CCTPBindingLib.sol`, `contracts/privacy-pool/types/CCTPTypes.sol` |
| Mocks | `contracts/cctp/MockCCTPV2.sol` (MessageTransmitter / TokenMessenger), `contracts/test/MockMessageHandlerV2.sol` |
| Pool surface | `atomicCrossChainUnshield`, the CCTP message handlers, `processIncomingShield`, the remote-pool / hook-router / finality setters, and their storage |
| Scripts | `scripts/link-client.ts`, `scripts/add_client.ts`, `scripts/capture/e2e-xchain-shield.ts`, `scripts/capture/e2e-xchain-unshield.ts`, `lib/sdk/xchain-unshield.ts` (calldata builder for `atomicCrossChainUnshield`) |
| Tests | `test/fast_finality.ts`; Foundry `CCTPBindingLib`, `CrossChainConservationInvariant`, `CrossChainUnshieldHookRouterRequired`, `FastFinalityFuzz`, `HookRouterSetOnce`, `PrivacyPoolClientNoteValidation`, `gasless/GaslessShieldWrapperClient`; the cross-chain cases in the remaining suites |
| Golden vectors | the 7 cross-chain vectors of the v2 corpus (`v2-admin-set-remote-pool*`, `v2-admin-set-remote-hook-router`, `v2-admin-set-hook-router`, `v2-cctp-set-mock-relayer`, `v2-shieldin-*`) |

`MockUSDCV2` stays: it is the local USDC. The CCTP manifest (`deployments/hub-v3.json` locally)
still records the USDC address.

## Fee module (#683)

The pool charges one flat shield fee (`shieldFee`, owner-set, capped at 10%) to the treasury.
Shielded protocol-fee notes and per-shield integrator fees replace the fee module in #683.

| Area | Archived |
|---|---|
| Contracts | `contracts/fees/ArmadaFeeModule.sol` (tiers, integrator registry, yield fee, `IFeeCollector`), `contracts/test/ConfigurableFeeModule.sol` |
| Pool surface | `setFeeModule`, `FeeModuleSet`, the `feeModule` getter (its slot stays, inert), the fee-module shield branch and its split guard (#640), the "use fee module" restriction on `setShieldFee` (#155) |
| Scripts | `scripts/deploy_fee_module.ts` (also wired `RevenueCounter.setFeeCollector` and handed the yield contracts to the timelock) |
| Tests | `test/fee_module_integration.ts`; Foundry `ArmadaFeeModule`, `ArmadaFeeModuleInvariant`, `PrivacyPoolFeeModuleSplitGuard`, `FeeAccountingIntegrationInvariant` |
| Golden vectors | `v2-admin-set-shield-fee-fee-module-active-revert` and the `MockConfigurableFeeModule` genesis mock of the v2 corpus |

The armada-2 governor still classifies the fee-module setter selectors; it is a deployed contract.

## Yield vault and adapters (#682)

Yield is out of the launch product (Nitro takes this role later). No shield is fee-exempt.

| Area | Archived |
|---|---|
| Contracts | `contracts/yield/` (`ArmadaYieldVault`, `ArmadaYieldAdapter`, `YieldAdaptParams`), `contracts/aave-mock/MockAaveSpoke.sol`, `contracts/fees/IArmadaFeeModule.sol`, `contracts/governance/MockAdapterRegistry.sol` |
| Pool surface | `setAdapterRegistry`, `AdapterRegistrySet`, the `adapterRegistry` getter (its slot stays, inert), the fee-exempt shield path for registry-authorized callers (#370) |
| Scripts | `scripts/deploy_yield.ts`, `scripts/deploy_aave_mock.ts`, the yield-adapter step of `link_privacy_pool.ts`, the yield step of `scripts/capture/e2e-armada-circuits.ts` |
| Tests | `test/yield_integration.ts`, `test/shielded_yield_integration.ts`; Foundry `Yield*` suites and `AdapterRegistryEnforcement`; the yield handlers of `PrivacyPoolSolvencyInvariant` |
| Golden vectors | the 4 adapter-registry vectors of the v2 corpus and the `MockAdapterRegistry` genesis mock |

`AdapterRegistry.sol` stays: armada-2 deployed it. The inert `privilegedShieldCallers`, `feeModule` and
`adapterRegistry` slots are removed in #699. `lib/sdk/yield.ts` and the POC relayer's yield routes remain until #648 retires them.

## Pause and wind-down hooks (#684)

armada-2's wind-down affects only the treasury. The pool has no shield pause, emergency pause or
withdraw-only mode, and keeps operating through and after wind-down. The deploy hands the pool to
the governance timelock with the two-step ownership transfer.

| Area | Archived |
|---|---|
| Pool surface | `setShieldPauseContract`, `ShieldPauseContractSet`, the `shieldPauseContract` getter (its slot stays, inert), the shield-pause check in `shield` and the emergency-pause and withdraw-only checks in `transact` |
| Scripts | `scripts/link_privacy_pool.ts` (wired the pool to the pause controller), `npm run link`, `npm run link:sepolia`, the pool-linking phase of `scripts/deploy_sepolia.ts`, the pause-controller check of `scripts/verify_deployment.ts` |
| Tests | Foundry `TransactModuleWindDown`; the withdraw-only cases of `test/winddown_redemption_integration.ts` (its pool block asserts the pool keeps operating) |
| Golden vectors | the `MockShieldPauseController` genesis mock of the v2 corpus (its blocklist vectors use a fixed stand-in address) |

`IShieldPauseController.sol` and `ShieldPauseController.sol` stay: armada-2 deployed the controller,
and it keeps its own pause and wind-down state, which the pool does not read. The inert
`shieldPauseContract` slot is removed in #699.
