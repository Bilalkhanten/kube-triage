import type { Evidence, EvidenceGap, InvestigationScope } from "./schemas.js";

export interface CollectOptions {
  signal?: AbortSignal;
  /**
   * For a connector that can still return evidence although part of it could not be read. The
   * report shows each gap, so missing evidence is not read as absence of a problem.
   */
  reportGap?(gap: Omit<EvidenceGap, "source">): void;
}

/**
 * A connector is a read-only adapter to one data source.
 * It must never mutate the system it observes.
 */
export interface Connector {
  readonly name: string;
  collect(scope: InvestigationScope, options?: CollectOptions): Promise<Evidence[]>;
}
