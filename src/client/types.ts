import type { ConfigValue, ConfigValueType } from "../domain/config";
import type { EvaluationReason } from "../domain/evaluation";

export interface ConfigSummary {
  id: string;
  key: string;
  name: string;
  description: string;
  valueType: ConfigValueType;
  enabled: boolean;
  value: ConfigValue;
  offValue: ConfigValue;
  ownerTeam: string;
  tags: string[];
  status: "active" | "archived";
  version: number;
  updatedAt: string;
  effective: { enabled: boolean; value: ConfigValue | null; reason: EvaluationReason };
}
