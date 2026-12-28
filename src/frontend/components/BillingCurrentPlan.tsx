import {
  Badge,
  Group,
  List,
  Progress,
  SimpleGrid,
  Stack,
  Text,
  ThemeIcon,
} from "@mantine/core";
import { IconCheck, IconCreditCard } from "@tabler/icons-react";
import { DISCORD_MEETING_LENGTHS } from "../../constants";
import type { useBillingRenewal } from "../hooks/useBillingRenewal";
import {
  type BillingData,
  hasRenewalRecovery,
  isTerminalStripeHistory,
} from "../utils/billingManagement";
import { formatPlanPrice, type resolvePaidPlan } from "../utils/pricing";
import BillingPaymentHistory from "./BillingPaymentHistory";
import BillingRenewalStatus from "./BillingRenewalStatus";
import SubscriptionDetails from "./SubscriptionDetails";
import Surface from "./Surface";

type Benefit = {
  label: string;
  values: Record<BillingData["tier"], string>;
};

type BillingUsage = NonNullable<BillingData["usage"]>;

type BillingBaseProps = {
  serverName: string;
  usage?: BillingUsage | null;
};

type BillingPaidProps = BillingBaseProps & {
  data: BillingData;
  statusLabel: string;
  statusLine: string;
  busy: boolean;
  renewal: ReturnType<typeof useBillingRenewal>;
  onPortal: () => void;
  normalPrice: string | null;
};

const BENEFITS: Benefit[] = [
  {
    label: "Recording time per rolling week",
    values: { free: "4 hours", basic: "20 hours", pro: "No weekly limit" },
  },
  {
    label: "Max meeting length",
    values: DISCORD_MEETING_LENGTHS,
  },
  {
    label: "Ask history",
    values: {
      free: "All accessible meetings",
      basic: "All accessible meetings",
      pro: "All accessible meetings",
    },
  },
  {
    label: "Live voice mode",
    values: { free: "No", basic: "Yes", pro: "Yes" },
  },
  {
    label: "Priority features",
    values: { free: "Not included", basic: "Not included", pro: "Yes" },
  },
];

const formatUsageMinutes = (minutes: number) => {
  if (minutes >= 60) {
    const hours = minutes / 60;
    return `${hours.toFixed(hours % 1 === 0 ? 0 : 1)}h`;
  }
  return `${minutes}m`;
};

const recoveryStatusLabel = (data: BillingData, fallback: string) => {
  const status = data.renewalRecovery?.status;
  if (status === "canceled") return "Access ending";
  return status === "grace" || status === "reconciling"
    ? "Grace period"
    : fallback;
};
const formatStatusLabel = (status: string) =>
  status
    .split(/[_-\s]+/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

const formatStatusLine = (
  statusLabel: string,
  nextBillingDate?: string | null,
  cancellationAt?: string | null,
) =>
  cancellationAt
    ? `${statusLabel}, ends ${new Date(cancellationAt).toLocaleDateString()}`
    : nextBillingDate
      ? `${statusLabel} - next billing ${new Date(
          nextBillingDate,
        ).toLocaleDateString()}`
      : statusLabel;

const BillingUsageMeter = ({ usage }: { usage?: BillingUsage | null }) => {
  if (!usage?.limitMinutes || usage.limitMinutes <= 0) return null;
  const used = usage.usedMinutes ?? 0;
  const limit = usage.limitMinutes;
  const percent = Math.min(100, (used / limit) * 100);
  return (
    <Stack gap={4}>
      <Group justify="space-between" gap="xs">
        <Text size="sm" c="dimmed">
          Usage (rolling 7 days)
        </Text>
        <Text size="sm" fw={600}>
          {formatUsageMinutes(used)} / {formatUsageMinutes(limit)}
        </Text>
      </Group>
      <Progress value={percent} color="brand" size="sm" />
    </Stack>
  );
};

const BillingFreePanel = ({ serverName, usage }: BillingBaseProps) => (
  <Surface p="xl" data-testid="billing-current-plan">
    <Stack gap="sm">
      <Group gap="sm">
        <ThemeIcon color="brand" variant="light">
          <IconCreditCard size={18} />
        </ThemeIcon>
        <Text fw={600}>Current plan</Text>
      </Group>
      <Text size="lg" fw={700}>
        Free
      </Text>
      <Text size="sm" c="dimmed">
        Server: {serverName}
      </Text>
      <BillingUsageMeter usage={usage} />
    </Stack>
  </Surface>
);

const BillingPlanDescription = ({
  data,
  normalPrice,
  statusLine,
}: Pick<BillingPaidProps, "data" | "normalPrice" | "statusLine">) => {
  const isComped = data.billingSource === "manual_comp";
  const planName = formatStatusLabel(data.tier);
  const showRenewal = Boolean(data.hasStripeBilling);
  const expiryLine = data.activeGrant?.expiresAt
    ? `Comp runs through ${new Date(data.activeGrant.expiresAt).toLocaleDateString()}.`
    : "No payment required.";
  return (
    <>
      {isComped ? (
        <Stack gap={4}>
          <Text c="var(--mantine-color-text)" size="sm">
            Chronote has granted this server {planName} for free.{" "}
            {normalPrice
              ? `This is normally ${normalPrice}.`
              : "Regular pricing is unavailable right now."}
          </Text>
          <Text c="dimmed" size="sm">
            {expiryLine}
          </Text>
          {data.activeGrant?.publicNote ? (
            <Text size="sm">{data.activeGrant.publicNote}</Text>
          ) : null}
        </Stack>
      ) : !showRenewal && data.tier !== "free" ? (
        <Text c="dimmed" size="sm">
          {statusLine}
        </Text>
      ) : null}
    </>
  );
};

const showsLegacyRenewal = (data: BillingData) =>
  Boolean(data.hasStripeBilling) && !hasRenewalRecovery(data);

const BillingPlanPaymentStatus = ({ data }: Pick<BillingPaidProps, "data">) => {
  const progress =
    data.subscriptionDetails?.status === "available"
      ? data.subscriptionDetails.paymentProgress
      : undefined;
  return !hasRenewalRecovery(data) &&
    data.billingSource !== "manual_comp" &&
    progress &&
    progress !== "not_pending" ? (
    <SubscriptionDetails details={data.subscriptionDetails} />
  ) : null;
};

const BillingPaidPanel = ({
  data,
  serverName,
  statusLabel,
  statusLine,
  usage,
  busy,
  renewal,
  onPortal,
  normalPrice,
}: BillingPaidProps) => {
  const isComped = data.billingSource === "manual_comp";
  const planName = formatStatusLabel(data.tier);
  const renewalState =
    renewal.view?.state ??
    ({
      kind: "unavailable",
      knownEndsAt: data.cancellationAt ?? null,
    } as const);
  const showRenewal = showsLegacyRenewal(data);
  return (
    <Surface p="xl" data-testid="billing-current-plan">
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl">
        <Stack gap="md">
          <Stack gap="xs">
            <Group gap="sm">
              <ThemeIcon color="brand" variant="light">
                <IconCreditCard size={18} />
              </ThemeIcon>
              <Text fw={600}>Current plan</Text>
            </Group>
            <Group gap="sm" align="center">
              <Text size="lg" fw={700}>
                {planName}
              </Text>
              {(isComped || (!showRenewal && data.tier !== "free")) && (
                <Badge color={isComped ? "teal" : "brand"}>
                  {isComped
                    ? "Comped by Chronote"
                    : recoveryStatusLabel(data, statusLabel)}
                </Badge>
              )}
            </Group>
            <BillingPlanDescription
              data={data}
              normalPrice={normalPrice}
              statusLine={statusLine}
            />
            <Text size="sm" c="dimmed">
              Server: {serverName}
            </Text>
            {showRenewal ? (
              <BillingRenewalStatus
                state={renewalState}
                canManageBilling={renewal.view?.canManageBilling ?? false}
                busy={busy}
                onConfirm={renewal.onConfirm}
                onCheckStatus={renewal.onCheckStatus}
                onRetry={renewal.onRetry}
                onPortal={onPortal}
              />
            ) : null}
            <BillingPlanPaymentStatus data={data} />
            <BillingUsageMeter usage={usage} />
          </Stack>
        </Stack>

        <Stack gap="xs">
          <Text fw={600}>Included in this plan</Text>
          <List
            spacing="xs"
            size="sm"
            icon={
              <ThemeIcon color="brand" size={20}>
                <IconCheck size={12} />
              </ThemeIcon>
            }
          >
            {BENEFITS.map((benefit) => (
              <List.Item key={benefit.label}>
                {benefit.label}: {benefit.values[data.tier]}
              </List.Item>
            ))}
          </List>
        </Stack>
      </SimpleGrid>
    </Surface>
  );
};

function paymentHistory(
  data: BillingData,
  selectedGuildId: string | null,
  renewal: BillingPaidProps["renewal"],
  hasTerminalSubscription: boolean,
) {
  const firstYearPayment =
    data.subscriptionDetails?.status === "available"
      ? data.subscriptionDetails.firstYearPayment
      : null;
  const canViewReceipts =
    Boolean(selectedGuildId) && (renewal.view?.canManageBilling ?? false);
  const showHistory =
    data.hasStripeBilling &&
    Boolean(firstYearPayment || canViewReceipts || hasTerminalSubscription);
  return { firstYearPayment, canViewReceipts, showHistory };
}

export default function BillingCurrentPlan({
  data,
  serverName,
  isPortalPending,
  selectedGuildId,
  busy,
  onPortal: handlePortal,
  normalPlan,
  renewal,
}: {
  data: BillingData;
  serverName: string;
  isPortalPending: boolean;
  selectedGuildId: string | null;
  busy: boolean;
  onPortal: () => void;
  normalPlan: ReturnType<typeof resolvePaidPlan>;
  renewal: ReturnType<typeof useBillingRenewal>;
}) {
  const isFreeTier = data.tier === "free";
  const hasTerminalSubscription = isTerminalStripeHistory(data);
  const { firstYearPayment, canViewReceipts, showHistory } = paymentHistory(
    data,
    selectedGuildId,
    renewal,
    hasTerminalSubscription,
  );
  const statusLabel = formatStatusLabel(data.status);
  const statusLine = formatStatusLine(
    statusLabel,
    data.nextBillingDate,
    data.cancellationAt,
  );
  return (
    <>
      {isFreeTier && (!data.hasStripeBilling || hasTerminalSubscription) ? (
        <BillingFreePanel serverName={serverName} usage={data.usage} />
      ) : (
        <BillingPaidPanel
          data={data}
          serverName={serverName}
          statusLabel={statusLabel}
          statusLine={statusLine}
          usage={data.usage}
          busy={busy}
          renewal={renewal}
          onPortal={handlePortal}
          normalPrice={normalPlan ? formatPlanPrice(normalPlan, "month") : null}
        />
      )}
      {showHistory ? (
        <Surface p="md">
          <BillingPaymentHistory
            firstYearPayment={firstYearPayment}
            previousStatus={data.stripeStatus ?? data.status}
            canViewReceipts={canViewReceipts}
            onViewReceipts={handlePortal}
            busy={isPortalPending || busy}
          />
        </Surface>
      ) : null}
    </>
  );
}
