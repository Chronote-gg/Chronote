import {
  DynamoDBClient,
  TransactWriteItemsCommand,
  type TransactWriteItem,
} from "@aws-sdk/client-dynamodb";

export function mockOfferDynamo() {
  const send = jest.spyOn(DynamoDBClient.prototype, "send");
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue({} as never);
  });
  afterAll(() => send.mockRestore());
  function rejectNext(error: Error) {
    send.mockImplementationOnce(async () => {
      throw error;
    });
  }
  function transactionItems(): TransactWriteItem[] {
    const command = send.mock.calls[0][0];
    if (!(command instanceof TransactWriteItemsCommand))
      throw new Error("Wrong command");
    return command.input.TransactItems!;
  }
  return { send, rejectNext, transactionItems };
}
