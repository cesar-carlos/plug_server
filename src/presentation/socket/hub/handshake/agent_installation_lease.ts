import { isRegistrationFrame } from "./registration_pull";
import { container } from "../../../../shared/di/container";
import type { SessionLease } from "../../../../domain/repositories/agent_installation.repository.interface";
import { logger } from "../../../../shared/utils/logger";
import type { AgentHubSocket } from "../handlers/_shared";

// A lease lasts 60s in storage. Stop serving before it expires even if renewal hangs.
const renewMs = 20000;
export const leaseCutoffMs = 45000;
const retryMs = 5000;
export function attachInstallationLease(
  socket: AgentHubSocket,
  lease: SessionLease,
  started: number,
): void {
  const service = container.agentInstallationService;
  let stopped = false;
  let used = false;
  // Only the registration scheduler’s own profile pull is exempt from RPC use.
  if (lease.version === 0)
    socket.onAnyOutgoing?.((event: string, frame: unknown) => {
      if (event === "rpc:request" && isRegistrationFrame(frame)) return;
      if (event.startsWith("rpc:")) used = true;
    });
  let timer: NodeJS.Timeout;
  let cutoff: NodeJS.Timeout;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    clearTimeout(cutoff);
    if (used) void service.release(lease, true);
    else void service.release(lease);
  };
  const lost = (): void => {
    if (stopped) return;
    logger.warn("agent_installation_lease_lost", { agentId: lease.agentId });
    socket.disconnect(true);
    stop();
  };
  const schedule = (since: number): void => {
    const elapsed = performance.now() - since;
    if (elapsed >= leaseCutoffMs) {
      lost();
      return;
    }
    cutoff = setTimeout(lost, leaseCutoffMs - elapsed);
    cutoff.unref();
    const renew = (): void => {
      const attempt = performance.now();
      void service.renew(lease).then(
        (ok) => {
          if (stopped) return;
          if (!ok) {
            lost();
            return;
          }
          clearTimeout(cutoff);
          schedule(attempt);
        },
        () => {
          if (stopped) return;
          logger.warn("agent_installation_renew_failed", { agentId: lease.agentId });
          // Retry transient errors without moving the original hard deadline.
          timer = setTimeout(renew, retryMs);
          timer.unref();
        },
      );
    };
    timer = setTimeout(renew, Math.max(0, renewMs - elapsed));
    timer.unref();
  };
  socket.once("disconnect", stop);
  schedule(started);
}
