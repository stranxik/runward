// Secondary port: the tool registry, as the core sees it. The orchestrator
// lists, looks up and invokes tools here; the middleware chain that applies
// logging, access control, cost and approval stays in the infrastructure.

import type { ToolDefinition, ToolRole } from "./tool.port.js";

// Suspension signal: returned (not thrown) by invoke() when an impactful tool
// needs an approval that is not available. Suspension is a normal outcome of
// a run, not an error. The tool did NOT execute.
export class SuspensionRequired {
  constructor(
    readonly tool: string,
    // Exact, already-validated tool arguments — what the approver decides on.
    readonly input: unknown,
    // Deterministic summary built by code from those arguments.
    readonly summary: string,
  ) {}
}

export function isSuspensionRequired(v: unknown): v is SuspensionRequired {
  return v instanceof SuspensionRequired;
}

export interface ToolRegistryPort {
  // Tools visible for a role: filtered before exposure to the model.
  listFor(role: ToolRole): ToolDefinition[];

  // Looks a tool up by name (e.g. to check its contract on a resumed run).
  find(name: string): ToolDefinition | undefined;

  // Validates the input, then invokes the tool through the guardrails.
  // Resolves to the tool output, or to SuspensionRequired. `approvalDecision`
  // is only set by a resumed run carrying the human decision.
  invoke(
    name: string,
    rawInput: unknown,
    callerRole: ToolRole,
    requestId: string,
    costMeter: { toolCalls: number },
    approvalDecision?: "approve" | "reject",
  ): Promise<unknown>;
}
