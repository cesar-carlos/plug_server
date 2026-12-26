import {
  commandOutcomeUnknown,
  sqlOutcomeUnknown,
} from "../../../shared/errors/uncertain_delivery";
import { actionIoErrorDetails } from "../../../shared/utils/action_io_error_details";

export interface HttpErrorResponseBody {
  readonly success: false;
  readonly message: string;
  readonly code: string;
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details?: unknown;
  };
  readonly details?: unknown;
  readonly issues?: ReadonlyArray<{ readonly field: string; readonly message: string }>;
  readonly requestId?: string;
}

const publicDetails = (code: string, details: unknown, expose: boolean): unknown => {
  if (code === "SERVICE_UNAVAILABLE" && details === commandOutcomeUnknown)
    return commandOutcomeUnknown;
  if (code === "SQL_OPERATION_OUTCOME_UNKNOWN") return sqlOutcomeUnknown;
  if (
    code.startsWith("ACTION_") ||
    code === "OUTPUT_EXPIRED" ||
    code === "CAPABILITY_UNAVAILABLE"
  ) {
    const safe = actionIoErrorDetails(details);
    return Object.keys(safe).length > 0 ? safe : undefined;
  }
  return expose ? details : undefined;
};

export const buildHttpErrorResponseBody = (input: {
  readonly code: string;
  readonly message: string;
  readonly requestId?: string | undefined;
  readonly details?: unknown | undefined;
  readonly exposeDetails?: boolean | undefined;
  readonly issues?: ReadonlyArray<{ readonly field: string; readonly message: string }> | undefined;
}): HttpErrorResponseBody => {
  const exposedDetails = publicDetails(input.code, input.details, input.exposeDetails === true);
  const validationDetails = input.issues !== undefined ? { issues: input.issues } : undefined;
  const errorDetails = validationDetails ?? exposedDetails;

  return {
    success: false,
    message: input.message,
    code: input.code,
    error: {
      code: input.code,
      message: input.message,
      ...(errorDetails !== undefined ? { details: errorDetails } : {}),
    },
    ...(exposedDetails !== undefined ? { details: exposedDetails } : {}),
    ...(input.issues !== undefined ? { issues: input.issues } : {}),
    ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
  };
};
