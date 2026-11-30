import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePerformanceAccess, apiErrorResponse, parseBody, ApiError } from "@/lib/api-auth";
import { performanceTwoSelectionSchema } from "@/lib/validators";
import { getPerformanceTwo } from "@/lib/performances";
import { getDefaultAgeGroup, isEventOpenToAgeGroup } from "@/lib/age-groups";
import type { Prisma } from "@prisma/client";

const selectionInclude = {
  student: { include: { club: true, ageGroup: true } },
  event: { select: { id: true, name: true, gender: true, ageGroupId: true } },
  selectedBy: { select: { id: true, name: true } },
} satisfies Prisma.PerformanceTwoSelectionInclude;

/** List students sent through to Performance 2 (age-grouped club mode), optionally per event / age group / club. */
export async function GET(req: NextRequest) {
  try {
    await requirePerformanceAccess((await getPerformanceTwo()).id);
    const { searchParams } = new URL(req.url);
    const eventId = searchParams.get("eventId")?.trim() || undefined;
    const ageGroupId = searchParams.get("ageGroupId")?.trim() || undefined;
    const clubId = searchParams.get("clubId")?.trim() || undefined;

    const where: Prisma.PerformanceTwoSelectionWhereInput = {};
    if (eventId) where.eventId = eventId;
    if (ageGroupId || clubId) {
      where.student = {
        ...(ageGroupId ? { ageGroupId } : {}),
        ...(clubId ? { clubId } : {}),
      };
    }

    const selections = await prisma.performanceTwoSelection.findMany({
      where,
      include: selectionInclude,
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json({ selections });
  } catch (err) {
    return apiErrorResponse(err);
  }
}

/**
 * Send one or more club students through to Performance 2 for an event.
 * Each student must be a club student of the event's gender and eligible for
 * its age group (an "Open" event takes every age group). Re-selecting a
 * student who is already selected is a no-op, so the call is safe to repeat.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await requirePerformanceAccess((await getPerformanceTwo()).id);
    const body = await req.json().catch(() => ({}));
    const data = parseBody(performanceTwoSelectionSchema, body);
    const studentIds = [...new Set(data.studentIds)];

    const [event, students, defaultAgeGroup] = await Promise.all([
      prisma.event.findUnique({ where: { id: data.eventId } }),
      prisma.student.findMany({ where: { id: { in: studentIds } } }),
      getDefaultAgeGroup(),
    ]);
    if (!event) throw new ApiError(404, "Event not found");

    const studentById = new Map(students.map((s) => [s.id, s]));
    const problems: string[] = [];
    for (const id of studentIds) {
      const student = studentById.get(id);
      if (!student) problems.push(`${id}: student not found`);
      else if (!student.clubId) problems.push(`${student.code}: not a club student`);
      else if (student.gender !== event.gender) problems.push(`${student.code}: gender does not match the event`);
      else if (!isEventOpenToAgeGroup(event.ageGroupId, student.ageGroupId, defaultAgeGroup.id)) {
        problems.push(`${student.code}: not in this event's age group`);
      }
    }
    if (problems.length > 0) throw new ApiError(400, `Cannot select: ${problems.join("; ")}`);

    await prisma.performanceTwoSelection.createMany({
      data: studentIds.map((studentId) => ({ studentId, eventId: event.id, selectedById: session.sub })),
      skipDuplicates: true,
    });

    const selections = await prisma.performanceTwoSelection.findMany({
      where: { eventId: event.id, studentId: { in: studentIds } },
      include: selectionInclude,
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json({ selections }, { status: 201 });
  } catch (err) {
    return apiErrorResponse(err);
  }
}
