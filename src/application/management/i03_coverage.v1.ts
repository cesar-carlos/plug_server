/** I03 hub coverage contract. Does not mount /management/* or close H066. */

export const GESTAO_I03_HUB_COVERAGE = {
  task: "I03",
  managementRoutesMounted: false,
  h066Closed: false,
  firstFunctionalDelivery: false,
  integralAcceptance: false,
  productionNoop: true,
  skipIsNotPass: true,
  updateReturn: "skip",
  updateReturnReason:
    "Imagem CI e expansão online em duas versões ausentes. I03 não inicia migração no startup nem publica.",
  reservationsNotClosed: [
    "V05_PIN_H016_IGNORES_ATTEMPT_ID",
    "V23_POSTGRES",
    "PRISMA_TWO_REPLICAS",
    "H066_NOT_CLOSED",
    "F04_HUB_RPC_503",
    "F07_IO_HOMOLOGATION_OFF",
    "LIVE_SOCKET_ABSENT",
    "F08_REAL_ENGINES_DEFERRED",
    "R020_FINGERPRINT_INCOMPLETE",
    "F10_WINDOWS_PLUG_AGENTE",
    "UNIQUE_PROOF_HASH",
  ],
} as const;

export type GestaoI03HubCoverage = typeof GESTAO_I03_HUB_COVERAGE;
