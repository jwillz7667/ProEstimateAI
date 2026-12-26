import { describe, expect, it } from "vitest";
import { aspectRatioForProjectType } from "./image-framing";

describe("category framing for concepts without a source photo", () => {
  it.each(["EXTERIOR", "roofing", "SIDING", "LANDSCAPING", "LAWN_CARE"])(
    "uses wide framing for %s",
    (projectType) => expect(aspectRatioForProjectType(projectType)).toBe("16:9"),
  );

  it("uses portrait framing for bathrooms and landscape for other rooms", () => {
    expect(aspectRatioForProjectType("Bathroom")).toBe("3:4");
    expect(aspectRatioForProjectType("KITCHEN")).toBe("4:3");
    expect(aspectRatioForProjectType("CUSTOM")).toBe("4:3");
  });
});
