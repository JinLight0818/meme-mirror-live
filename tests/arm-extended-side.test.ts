import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { extractObservation } from "../src/vision/features";

/**
 * B4: a dab's extended arm is raised 30–45° above horizontal. The old
 * armExtendedSide formula zeroed any arm above ~25°, so the dab reference lost
 * the signal. The fixture is the dab catalog reference (numeric landmarks only).
 */
describe("armExtendedSide on a real dab photo (B4)", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/real/dab-reference.json", import.meta.url), "utf8"));
  const obs = extractObservation(fixture.raw, fixture.imageWidth / fixture.imageHeight, 0);

  it("counts the diagonal extended arm", () => {
    expect(obs.signals.armExtendedSide).toBeGreaterThan(0.5);
  });
});
