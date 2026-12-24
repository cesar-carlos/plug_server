import type { Ok } from "../../shared/errors/result";
import type { H03ErroV1 } from "./h03_contract.v1";

export type ManagementResult<T> = Ok<T> | { readonly ok: false; readonly error: H03ErroV1 };
export const managementError = (error: H03ErroV1) => ({ ok: false, error }) as const;
