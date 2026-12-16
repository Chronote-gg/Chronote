import type { ConditionCheck, Put } from "@aws-sdk/client-dynamodb";
import { marshall } from "@aws-sdk/util-dynamodb";
import type { GuildSubscription } from "../types/db";
import { historicalOfferImportKey } from "../types/historicalOfferImport";
import { historyWriterBoundaryKey } from "../types/historyWriterBoundary";
import type { IntroOfferAuthority } from "../types/introOfferAuthority";
import { offerUsageKey, type OfferUsage } from "../types/offerUsage";
import { renewalRecoveryCurrentKey } from "../types/renewalRecovery";
import { tableName } from "./dynamoClient";

// Purchase control records deliberately use a non-guild namespace and never enter
// SubscriptionRepository. No TTL: an unknown provider outcome must remain blocked.
export const purchaseRecordKey = (guildId: string) => {
  if (!/^\d{17,20}$/.test(guildId))
    throw new Error("Invalid purchase guild ID");
  return `PURCHASE#${guildId}`;
};

export function subscriptionRevisionFields(
  pointer: GuildSubscription | undefined,
) {
  const names: Record<string, string> = { "#guildId": "guildId" };
  const values: Record<string, string> = {};
  const conditions = [
    pointer ? "attribute_exists(#guildId)" : "attribute_not_exists(#guildId)",
  ];
  if (pointer)
    for (const key of ["stripeSubscriptionId", "stripeSyncRevision"] as const) {
      names[`#${key}`] = key;
      if (pointer[key] === undefined)
        conditions.push(`attribute_not_exists(#${key})`);
      else {
        conditions.push(`#${key} = :${key}`);
        values[`:${key}`] = pointer[key];
      }
    }
  return { conditions, names, values };
}

export function subscriptionRevisionFence(
  guildId: string,
  pointer: GuildSubscription | undefined,
) {
  const { conditions, names, values } = subscriptionRevisionFields(pointer);
  return {
    TableName: tableName("GuildSubscriptionTable"),
    Key: marshall({ guildId }),
    ConditionExpression: conditions.join(" AND "),
    ExpressionAttributeNames: names,
    ...(Object.keys(values).length
      ? { ExpressionAttributeValues: marshall(values) }
      : {}),
  };
}

export function historicalRevisionFence(
  key: string,
  revision: string | undefined,
): ConditionCheck {
  return {
    TableName: tableName("GuildSubscriptionTable"),
    Key: marshall({ guildId: key }),
    ConditionExpression: revision
      ? "#revision = :revision"
      : "attribute_not_exists(#guildId)",
    ExpressionAttributeNames: revision
      ? { "#revision": "revision" }
      : { "#guildId": "guildId" },
    ...(revision
      ? { ExpressionAttributeValues: marshall({ ":revision": revision }) }
      : {}),
  };
}

export function renewalRecoveryFence(guildId: string): ConditionCheck {
  return {
    TableName: tableName("GuildSubscriptionTable"),
    Key: marshall({ guildId: renewalRecoveryCurrentKey(guildId) }),
    ConditionExpression: "attribute_not_exists(guildId) OR #blocking = :no",
    ExpressionAttributeNames: { "#blocking": "blocking" },
    ExpressionAttributeValues: marshall({ ":no": false }),
  };
}

export function billingPutCondition(
  expected: { revision: string } | undefined,
): Pick<
  Put,
  | "ConditionExpression"
  | "ExpressionAttributeNames"
  | "ExpressionAttributeValues"
> {
  return {
    ConditionExpression: expected
      ? "#revision = :revision"
      : "attribute_not_exists(#guildId)",
    ExpressionAttributeNames: expected
      ? { "#revision": "revision" }
      : { "#guildId": "guildId" },
    ...(expected
      ? {
          ExpressionAttributeValues: marshall({
            ":revision": expected.revision,
          }),
        }
      : {}),
  };
}

export function offerUsagePut(
  next: OfferUsage,
  expected: OfferUsage | undefined,
): Put {
  return {
    TableName: tableName("GuildSubscriptionTable"),
    Item: marshall({
      ...next,
      guildId: offerUsageKey(next.guildId, next.offerId, next.mode),
      serverId: next.guildId,
    }),
    ...billingPutCondition(expected),
  };
}

export function offerAuthorityFences(
  authority: IntroOfferAuthority | undefined,
): { ConditionCheck: ConditionCheck }[] {
  if (!authority) return [];
  return [
    {
      ConditionCheck: {
        ...historicalRevisionFence(
          historicalOfferImportKey(
            authority.guildId,
            authority.offerId,
            authority.mode,
            authority.accountId,
          ),
          authority.coverageRevision,
        ),
        ConditionExpression:
          "#revision = :revision AND #state = :state AND #boundary = :boundary",
        ExpressionAttributeNames: {
          "#revision": "revision",
          "#state": "state",
          "#boundary": "writerBoundaryRevision",
        },
        ExpressionAttributeValues: marshall({
          ":revision": authority.coverageRevision,
          ":state": "unused",
          ":boundary": authority.boundaryRevision,
        }),
      },
    },
    {
      ConditionCheck: {
        ...historicalRevisionFence(
          historyWriterBoundaryKey(authority.accountId, authority.mode),
          authority.boundaryRevision,
        ),
        ConditionExpression:
          "#revision = :revision AND #state = :state AND #deployment.#image = :image",
        ExpressionAttributeNames: {
          "#revision": "revision",
          "#state": "state",
          "#deployment": "deployment",
          "#image": "imageDigest",
        },
        ExpressionAttributeValues: marshall({
          ":revision": authority.boundaryRevision,
          ":state": "verified",
          ":image": authority.writerImageDigest,
        }),
      },
    },
  ];
}
