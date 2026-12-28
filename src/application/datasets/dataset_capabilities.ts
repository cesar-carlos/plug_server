import {
  capabilityReason,
  capabilityUnavailable,
} from "../../shared/errors/capability_unavailable";
import { isRecord } from "../../shared/utils/rpc_types";

/** Older PostgreSQL peers can still page via the ordinary bridge. */
export function assertDatasetCapabilities(caps: Record<string, unknown> | null): void {
  const extensions = isRecord(caps?.extensions) ? caps.extensions : {};
  for (const name of ["sqlReadOnly", "sqlGuardedPagination", "sourceIdentity"]) {
    if (extensions[name] !== 1)
      throw capabilityUnavailable(name + " v1", capabilityReason(extensions[name]));
  }
}
