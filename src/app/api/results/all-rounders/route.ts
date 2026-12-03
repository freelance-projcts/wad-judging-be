import { NextRequest, NextResponse } from "next/server";
import { requireSession, apiErrorResponse } from "@/lib/api-auth";
import { genders, provinces, teams, normalizeEnumParam } from "@/lib/validators";
import { getAllRounderResults } from "@/lib/result-service";
import { getGroupingMode } from "@/lib/grouping";
import { getAgeGroupAllRounderResults } from "@/lib/age-group-results";

/**
 * All Rounders spans both performances (each event uses its own configured
 * performance). In age-grouped club mode (X-Grouping-Mode: 3) it returns an
 * age-group leaderboard with separate Performance 1 and Performance 2 totals.
 */
export async function GET(req: NextRequest) {
  try {
    await requireSession();
    const { searchParams } = new URL(req.url);
    const gender = normalizeEnumParam(searchParams.get("gender"), genders);
    const province = normalizeEnumParam(searchParams.get("province"), provinces);
    const clubId = searchParams.get("clubId")?.trim() || undefined;
    const team = normalizeEnumParam(searchParams.get("team"), teams);

    if ((await getGroupingMode()) === "AGE_CLUB") {
      if (gender.invalid || team.invalid) {
        return NextResponse.json({ groupBy: "AGE_CLUB", ageGroups: [] });
      }
      return NextResponse.json(
        await getAgeGroupAllRounderResults({
          gender: gender.value,
          ageGroupId: searchParams.get("ageGroupId")?.trim() || undefined,
          eventId: searchParams.get("eventId")?.trim() || undefined,
          clubId,
          team: team.value,
        })
      );
    }

    if (gender.invalid || province.invalid || team.invalid) {
      return NextResponse.json({ events: [], students: [] });
    }

    const results = await getAllRounderResults({
      gender: gender.value,
      province: province.value,
      clubId,
      team: team.value,
    });
    return NextResponse.json(results);
  } catch (err) {
    return apiErrorResponse(err);
  }
}
