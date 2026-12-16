export const isConditionalCheckFailed = (error: unknown) =>
  (error as { name?: string }).name === "ConditionalCheckFailedException";
