/** @jest-environment node */
import { readFileSync } from "node:fs";
import { expect, test } from "@jest/globals";
import { parse } from "yaml";

const workflow = (name) =>
  parse(readFileSync(`.github/workflows/terraform-${name}.yml`, "utf8"));

test("each enabled Lambda is built once before saving the plan", () => {
  const steps = workflow("plan").jobs.plan.steps;
  const index = (name) => steps.findIndex((step) => step.name === name);
  const settings = index("Read Lambda package settings");
  expect(index("Write tfvars")).toBeLessThan(settings);
  expect(steps[settings].run).toContain(
    'get("ENABLE_SEARCH_PROJECTION", False)',
  );
  expect(steps[settings].run).toContain(
    'get("PRODUCTION_TUNNEL_STAGE", "off")',
  );
  const search = "steps.packages.outputs.search == 'true'";
  const probe = "steps.packages.outputs.probe == 'true'";
  const setup = index("Setup Node.js for Lambda packages");
  const install = index("Install Lambda build dependencies");
  expect(setup).toBeGreaterThan(settings);
  expect(install).toBeGreaterThan(setup);
  for (const i of [setup, install])
    expect(steps[i].if).toBe(`${search} || ${probe}`);
  for (const [name, condition, command] of [
    [
      "Build reviewed search projection package",
      search,
      "node scripts/search/build-projection.mjs",
    ],
    ["Build reviewed tunnel probe", probe, "yarn build:tunnel-probe"],
  ]) {
    const build = index(name);
    expect(build).toBeGreaterThan(install);
    expect(build).toBeLessThan(index("Plan"));
    expect(steps[build]).toMatchObject({ if: condition, run: command });
  }
});

test("Apply uses both reviewed ZIPs from the saved plan without a rebuild", () => {
  const steps = workflow("plan").jobs.plan.steps;
  const archive = readFileSync("_infra/search.tf", "utf8");
  expect(archive).toContain(
    'output_path = "${path.module}/search_projection.zip"',
  );
  const monitor = readFileSync("_infra/production-tunnel-monitor.tf", "utf8");
  expect(monitor).toContain(
    'source_file = "${path.module}/../build/tunnel-probe/production_tunnel.js"',
  );
  expect(monitor).toContain(
    'output_path = "${path.module}/production_tunnel.zip"',
  );
  const store = steps.find((step) => step.name === "Store plan").run;
  expect(store).toContain(
    'tar -czf "$RUNNER_TEMP/plan.tar.gz" tfplan $(ls *.zip 2>/dev/null)',
  );
  expect(store).toContain(
    '--body "$RUNNER_TEMP/plan.tar.gz" --if-none-match "*"',
  );
  const apply = workflow("apply").jobs.apply.steps;
  expect(
    apply.some((step) =>
      /build-projection|build:tunnel-probe|esbuild|yarn|npm/.test(
        step.run ?? "",
      ),
    ),
  ).toBe(false);
  expect(
    apply.find((step) => step.name === "Download and verify plan").run,
  ).toContain(
    'tar -xzf "$RUNNER_TEMP/plan.tar.gz" -C _infra --no-same-owner $members',
  );
});
