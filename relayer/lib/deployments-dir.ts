// ABOUTME: Resolves the deployment-manifest directory for the relayer. ARMADA_DEPLOYMENTS_DIR (same meaning as in
// ABOUTME: scripts/deploy-utils.ts) selects a separate instance, e.g. deployments/instances/bls1 for the #674 demo.
import * as path from "path";

/** Repo-root-relative override if set, else the committed `deployments/` directory. */
export function deploymentsDir(): string {
  const root = path.join(__dirname, "..", "..");
  return process.env.ARMADA_DEPLOYMENTS_DIR
    ? path.resolve(root, process.env.ARMADA_DEPLOYMENTS_DIR)
    : path.join(root, "deployments");
}
