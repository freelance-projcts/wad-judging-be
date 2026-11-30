import { NextRequest, NextResponse } from "next/server";
import { requireSession, requirePerformanceAccess, apiErrorResponse, ApiError } from "@/lib/api-auth";
import { getPerformanceTwo } from "@/lib/performances";
import { getPerformanceTwoResults } from "@/lib/result-service";
import { getGroupingMode } from "@/lib/grouping";
import { getAgeGroupPerformanceTwoResults } from "@/lib/age-group-results";

/**
 * Performance Two: same score formula, flat top 8 (+ties at the cutoff), never
 * truncates a tie. In age-grouped club mode (X-Grouping-Mode: 3) it instead
 * lists the students judges sent through to Performance 2 for this event,
 * grouped by age group.
 */
export async function GET(req: NextRequest) {
  try {
    await requireSession();
    const { searchParams } = new URL(req.url);
    const eventId = searchParams.get("eventId");
    if (!eventId) throw new ApiError(400, "eventId is required");

    const performance = await getPerformanceTwo();
    await requirePerformanceAccess(performance.id);

    if ((await getGroupingMode()) === "AGE_CLUB") {
      return NextResponse.json(
        await getAgeGroupPerformanceTwoResults(eventId, {
          ageGroupId: searchParams.get("ageGroupId")?.trim() || undefined,
          clubId: searchParams.get("clubId")?.trim() || undefined,
        })
      );
    }

    return NextResponse.json(await getPerformanceTwoResults(eventId));
  } catch (err) {
    return apiErrorResponse(err);
  }
}
