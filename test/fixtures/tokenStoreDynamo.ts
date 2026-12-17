class TokenStoreCommand {
  constructor(readonly input: unknown) {}
}

class GetItemCommand extends TokenStoreCommand {}
class PutItemCommand extends TokenStoreCommand {}
class DeleteItemCommand extends TokenStoreCommand {}

export function mockTokenStoreDynamo() {
  const sendMock = jest.fn();
  jest.doMock("@aws-sdk/client-dynamodb", () => ({
    DynamoDBClient: class DynamoDBClient {
      send = sendMock;
    },
    GetItemCommand,
    PutItemCommand,
    DeleteItemCommand,
  }));
  return sendMock;
}
