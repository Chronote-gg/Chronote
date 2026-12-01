import type { UnchangedFields } from "./meetingFinishRepository";
import { marshall } from "@aws-sdk/util-dynamodb";
import type { MeetingHistory } from "../types/db";

/**
 * Builds condition and update expressions with one shared name and value map.
 * Every attribute goes through a name alias because `finish`, `owner`, `status`
 * and `timestamp` are all DynamoDB reserved words.
 */
export class Expression {
  readonly names: Record<string, string> = {};
  readonly values: Record<string, unknown> = {};
  private nextValue = 0;
  path(...segments: string[]) {
    return segments
      .map((segment) => {
        this.names[`#${segment}`] = segment;
        return `#${segment}`;
      })
      .join(".");
  }
  value(value: unknown) {
    const alias = `:v${this.nextValue++}`;
    this.values[alias] = value;
    return alias;
  }
  list(values: readonly unknown[]) {
    return values.map((value) => this.value(value)).join(", ");
  }
  assignments(fields: Partial<MeetingHistory>) {
    return Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([field, value]) => `${this.path(field)} = ${this.value(value)}`)
      .join(", ");
  }
  attributes() {
    return {
      ExpressionAttributeNames: this.names,
      ...(Object.keys(this.values).length
        ? {
            ExpressionAttributeValues: marshall(this.values, {
              removeUndefinedValues: true,
            }),
          }
        : {}),
    };
  }
}

export const unchangedKeys = (unchanged: UnchangedFields | undefined) =>
  Object.keys(unchanged ?? {}).filter(
    (key): key is keyof UnchangedFields =>
      key === "updateDelivery" ||
      key === "contentRevision" ||
      key === "audioS3Key" ||
      key === "recordingJob",
  );

export function unchangedCondition(
  e: Expression,
  unchanged: UnchangedFields | undefined,
) {
  return unchangedKeys(unchanged)
    .map((key) => {
      const field = e.path(key);
      const value = unchanged?.[key];
      return value === undefined
        ? ` AND attribute_not_exists(${field})`
        : ` AND ${field} = ${e.value(value)}`;
    })
    .join("");
}
