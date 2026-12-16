// Only object identity crosses this local boundary. A client cannot forge the
// exemption by copying a method, request ID or payload field. ACK retries emit
// the same frame; serialized/forwarded requests conservatively count as usage.
const pulls = new WeakSet<object>();
const frames = new WeakSet<object>();

export function markRegistrationPull(command: object): void {
  pulls.add(command);
}

export function markRegistrationFrame(command: object, frame: object): void {
  if (pulls.delete(command)) frames.add(frame);
}

export function isRegistrationFrame(frame: unknown): boolean {
  return typeof frame === "object" && frame !== null && frames.has(frame);
}
