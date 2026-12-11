/** Bind a write to the saved access state the caller authorized. */
export function meetingAccessVersionCondition(
  expected: number | undefined,
  names: Record<string, string>,
  values: Record<string, unknown>,
): string | undefined {
  if (expected === undefined) return;
  names["#accessVersion"] = "accessVersion";
  values[":expectedAccessVersion"] = expected;
  return expected === 0
    ? "(attribute_not_exists(#accessVersion) OR #accessVersion = :expectedAccessVersion)"
    : "#accessVersion = :expectedAccessVersion";
}
