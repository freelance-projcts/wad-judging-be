import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePerformanceAccess, apiErrorResponse, ApiError } from "@/lib/api-auth";
import { attachMarksToStudents } from "@/lib/mark-service";
import { getPerformanceTwo } from "@/lib/performances";
import { getDefaultAgeGroup } from "@/lib/age-groups";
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
 * selected for Performance 2.
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const performanceId = searchParams.get("performanceId");
    const eventId = searchParams.get("eventId");
    if (!performanceId) throw new ApiError(400, "performanceId is required");
    if (!eventId) throw new ApiError(400, "eventId is required");

    await requirePerformanceAccess(performanceId);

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

    const [students, total] = await prisma.$transaction([
      prisma.student.findMany({
        where,
        include: { club: true, ageGroup: true },
        orderBy: [{ code: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.student.count({ where }),
    ]);

    const selected = students.length
      ? await prisma.performanceTwoSelection.findMany({
          where: { eventId, studentId: { in: students.map((s) => s.id) } },
          select: { studentId: true },
        })
      : [];
    const selectedIds = new Set(selected.map((s) => s.studentId));

    const withMarks = await attachMarksToStudents(students, eventId, performance.id);

    return NextResponse.json({
      eventId,
      eventName: event.name,
      performanceId: performance.id,
      performanceName: performance.name,
      items: withMarks.map((s) => ({ ...s, selectedForPerformanceTwo: selectedIds.has(s.id) })),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    });
  } catch (err) {
    return apiErrorResponse(err);
  }
}
