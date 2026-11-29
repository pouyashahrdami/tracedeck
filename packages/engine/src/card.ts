export interface LLMRequest {
  system: string;
  user: string;
}

export interface LLMProvider {
  id: string;
  complete(req: LLMRequest): Promise<string>;
}

export interface Relation {
  unit: string;
  role: "calls" | "calledBy";
  note: string;
}

export interface CardInput {
  name: string;
  source: string;
  note: string;
}

export interface CardOutput {
  type: string;
  description: string;
}

export interface Card {
  summary: string;
  purpose: string;
  problemSolved: string;
  sideEffects: string[];
  relations: Relation[];
  criticalityReason: string;
  gotchas: string[];
  /** 0-1, self-reported by the model */
  confidence: number;
  inputs?: CardInput[];
  outputs?: CardOutput;
  effects?: string[];
}
