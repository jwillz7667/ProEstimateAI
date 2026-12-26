/** Category framing is appropriate only when there is no source photograph. */
export function aspectRatioForProjectType(projectType: string): string {
  switch (projectType.toUpperCase()) {
    case "EXTERIOR":
    case "ROOFING":
    case "SIDING":
    case "LANDSCAPING":
    case "LAWN_CARE":
      return "16:9";
    case "BATHROOM":
      return "3:4";
    default:
      return "4:3";
  }
}
