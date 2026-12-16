import {
  CreateTableCommand,
  type DynamoDBClient,
} from "@aws-sdk/client-dynamodb";

export function createLocalStringKeyTable(
  client: DynamoDBClient,
  TableName: string,
  keys: readonly [string] | readonly [string, string],
) {
  return client.send(
    new CreateTableCommand({
      TableName,
      BillingMode: "PAY_PER_REQUEST",
      KeySchema: keys.map((AttributeName, index) => ({
        AttributeName,
        KeyType: index === 0 ? "HASH" : "RANGE",
      })),
      AttributeDefinitions: keys.map((AttributeName) => ({
        AttributeName,
        AttributeType: "S",
      })),
    }),
  );
}
