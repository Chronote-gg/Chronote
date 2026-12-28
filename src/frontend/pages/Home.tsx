import homeStyles from "../features/home/Landing.module.css";
import { Landing } from "../features/home/Landing";
import SiteFooter from "../components/SiteFooter";
import { useIntroOfferExpiry } from "../hooks/useIntroOfferExpiry";
import { useEffect, useMemo, useState } from "react";
import { useIntroOfferExposure } from "../hooks/useIntroOfferExposure";
import {
  Alert,
  Button,
  Container,
  Group,
  Paper,
  SegmentedControl,
  Stack,
  Table,
  Text,
  Title,
  useMantineTheme,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useNavigate } from "@tanstack/react-router";
import AddToDiscordButton from "../components/AddToDiscordButton";
import BasicIntroTerms from "../components/BasicIntroTerms";
import IntroPriceComparison from "../components/IntroPriceComparison";
import PricingCard from "../components/PricingCard";
import classes from "./UpgradeServerSelect.module.css";
import { trpc } from "../services/trpc";
import { track } from "../services/analytics";
import { DISCORD_MEETING_LENGTHS } from "../../constants";
import type { BillingInterval, PaidTier } from "../../types/pricing";
import {
  buildPaidPlanLookup,
  formatPlanPrice,
  resolveIntroOffer,
  introOfferPrice,
  resolvePaidPlan,
} from "../utils/pricing";

const PRICING_TABLE_MIN_WIDTH = 560;
const RECOMMENDED_TIER_TINT = "rgba(111, 117, 255, 0.08)";

type PricingRow = {
  label: string;
  free: string;
  basic: string;
  pro: string;
};

const PLAN_NAMES = { free: "Free", basic: "Basic", pro: "Pro" };

const PRICING_ROWS: PricingRow[] = [
  {
    label: "Recording",
    free: "4 hours a week",
    basic: "20 hours a week",
    pro: "No weekly limit",
  },
  {
    label: "Longest meeting",
    ...DISCORD_MEETING_LENGTHS,
  },
  {
    label: "Ask searches",
    free: "All accessible meetings",
    basic: "All accessible meetings",
    pro: "All accessible meetings",
  },
  {
    label: "Text to speech",
    free: "50 a month",
    basic: "1,000 a month",
    pro: "Unlimited",
  },
  {
    label: "Live voice",
    free: "No",
    basic: "Yes",
    pro: "Yes",
  },
];

const recommendedCell = { backgroundColor: RECOMMENDED_TIER_TINT };

export default function Home() {
  useEffect(() => {
    if (window.location.hash === "#plans")
      document.getElementById("plans")?.scrollIntoView();
  }, []);
  return (
    <div className={homeStyles.website}>
      <Landing />
      <section
        id="plans"
        aria-label="Plans"
        className={homeStyles.plansSection}
      >
        <HomePricing />
      </section>
      <footer>
        <SiteFooter />
      </footer>
    </div>
  );
}

function HomePricing() {
  const navigate = useNavigate();
  const theme = useMantineTheme();
  const showCards = !useMediaQuery(`(min-width: ${theme.breakpoints.sm})`);
  const [billingInterval, setBillingInterval] =
    useState<BillingInterval>("month");
  const pricingQuery = trpc.pricing.plans.useQuery(undefined, {
    staleTime: 1000 * 60 * 5,
  });
  const liveOffers = useIntroOfferExpiry(pricingQuery.data, () =>
    pricingQuery.refetch(),
  );
  const paidPlans = useMemo(
    () => pricingQuery.data?.plans ?? [],
    [pricingQuery.data],
  );
  const planLookup = useMemo(() => buildPaidPlanLookup(paidPlans), [paidPlans]);
  // Offer annual billing only when every paid tier has an annual price.
  const hasAnnualPlans = (["basic", "pro"] as const).every((tier) =>
    Boolean(planLookup[tier]?.year),
  );
  const basicPlan = resolvePaidPlan(planLookup, "basic", billingInterval);
  const proPlan = resolvePaidPlan(planLookup, "pro", billingInterval);
  const offer = resolveIntroOffer(
    billingInterval === "year"
      ? liveOffers.annualIntroOffer
      : liveOffers.introOffer,
    basicPlan,
  );

  const basicDisabled = !basicPlan || offer.status === "unavailable";
  const startUpgrade = (plan: PaidTier) => {
    track("pricing_cta_clicked", { plan, interval: billingInterval });
    navigate({
      to: "/upgrade/select-server",
      search: { plan, interval: billingInterval, source: "homepage_pricing" },
    });
  };
  useIntroOfferExposure({
    offer: offer.status === "available" ? offer.id : "none",
    entry: "homepage_pricing",
    surface: "homepage_pricing",
    observationKey: showCards ? "cards" : "table",
  });

  return (
    <Container size={900} pt={{ base: 28, md: 44 }} pb={32}>
      <Stack gap="xl">
        <Stack gap="md">
          <Group justify="space-between" gap="md" className={homeStyles.period}>
            <Title order={2} fz={28} fw={600}>
              Pricing
            </Title>
            <SegmentedControl
              value={billingInterval}
              onChange={(value) =>
                setBillingInterval(value === "year" ? "year" : "month")
              }
              data={[
                { label: "Monthly", value: "month" },
                {
                  label: "Annual",
                  value: "year",
                  disabled: !hasAnnualPlans,
                },
              ]}
              size="xs"
              aria-label="Billing period"
              data-testid="home-billing-period"
              classNames={{
                root: classes.billingPeriod,
                control: classes.control,
                label: classes.label,
              }}
            />
          </Group>
          <Text size="sm" c="dimmed">
            Per server, not per member.
          </Text>
          {offer.status === "unavailable" && (
            <Alert title="Basic offer unavailable" color="yellow">
              <Stack gap="sm">
                <Text size="sm">
                  We couldn't check the current offer. Retry to continue with
                  Basic.
                </Text>
                <Button
                  size="sm"
                  variant="light"
                  loading={pricingQuery.isFetching}
                  onClick={() => void pricingQuery.refetch()}
                >
                  Retry Basic offer
                </Button>
              </Stack>
            </Alert>
          )}
          {showCards ? (
            <Stack gap="md" data-testid="home-pricing-cards">
              {(["free", "basic", "pro"] as const).map((tier) => (
                <PricingCard
                  key={tier}
                  name={PLAN_NAMES[tier]}
                  price={
                    tier === "free"
                      ? "$0"
                      : tier === "basic"
                        ? introOfferPrice(offer, basicPlan, billingInterval)
                        : formatPlanPrice(proPlan, billingInterval)
                  }
                  description="Per server, not per member."
                  features={PRICING_ROWS.map(
                    (row) => `${row.label}: ${row[tier]}`,
                  )}
                  highlighted={tier === "basic"}
                  billingLabel={
                    tier === "free"
                      ? "Always free"
                      : billingInterval === "year"
                        ? "Billed yearly"
                        : "Billed monthly"
                  }
                  introOffer={tier === "basic" ? offer : undefined}
                  terms={
                    tier === "basic" ? (
                      <BasicIntroTerms offer={offer} />
                    ) : undefined
                  }
                  cta={
                    tier === "free"
                      ? undefined
                      : `Upgrade to ${PLAN_NAMES[tier]}`
                  }
                  ctaDisabled={tier === "basic" ? basicDisabled : !proPlan}
                  ctaProps={
                    tier === "free"
                      ? undefined
                      : {
                          variant: tier === "basic" ? "filled" : "outline",
                          className:
                            tier === "basic"
                              ? homeStyles.primaryPlan
                              : undefined,
                          onClick: () => startUpgrade(tier),
                          "data-testid": `home-cta-${tier}`,
                        }
                  }
                  testId={`home-plan-${tier}`}
                />
              ))}
            </Stack>
          ) : (
            <Paper withBorder radius="lg" p="md">
              <Table.ScrollContainer
                minWidth={PRICING_TABLE_MIN_WIDTH}
                data-testid="home-pricing-scroll"
                type="native"
              >
                <Table verticalSpacing="xs" horizontalSpacing="md" fz="sm">
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Features</Table.Th>
                      <Table.Th>Free</Table.Th>
                      <Table.Th style={recommendedCell}>Basic</Table.Th>
                      <Table.Th>Pro</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    <Table.Tr>
                      <Table.Td c="dimmed">Price</Table.Td>
                      <Table.Td fw={700} fz="lg">
                        $0
                      </Table.Td>
                      <Table.Td fw={700} fz="lg" style={recommendedCell}>
                        <IntroPriceComparison offer={offer} />
                        {introOfferPrice(offer, basicPlan, billingInterval)}
                      </Table.Td>
                      <Table.Td fw={700} fz="lg">
                        {formatPlanPrice(proPlan, billingInterval)}
                      </Table.Td>
                    </Table.Tr>
                    {PRICING_ROWS.map((row) => (
                      <Table.Tr key={row.label}>
                        <Table.Td c="dimmed">{row.label}</Table.Td>
                        <Table.Td>{row.free}</Table.Td>
                        <Table.Td style={recommendedCell}>{row.basic}</Table.Td>
                        <Table.Td>{row.pro}</Table.Td>
                      </Table.Tr>
                    ))}
                    <Table.Tr>
                      <Table.Td />
                      <Table.Td />
                      <Table.Td style={recommendedCell}>
                        <BasicIntroTerms offer={offer} />
                        <Button
                          size="sm"
                          radius="md"
                          fw={600}
                          aria-label="Upgrade to Basic"
                          className={homeStyles.primaryPlan}
                          data-testid="home-cta-basic"
                          disabled={basicDisabled}
                          onClick={() => startUpgrade("basic")}
                        >
                          Upgrade
                        </Button>
                      </Table.Td>
                      <Table.Td>
                        <Button
                          size="sm"
                          radius="md"
                          variant="default"
                          aria-label="Upgrade to Pro"
                          data-testid="home-cta-pro"
                          disabled={!proPlan}
                          onClick={() => startUpgrade("pro")}
                        >
                          Upgrade
                        </Button>
                      </Table.Td>
                    </Table.Tr>
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </Paper>
          )}
        </Stack>

        <Group justify="center">
          <AddToDiscordButton
            className={homeStyles.join}
            location="footer-cta"
          />
        </Group>
      </Stack>
    </Container>
  );
}
