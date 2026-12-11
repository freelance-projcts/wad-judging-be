import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePerformanceAccess, apiErrorResponse, parseBody, ApiError } from "@/lib/api-auth";
import { ageGroupPerformanceTwoSelectionSchema } from "@/lib/validators";
import { getPerformanceTwo } from "@/lib/performances";
import { getDefaultAgeGroup } from "@/lib/age-groups";
import { ageGroupEventWhere } from "@/lib/age-group-overview";

/**
 * Performance 2 selection by age group (age-grouped club mode). eventId (or
 * eventIds) is required - students are sent through only for those events of
 * the age group; a request with no event gets 400 "Please select an event".
 * Each student must be a club student in the given age group. Shared by POST (select) and DELETE (deselect).
 */
async function resolve(body: unknown) {
  const data = parseBody(ageGroupPerformanceTwoSelectionSchema, body);
  const studentIds = [...new Set(data.studentIds)];

  const [ageGroup, defaultAgeGroup, students] = await Promise.all([
    prisma.ageGroup.findUnique({ where: { id: data.ageGroupId } }),
    getDefaultAgeGroup(),
    prisma.student.findMany({ where: { id: { in: studentIds } } }),
  ]);
  if (!ageGroup) throw new ApiError(404, "Age group not found");

  const ageGroupEvents = await prisma.event.findMany({
    where: ageGroupEventWhere(ageGroup.id, defaultAgeGroup.id),
    select: { id: true, gender: true },
  });

  // The event(s) picked in the request are required - each must belong to this age group.
  const requestedEventIds = [...new Set([...(data.eventId ? [data.eventId] : []), ...(data.eventIds ?? [])])];
  if (requestedEventIds.length === 0) throw new ApiError(400, "Please select an event");
  const inGroup = new Set(ageGroupEvents.map((e) => e.id));
  const outside = requestedEventIds.filter((id) => !inGroup.has(id));
  if (outside.length > 0) {
    throw new ApiError(400, `Event(s) not in the ${ageGroup.name} age group: ${outside.join(", ")}`);
  }
  const events = ageGroupEvents.filter((e) => requestedEventIds.includes(e.id));

  const studentById = new Map(students.map((s) => [s.id, s]));
  const problems: string[] = [];
  const pairs: { studentId: string; eventId: string }[] = [];
  for (const id of studentIds) {
    const student = studentById.get(id);
    if (!student) {
      problems.push(`${id}: student not found`);
      continue;
    }
    const studentGroup = student.ageGroupId ?? defaultAgeGroup.id;
    if (!student.clubId) problems.push(`${student.code}: not a club student`);
    else if (studentGroup !== ageGroup.id) problems.push(`${student.code}: not in the ${ageGroup.name} age group`);
    else {
      const own = events.filter((e) => e.gender === student.gender);
      if (own.length === 0) problems.push(`${student.code}: the selected event(s) are not for this student's gender`);
      for (const e of own) pairs.push({ studentId: student.id, eventId: e.id });
    }
  }
  if (problems.length > 0) throw new ApiError(400, `Cannot update selection: ${problems.join("; ")}`);
  return { ageGroup, studentIds, eventIds: events.map((e) => e.id), pairs };
}

export async function POST(req: NextRequest) {
  try {
    const session = await requirePerformanceAccess((await getPerformanceTwo()).id);
    const { ageGroup, studentIds, eventIds, pairs } = await resolve(await req.json().catch(() => ({})));

    // Already-selected (student, event) pairs are skipped, so this is safe to repeat.
    const { count } = await prisma.performanceTwoSelection.createMany({
      data: pairs.map((p) => ({ ...p, selectedById: session.sub })),
      skipDuplicates: true,
    });
    const selections = await prisma.performanceTwoSelection.findMany({
      where: { studentId: { in: studentIds }, eventId: { in: eventIds } },
      select: { id: true, studentId: true, eventId: true },
    });
    return NextResponse.json({ ageGroupId: ageGroup.id, created: count, selections }, { status: 201 });
  } catch (err) {
    return apiErrorResponse(err);
  }
}

/** Take students back out for the picked events - blocked if any of them has Performance 2 marks there. */
export async function DELETE(req: NextRequest) {
  try {
    const performanceTwo = await getPerformanceTwo();
    await requirePerformanceAccess(performanceTwo.id);
    const { ageGroup, studentIds, eventIds } = await resolve(await req.json().catch(() => ({})));

    const marked = await prisma.markEntry.findMany({
      where: { performanceId: performanceTwo.id, studentId: { in: studentIds }, eventId: { in: eventIds } },
      select: { student: { select: { code: true } } },
      distinct: ["studentId"],
    });
    if (marked.length > 0) {
      throw new ApiError(
        409,
        `Cannot remove students who already have Performance 2 marks: ${marked.map((m) => m.student.code).join(", ")}`
      );
    }

    const { count } = await prisma.performanceTwoSelection.deleteMany({
      where: { studentId: { in: studentIds }, eventId: { in: eventIds } },
    });
    return NextResponse.json({ ageGroupId: ageGroup.id, removed: count });
  } catch (err) {
    return apiErrorResponse(err);
  }
}
