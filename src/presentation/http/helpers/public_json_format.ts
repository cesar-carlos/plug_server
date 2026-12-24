/** F01 overlay: existing public review GET can return JSON without a second API. */

export const wantsPublicJson = (format: "json" | undefined): boolean => format === "json";
