// Secondary port: observability, as the core sees it. Structured logs and
// cycle events, both carrying the request id. Redaction and output format
// belong to the implementation (src/infrastructure/observability/logger.ts).

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogContext {
  module?: string;
  requestId?: string;
  [key: string]: unknown;
}

export interface CycleEvent {
  requestId: string;
  step: string;
  data?: Record<string, unknown>;
}

// Injectable, so tests can capture lines instead of writing to stdout.
export interface Logger {
  log(level: LogLevel, message: string, ctx?: LogContext): void;
  // Cycle event: a step crossed by the orchestrator or a tool.
  emitCycleEvent(event: CycleEvent): void;
}
