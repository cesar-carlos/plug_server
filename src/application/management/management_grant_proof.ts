import { createHash, randomBytes } from "node:crypto";

const PROOF_PREFIX = "mgv1_";
const PROOF_BODY = /^[A-Za-z0-9_-]{43}$/;

export const MANAGEMENT_GRANT_PROOF_PREFIX = PROOF_PREFIX;

export const isJwtLike = (value: string): boolean => {
  const parts = value.split(".");
  return parts.length === 3 && parts.every((part) => part.length > 0);
};

export const createManagementGrantProof = (): string =>
  `${PROOF_PREFIX}${randomBytes(32).toString("base64url")}`;

export const hashManagementGrantProof = (proof: string): string =>
  createHash("sha256").update(proof).digest("hex");

export const assertOpaqueManagementGrantProof = (proof: string): boolean => {
  if (isJwtLike(proof)) {
    return false;
  }
  if (!proof.startsWith(PROOF_PREFIX)) {
    return false;
  }
  return PROOF_BODY.test(proof.slice(PROOF_PREFIX.length));
};

export const opaqueAccountRef = (principalType: string, principalId: string): string => {
  const digest = createHash("sha256")
    .update(`h03:${principalType}:${principalId}`)
    .digest("hex")
    .slice(0, 21);
  return `acct_${digest}`;
};
