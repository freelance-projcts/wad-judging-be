import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePerformanceAccess, apiErrorResponse, ApiError } from "@/lib/api-auth";
import { attachMarksToStudents } from "@/lib/mark-service";
import { getPerformanceTwo } from "@/lib/performances";
import { getDefaultAgeGroup } from "@/lib/age-groups";
import { getAgeGroupOverview } from "@/lib/age-group-overview";
import { averageRoundMarks } from "@/lib/result-service";
import { Gender } from "@prisma/client";
import type { Prisma } from "@prisma/client";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function parsePositiveInt(value: string | null, fallback: number, max?: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return max ? Math.min(parsed, max) : parsed;
}

/**
 * Marks roster for age-grouped club mode, driven by the UI's performance /
 * event / age group / club dropdowns. Only club students of the event's
 * gender who are eligible for its age group are listed. For Performance 2,
 * only the students judges sent through for this event are listed. Each
 * student carries their marks for the chosen performance + event, the same
 * pendingEditRequest flag as GET /api/students/marks, and whether they're
 * selected for Performance 2, plus averageMark: D, E1-E4, P and the final score
 * each averaged across the rounds entered (a two-round event's round 2 makes
 * every value the mean of both rounds). Students are ordered by that averaged
 * final score (high to low), unmarked students last.
 *
 * Without eventId it returns the age-group overview instead (mode "AGE_GROUP"):
 * every event of ageGroupId (default: the "Open" group) with each student's
 * round-averaged score per event and their total, ranked by total - see
 * getAgeGroupOverview. Extra optional filter there: gender.
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const performanceId = searchParams.get("performanceId");
    const eventId = searchParams.get("eventId");
    if (!performanceId) throw new ApiError(400, "performanceId is required");
    await requirePerformanceAccess(performanceId);

    if (!eventId) {
      const genderParam = searchParams.get("gender")?.trim().toUpperCase();
      if (genderParam && !(genderParam in Gender)) throw new ApiError(400, "Invalid gender");
      return NextResponse.json(
        await getAgeGroupOverview({
          performanceId,
          ageGroupId: searchParams.get("ageGroupId")?.trim() || undefined,
          clubId: searchParams.get("clubId")?.trim() || undefined,
          gender: genderParam ? (genderParam as Gender) : undefined,
          q: (searchParams.get("q") ?? searchParams.get("search"))?.trim() || undefined,
          page: parsePositiveInt(searchParams.get("page"), 1),
          pageSize: parsePositiveInt(searchParams.get("pageSize"), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
        })
      );
    }

    const [event, performance, performanceTwo, defaultAgeGroup] = await Promise.all([
      prisma.event.findUnique({ where: { id: eventId } }),
      prisma.performance.findUnique({ where: { id: performanceId } }),
      getPerformanceTwo(),
      getDefaultAgeGroup(),
    ]);
    if (!event) throw new ApiError(404, "Event not found");
    if (!performance) throw new ApiError(404, "Performance not found");

    const ageGroupId = searchParams.get("ageGroupId")?.trim() || undefined;
    const clubId = searchParams.get("clubId")?.trim() || undefined;
    const q = (searchParams.get("q") ?? searchParams.get("search"))?.trim();
    const page = parsePositiveInt(searchParams.get("page"), 1);
    const pageSize = parsePositiveInt(searchParams.get("pageSize"), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);

    const and: Prisma.StudentWhereInput[] = [{ clubId: clubId ?? { not: null } }, { gender: event.gender }];

    // An age-group event only takes students of that age group; an "Open" event takes everyone.
    const eventAgeGroupId = event.ageGroupId ?? defaultAgeGroup.id;
    if (eventAgeGroupId !== defaultAgeGroup.id) and.push({ ageGroupId: eventAgeGroupId });
    if (ageGroupId) {
      and.push(
        ageGroupId === defaultAgeGroup.id
          ? { OR: [{ ageGroupId }, { ageGroupId: null }] }
          : { ageGroupId }
      );
    }
    if (performance.id === performanceTwo.id) and.push({ performanceTwoSelections: { some: { eventId } } });
    if (q) {
      and.push({
        OR: [
          { fullName: { contains: q, mode: "insensitive" } },
          { code: { contains: q, mode: "insensitive" } },
        ],
      });
    }
    const where: Prisma.StudentWhereInput = { AND: and };

    // Highest mark first: each student is ranked by their final score for this
    // performance + event averaged across rounds; unmarked students go last,
    // ties and unmarked are ordered by code. Sorting needs every match, so the
    // page is sliced after ranking.
    const matches = await prisma.student.findMany({ where, select: { id: true, code: true } });
    const bestScores = matches.length
      ? await prisma.markEntry.groupBy({
          by: ["studentId"],
          where: { eventId, performanceId: performance.id, studentId: { in: matches.map((m) => m.id) } },
          _avg: { finalScore: true },
        })
      : [];
    const bestByStudent = new Map(
      bestScores.map((b) => [b.studentId, b._avg.finalScore == null ? null : Number(b._avg.finalScore)])
    );
    const ranked = [...matches].sort((a, b) => {
      const sa = bestByStudent.get(a.id) ?? null;
      const sb = bestByStudent.get(b.id) ?? null;
      if (sa !== sb) {
        if (sa == null) return 1;
        if (sb == null) return -1;
        return sb - sa;
      }
      return a.code.localeCompare(b.code);
    });
    const total = ranked.length;
    const pageIds = ranked.slice((page - 1) * pageSize, page * pageSize).map((s) => s.id);
    const pageOrder = new Map(pageIds.map((id, i) => [id, i]));
    const students = pageIds.length
      ? (
          await prisma.student.findMany({
            where: { id: { in: pageIds } },
            include: { club: true, ageGroup: true },
          })
        ).sort((a, b) => pageOrder.get(a.id)! - pageOrder.get(b.id)!)
      : [];

    const selected = students.length
      ? await prisma.performanceTwoSelection.findMany({
          where: { eventId, studentId: { in: students.map((s) => s.id) } },
          select: { studentId: true },
        })
      : [];
    const selectedIds = new Set(selected.map((s) => s.studentId));

    const withMarks = await attachMarksToStudents(students, eventId, performance.id);

    return NextResponse.json({
      mode: "EVENT",
      eventId,
      eventName: event.name,
      performanceId: performance.id,
      performanceName: performance.name,
      items: withMarks.map((s) => ({
        ...s,
        averageMark: averageRoundMarks(s.marks),
        selectedForPerformanceTwo: selectedIds.has(s.id),
      })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    });
  } catch (err) {
    return apiErrorResponse(err);
  }
}
