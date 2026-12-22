# Security Policy

## Reporting a Vulnerability

**Do not open a public GitHub issue for security vulnerabilities.**

If you discover a vulnerability in the Armada protocol, please report it responsibly:

- **Email:** security@armada.fi *(placeholder — update before mainnet)*
- **Subject line:** `[SECURITY] <brief description>`
- **Include:** affected contract(s), reproduction steps, potential impact

### Disclosure Timeline

| Step | Target |
|------|--------|
| Acknowledgement | 48 hours |
| Initial assessment | 5 business days |
| Fix development | Varies by severity |
| Coordinated disclosure | After fix is deployed or 90 days, whichever comes first |

We ask that you do not publicly disclose the vulnerability until we have had a reasonable opportunity to address it.

## Scope

### In Scope

- Smart contracts in `contracts/` (excluding `contracts/test/`, `contracts/cctp/`)
- Deployment scripts in `scripts/`
- Relayer service in `relayer/`

### Out of Scope

- Third-party dependencies (OpenZeppelin, Railgun, Circle CCTP) — report upstream
- Frontend applications (`apps/armada-interface/`, `crowdfund-ui/`) — UIs, not core protocol
- Findings reported by the Slither static-analysis job in CI (`.github/workflows/ci.yml`)
- Mock contracts used only in local/test environments

## Emergency Controls

The protocol includes several emergency mechanisms, each with built-in accountability constraints.

### Shield Pause (ShieldPauseController)

The SC shield pause is **disabled**: `MAX_PAUSE_DURATION` is zero, so a pause expires in the block it is made. Key properties:

- **No effect:** `pauseShields()` still succeeds and emits `ShieldsPaused`, but shields are never actually paused by the SC
- **Wind-down state:** after wind-down the controller reports shields paused and withdraw-only mode
- **Pool unaffected:** the privacy pool does not read the controller; it has no pause, emergency pause or withdraw-only mode, so shields, private transfers and unshields are never blocked by it
- **SC address:** Read live from ArmadaGovernor — SC ejection via denied veto is automatically reflected

### Security Council Veto

The SC can veto queued governance proposals. During the veto bootstrap (the 70 days after the crowdfund finalizes) a veto is final: the proposal is canceled and no ratification vote is created. After that, every veto triggers a mandatory community ratification vote:

- If the community **upholds** the veto, the proposal is permanently canceled
- If the community **overrides** the veto, the SC is ejected and the original proposal is re-queued
- A new SC can only be appointed via governance proposal — no self-reinstatement

### Governance Wind-Down

An irreversible protocol shutdown mechanism. Three triggers: an Extended governance proposal; permissionless, once the wind-down deadline has passed with recognized revenue below the threshold; and the launch-team guardian, at any time, as a last resort against a captured governance (GOVERNANCE.md §Wind-Down). The guardian power is permanent until the launch team renounces it. On trigger:

- Disables all new proposals — governance ends permanently
- Commits the treasury to pro-rata ARM redemption
- The privacy pool keeps operating normally: wind-down affects only the treasury
- No post-wind-down SC emergency pause (the SC pause duration is zero)

## Incident Response Outline

### 1. Detection

Monitor on-chain events from:
- `ShieldPauseController` — `ShieldsPaused` events (no effect, since the pause duration is zero, but an SC call is still worth investigating)
- `ArmadaGovernor` — proposal creation, vetoes, wind-down activation
- `PrivacyPool` modules — unusual shield/unshield patterns

### 2. Triage

Classify severity (Critical / High / Medium / Low) based on:
- Funds at risk
- Exploitability (requires specific conditions vs. freely exploitable)
- Scope of affected users

### 3. Containment

- **Immediate:** SC vetoes any queued malicious proposal (the SC shield pause is disabled)
- **Short-term:** Governance proposal for targeted fix or parameter change
- **Last resort:** Wind-down activation (irreversible — use only if protocol integrity is compromised)

### 4. Resolution

- Deploy fix via governance proposal through timelock
- If governance is compromised, wind-down is the fail-safe

### 5. Post-Mortem

- Root cause analysis
- Timeline of events and response
- Remediation steps and preventive measures
- Public disclosure per the timeline above

## Existing Security Documentation

- [Threat Model — Privacy Pool & Yield](reports/threat-model-privacy-pool-yield.md)
- [Threat Model — Governance & Crowdfund](reports/threat-model-governance-crowdfund.md) (Launch 1 contracts, being replaced)
- [Manual Security Review, Feb 2026 snapshot](reports/manual-review-security.md) — historical; superseded by the threat models above
- [LLM-Generated Analysis Snapshot, Feb 2026](_legacy/llm-analysis-2026-02/) — AI-assisted review, not a professional audit; predates several contract subsystems
