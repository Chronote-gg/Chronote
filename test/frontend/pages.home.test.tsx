import React from "react";
import { beforeEach, describe, expect, test } from "@jest/globals";
import { screen, within } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import {
  authState,
  guildState,
  renderWithMantine,
  resetFrontendMocks,
  setRouteSearch,
} from "./testUtils";
import { setBillingQuery, setPricingQuery } from "./mocks/trpc";
import Home from "../../src/frontend/pages/Home";
import Upgrade from "../../src/frontend/pages/Upgrade";
import {
  introPlans,
  monthlyIntroOffer,
  annualIntroOffer,
} from "../../src/frontend/pages/basicIntroFixtures";

describe("Home page", () => {
  beforeEach(() => {
    resetFrontendMocks();
    authState.state = "unauthenticated";
  });

  test("explains free and paid recording limits even without live prices", () => {
    setPricingQuery({ data: { plans: [] } });
    renderWithMantine(<Home />);
    expect(screen.getByTestId("home-hero")).toHaveTextContent(
      "Free · 90 minutes per meeting · 4 hours a week",
    );
    const summary = within(screen.getByRole("region", { name: "Plans" }));
    expect(
      summary.getByRole("heading", {
        name: "Record up to 4 hours per meeting",
      }),
    ).toBeVisible();
    expect(summary.getByText("20 hours a week")).toBeVisible();
    expect(summary.getByText("No weekly limit")).toBeVisible();
    expect(
      summary.getByText("One subscription covers your whole server."),
    ).toBeVisible();
    expect(summary.getByText("See pricing")).toBeVisible();
    expect(screen.queryByText("Pricing unavailable")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  test("leaves prices and introductory terms on the pricing page", () => {
    setPricingQuery({
      data: { plans: introPlans, introOffer: monthlyIntroOffer },
    });
    renderWithMantine(<Home />);
    expect(screen.queryByTestId("basic-intro-terms")).toBeNull();
    expect(screen.getByText("Pricing")).toBeVisible();
  });
});

describe("Pricing before Discord sign-in", () => {
  beforeEach(() => {
    resetFrontendMocks();
    authState.state = "unauthenticated";
  });
  test.each([
    ["month", "$6 / mo", "$24 / mo"],
    ["year", "$60 / yr", "$240 / yr"],
  ] as const)(
    "shows the public %s offer and regular Pro price",
    (interval, basic, pro) => {
      setRouteSearch({ source: "homepage_pricing", interval });
      setPricingQuery({
        data: {
          plans: introPlans,
          introOffer: monthlyIntroOffer,
          annualIntroOffer,
        },
      });
      renderWithMantine(<Upgrade />);
      expect(screen.getByTestId("upgrade-plan-basic")).toHaveTextContent(basic);
      expect(screen.getByTestId("upgrade-plan-pro")).toHaveTextContent(pro);
      expect(screen.getByTestId("basic-intro-terms")).toBeVisible();
    },
  );
  test("missing prices leave both plans unavailable", () => {
    setPricingQuery({ data: { plans: [] } });
    renderWithMantine(<Upgrade />);
    expect(screen.getAllByText("Pricing unavailable")).toHaveLength(2);
    for (const tier of ["Basic", "Pro"]) {
      expect(
        screen.getByRole("button", { name: "Continue with " + tier }),
      ).toBeDisabled();
    }
  });
  test("a server that already used an offer gets its own price after sign-in", () => {
    setPricingQuery({
      data: { plans: introPlans, introOffer: monthlyIntroOffer },
    });
    setRouteSearch({ serverId: "g1", source: "homepage_pricing" });
    const view = renderWithMantine(<Upgrade />);
    expect(screen.getByTestId("upgrade-plan-basic")).toHaveTextContent(
      "$6 / mo",
    );
    authState.state = "authenticated";
    guildState.guilds = [{ id: "g1", name: "Server", canManage: true }];
    setBillingQuery({
      data: {
        billingEnabled: true,
        tier: "free",
        status: "free",
        billingSource: "free",
        hasStripeBilling: false,
        introOffer: { status: "ineligible" },
      },
    });
    view.rerender(
      <MantineProvider>
        <Upgrade />
      </MantineProvider>,
    );
    expect(screen.queryByTestId("basic-intro-terms")).toBeNull();
    expect(screen.getByTestId("upgrade-plan-basic")).toHaveTextContent(
      "$10 / mo",
    );
    expect(
      screen.getByRole("button", { name: "Continue with Basic" }),
    ).toBeEnabled();
  });
});
