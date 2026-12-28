import {
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  DeleteItemCommand,
  UpdateItemCommand,
  ConditionalCheckFailedException,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";
import session, { SessionData } from "express-session";
import { config } from "./configService";

interface DynamoSession {
  sid: string;
  data: string;
  expiresAt: number;
}

export class DynamoSessionStore extends session.Store {
  private tableName = `${config.database.tablePrefix ?? ""}SessionTable`;
  private client: DynamoDBClient;
  private ttlSeconds: number;

  constructor() {
    super();
    this.ttlSeconds = config.server.sessionTtlSeconds;

    this.client = new DynamoDBClient(
      config.database.useLocalDynamoDB
        ? {
            endpoint: "http://localhost:8000",
            region: "local",
            credentials: {
              accessKeyId: "dummy",
              secretAccessKey: "dummy",
            },
          }
        : { region: config.storage.awsRegion },
    );
  }

  async get(
    sid: string,
    cb: (err?: Error | null, session?: SessionData | null) => void,
  ) {
    try {
      const res = await this.client.send(
        new GetItemCommand({
          TableName: this.tableName,
          ConsistentRead: true,
          Key: marshall({ sid }),
        }),
      );
      if (!res.Item) {
        cb(null, null);
        return;
      }
      const item = unmarshall(res.Item) as DynamoSession;
      if (
        !Number.isFinite(item.expiresAt) ||
        item.expiresAt <= Math.floor(Date.now() / 1000)
      ) {
        cb(null, null);
        return;
      }
      const json: SessionData = JSON.parse(item.data);
      json.cookie.originalMaxAge = this.ttlSeconds * 1000;
      cb(null, json);
    } catch (err) {
      cb(err as Error);
    }
  }

  async set(
    sid: string,
    sessionData: SessionData,
    cb: (err?: Error | null) => void = () => {},
  ) {
    try {
      const expiresAt = Math.floor(Date.now() / 1000) + this.ttlSeconds;
      await this.client.send(
        new PutItemCommand({
          TableName: this.tableName,
          Item: marshall({
            sid,
            data: JSON.stringify(sessionData),
            expiresAt,
          }),
        }),
      );
      cb();
    } catch (err) {
      cb(err as Error);
    }
  }

  async destroy(sid: string, cb: (err?: Error | null) => void = () => {}) {
    try {
      await this.client.send(
        new DeleteItemCommand({
          TableName: this.tableName,
          Key: marshall({ sid }),
        }),
      );
      cb();
    } catch (err) {
      cb(err as Error);
    }
  }

  async touch(
    sid: string,
    _sessionData: SessionData,
    cb: (err?: Error | null) => void = () => {},
  ) {
    // An older request must not restore a signed-out session or overwrite refreshed tokens.
    const now = Math.floor(Date.now() / 1000);
    try {
      await this.client.send(
        new UpdateItemCommand({
          TableName: this.tableName,
          Key: marshall({ sid }),
          UpdateExpression: "SET expiresAt = :next",
          ConditionExpression: "expiresAt > :now AND expiresAt <= :next",
          ExpressionAttributeValues: marshall({
            ":now": now,
            ":next": now + this.ttlSeconds,
          }),
        }),
      );
      cb();
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) cb();
      else cb(err as Error);
    }
  }
}
