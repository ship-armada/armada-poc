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
