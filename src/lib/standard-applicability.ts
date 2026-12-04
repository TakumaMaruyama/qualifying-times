import { getDistrict, isDistrictCode, isPrefectureCode } from "@/lib/affiliation";

type ApplicabilityRow = {
  region: string | null;
  gradeMin: number | null;
  gradeMax: number | null;
};

type Match = { regionRank: number; gradeRank: number; review: boolean };

function matchRegion(region: string | null, prefecture: string | null | undefined) {
  if (region === null) return { rank: 0, review: false };
  if (region.startsWith("district:")) {
    const district = region.slice("district:".length);
    const outside = district.endsWith("-out");
    const code = outside ? district.slice(0, -4) : district;
    if (!isDistrictCode(code)) return { rank: 1, review: true };
    return !prefecture || ((code === getDistrict(prefecture)?.code) !== outside)
      ? { rank: 1, review: !prefecture }
      : null;
  }

  const [rawCode, scope, unexpected] = region.split("-");
  const code = rawCode === "kagoshima" ? "46" : rawCode;
  if (unexpected !== undefined || !isPrefectureCode(code) || (scope !== undefined && scope !== "in" && scope !== "out")) {
    return { rank: 3, review: true };
  }
  if (prefecture && ((prefecture === code) === (scope === "out"))) return null;
  return { rank: scope === "out" ? 2 : 3, review: !prefecture };
}

export function matchStandardApplicability(
  row: ApplicabilityRow,
  prefecture: string | null | undefined,
  grade: number | null,
): Match | null {
  const region = matchRegion(row.region, prefecture);
  if (!region) return null;
  const gradeRestricted = row.gradeMin !== null || row.gradeMax !== null;
  if (grade !== null && (grade < (row.gradeMin ?? 1) || grade > (row.gradeMax ?? 13))) return null;
  return {
    regionRank: region.rank,
    gradeRank: Number(gradeRestricted),
    review: region.review || (grade === null && gradeRestricted),
  };
}

// Prefer conditions within the known region and grade. If two applicable
// conditions are more specific along different dimensions, compare both.
export function mostSpecificMatches<T extends Match>(matches: T[]): T[] {
  return matches.filter((candidate) => !matches.some((other) =>
    other.regionRank >= candidate.regionRank && other.gradeRank >= candidate.gradeRank
      && (other.regionRank > candidate.regionRank || other.gradeRank > candidate.gradeRank),
  ));
}
