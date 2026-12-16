/** @jest-environment node */
import { historicalMonthlyInvoiceFixture } from "../fixtures/historicalOfferInvoice";
import {
  historicalInvoiceInventory,
  historicalScanScope,
} from "../fixtures/offerHistory";
import { writerDeploymentFixture } from "../fixtures/offerWriter";
import { importHistoricalOffers } from "../../src/services/historicalOfferImportService";
import { getMockStore, resetMockStore } from "../../src/repositories/mockStore";
import { historyWriterBoundaryKey } from "../../src/types/historyWriterBoundary";
import { historyWriterBoundaryFixture } from "../fixtures/historyWriterBoundary";
const scope = historicalScanScope();
function fixture() {
  const { stripe } = historicalInvoiceInventory(scope.accountId);
  jest
    .spyOn(stripe.checkout.sessions, "list")
    .mockResolvedValue({ data: [], has_more: false } as never);
  const boundary = historyWriterBoundaryFixture();
  const { ecs } = writerDeploymentFixture(boundary.deployment);
  return { stripe, boundary, input: { stripe, ecs, scope } };
}

function seedWriterBoundary(
  boundary: ReturnType<typeof historyWriterBoundaryFixture>,
) {
  getMockStore().historyWriterBoundaries.set(
    historyWriterBoundaryKey(scope.accountId, scope.mode),
    boundary,
  );
}

function originalWithRenewal() {
  const original = historicalMonthlyInvoiceFixture();
  const cycle = structuredClone(original.invoice);
  cycle.id = "in-cycle";
  cycle.created = 700;
  cycle.billing_reason = "subscription_cycle";
  cycle.status_transitions.paid_at = 701;
  cycle.lines.data[0].invoice = cycle.id;
  return { original, cycle };
}

function mockRenewalHistory(
  f: ReturnType<typeof fixture>,
  original: ReturnType<typeof historicalMonthlyInvoiceFixture>,
  cycle: typeof original.invoice,
) {
  jest.mocked(f.stripe.invoices.list).mockResolvedValue({
    data: [cycle, original.invoice],
    has_more: false,
  } as never);
  jest
    .spyOn(f.stripe.invoices, "retrieve")
    .mockImplementation(
      async (id) => (id === cycle.id ? cycle : original.invoice) as never,
    );
  jest
    .spyOn(f.stripe.prices, "retrieve")
    .mockResolvedValue(original.price as never);
}

beforeEach(() => {
  resetMockStore();
  getMockStore().subscriptions.delete(scope.guildId);
});
afterEach(() => jest.restoreAllMocks());
test("default dry-run does not write history or usage", async () => {
  const f = fixture();
  const result = await importHistoricalOffers(f.input);
  expect(result.scope).toEqual(scope);
  expect(result.runId).toBeTruthy();
  expect(result.unresolved).toEqual({ invoices: [], checkouts: [] });
  expect(
    result.outcomes.every(
      (o) => o.state === "unresolved" && o.write === "dry_run",
    ),
  ).toBe(true);
  expect(getMockStore().historicalOfferImports.size).toBe(0);
  expect(getMockStore().offerUsages.size).toBe(0);
});
test("verified deployment and complete native inventories close unused coverage without fabricated usage", async () => {
  const f = fixture();
  seedWriterBoundary(f.boundary);
  const result = await importHistoricalOffers({ ...f.input, apply: true });
  expect(
    result.outcomes.every((o) => o.state === "unused" && o.write === "applied"),
  ).toBe(true);
  expect(getMockStore().historicalOfferImports.size).toBe(2);
  expect(getMockStore().offerUsages.size).toBe(0);
});
test("an older payable Checkout prevents unused closure even with a verified deployment", async () => {
  const f = fixture();
  seedWriterBoundary(f.boundary);
  jest.mocked(f.stripe.checkout.sessions.list).mockResolvedValue({
    data: [
      {
        id: "old",
        created: 500,
        livemode: false,
        status: "open",
        metadata: {
          guild_id: scope.guildId,
          intro_offer_id: "basic_intro_v1",
        },
        invoice: null,
        subscription: null,
      },
    ],
    has_more: false,
  } as never);
  const result = await importHistoricalOffers({ ...f.input, apply: true });
  expect(result.outcomes.every((o) => o.state === "unresolved")).toBe(true);
  expect(result.unresolvedCheckouts).toBe(1);
});

test.each(["discounted", "regular"])(
  "monthly paid original with a %s renewal preserves annual eligibility",
  async (kind) => {
    const f = fixture();
    const { original, cycle } = originalWithRenewal();
    cycle.lines.data[0].period = { start: 700, end: 900 };
    if (kind === "regular") {
      cycle.discounts = [];
      cycle.total_discount_amounts = [];
      cycle.lines.data[0].discount_amounts = [];
      cycle.amount_paid = 1000;
    }
    seedWriterBoundary(f.boundary);
    mockRenewalHistory(f, original, cycle);
    const result = await importHistoricalOffers({ ...f.input, apply: true });
    expect(result.outcomes).toMatchObject([
      { offerId: "basic_intro_v1", state: "used", write: "applied" },
      { offerId: "basic_annual_intro_v1", state: "unused", write: "applied" },
    ]);
    expect(result.unresolvedInvoices).toBe(0);
    expect(result.assessedReferences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "settled",
          invoiceId: "in-first",
          originalOperationId: "original",
          subscriptionId: "sub",
        }),
        expect.objectContaining({
          kind: "covered_cycle",
          invoiceId: "in-cycle",
          originalInvoiceId: "in-first",
        }),
      ]),
    );
    expect(result.outcomes[1].coverage).toMatchObject({
      boundaryRevision: f.boundary.revision,
      proposedRevision: expect.any(String),
    });
  },
);
test("a paid cycle after an unpaid void cannot establish unused closure", async () => {
  const f = fixture();
  const { original, cycle } = originalWithRenewal();
  Object.assign(original.invoice, {
    status: "void",
    amount_paid: 0,
    status_transitions: { paid_at: null, voided_at: 501 },
  });
  seedWriterBoundary(f.boundary);
  mockRenewalHistory(f, original, cycle);
  jest.spyOn(f.stripe.subscriptions, "retrieve").mockResolvedValue({
    id: "sub",
    customer: "cus",
    livemode: false,
    status: "incomplete_expired",
  } as never);
  const result = await importHistoricalOffers(f.input);
  expect(
    result.outcomes.every((outcome) => outcome.state === "unresolved"),
  ).toBe(true);
});
