import { headers } from "next/headers";
import type { Prisma } from "@prisma/client";

/** AGE_CLUB = club students bucketed by age group; only All Rounders and Performance Two results exist in it. */
export type GroupingMode = "PROVINCE" | "CLUB" | "AGE_CLUB";

const GROUPING_MODE_HEADER = "x-grouping-mode";

/**
 * The wire value of the X-Grouping-Mode header is numeric: "1" = province,
 * "2" = club, "3" = age-grouped club. Defaults to "PROVINCE" whenever the
 * header is missing or holds anything else - never throws, so a malformed or
 * unexpected value just falls back instead of breaking the request.
 */
export async function getGroupingMode(): Promise<GroupingMode> {
  const raw = (await headers()).get(GROUPING_MODE_HEADER)?.trim();
  if (raw === "2") return "CLUB";
  if (raw === "3") return "AGE_CLUB";
  return "PROVINCE";
}

/** Both club modes need a club-assigned student; only province mode uses province. */
export function isClubMode(mode: GroupingMode): boolean {
  return mode === "CLUB" || mode === "AGE_CLUB";
}

/**
 * Restricts a student query to the active grouping mode: province mode only
 * returns students that have a province, the club modes only those that
 * belong to a club. Spread it into the `where` BEFORE any explicit
 * province/clubId filter, so a specific filter value narrows it further
 * rather than being overwritten.
 */
export function studentWhereForGroupingMode(mode: GroupingMode): Prisma.StudentWhereInput {
  return isClubMode(mode) ? { clubId: { not: null } } : { province: { not: null } };
}
