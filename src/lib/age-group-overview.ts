import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-auth";
import { getDefaultAgeGroup } from "@/lib/age-groups";
import { getPerformanceTwo } from "@/lib/performances";
import type { Gender, Prisma } from "@prisma/client";

/**
 * Age-grouped club mode (x-grouping-mode: 3), no event picked: every event of
 * one age group side by side. Each student of that age group gets their best
 * final score per event (for the chosen performance) and a total across the
 * events; the list is ranked by that total, high to low (unmarked last, ties
 * by code). The events are exactly those assigned to the age group - for the
 * default "Open" group that's the Open events.
 */
export interface AgeGroupOverviewFilters {
  performanceId: string;
  ageGroupId?: string;
  clubId?: string;
  gender?: Gender;
  q?: string;
  page: number;
  pageSize: number;
}

/** Events assigned to an age group (default group: also events with no group). */
export function ageGroupEventWhere(ageGroupId: string, defaultAgeGroupId: string): Prisma.EventWhereInput {
  return ageGroupId === defaultAgeGroupId
    ? { OR: [{ ageGroupId }, { ageGroupId: null }] }
    : { ageGroupId };
}

/** Students in an age group (default group: also students with no group). */
export function ageGroupStudentWhere(ageGroupId: string, defaultAgeGroupId: string): Prisma.StudentWhereInput {
  return ageGroupId === defaultAgeGroupId
    ? { OR: [{ ageGroupId }, { ageGroupId: null }] }
    : { ageGroupId };
}

export async function getAgeGroupOverview(filters: AgeGroupOverviewFilters) {
  const [performance, performanceTwo, defaultAgeGroup] = await Promise.all([
    prisma.performance.findUnique({ where: { id: filters.performanceId } }),
    getPerformanceTwo(),
    getDefaultAgeGroup(),
  ]);
  if (!performance) throw new ApiError(404, "Performance not found");

  const ageGroupId = filters.ageGroupId ?? defaultAgeGroup.id;
  const ageGroup = await prisma.ageGroup.findUnique({ where: { id: ageGroupId } });
  if (!ageGroup) throw new ApiError(404, "Age group not found");

  const events = await prisma.event.findMany({
    where: {
      AND: [ageGroupEventWhere(ageGroup.id, defaultAgeGroup.id), filters.gender ? { gender: filters.gender } : {}],
    },
    select: { id: true, name: true, gender: true },
    orderBy: [{ gender: "asc" }, { name: "asc" }],
  });
  const eventIds = events.map((e) => e.id);

  const and: Prisma.StudentWhereInput[] = [
    { clubId: filters.clubId ?? { not: null } },
    ageGroupStudentWhere(ageGroup.id, defaultAgeGroup.id),
  ];
  if (filters.gender) and.push({ gender: filters.gender });
  // Performance 2 lists only students sent through for at least one of these events.
  if (performance.id === performanceTwo.id) {
    and.push({ performanceTwoSelections: { some: { eventId: { in: eventIds } } } });
  }
  if (filters.q) {
    and.push({
      OR: [
        { fullName: { contains: filters.q, mode: "insensitive" } },
        { code: { contains: filters.q, mode: "insensitive" } },
      ],
    });
  }

  const matches = await prisma.student.findMany({
    where: { AND: and },
    select: { id: true, code: true, gender: true },
  });
  const studentIds = matches.map((m) => m.id);

  const [bestScores, selections] = studentIds.length && eventIds.length
    ? await Promise.all([
        prisma.markEntry.groupBy({
          by: ["studentId", "eventId"],
          where: { performanceId: performance.id, eventId: { in: eventIds }, studentId: { in: studentIds } },
          _max: { finalScore: true },
        }),
        prisma.performanceTwoSelection.findMany({
          where: { eventId: { in: eventIds }, studentId: { in: studentIds } },
          select: { studentId: true, eventId: true },
        }),
      ])
    : [[], []];

  const scoreKey = (studentId: string, eventId: string) => `${studentId}:${eventId}`;
  const scores = new Map(
    bestScores.map((b) => [
      scoreKey(b.studentId, b.eventId),
      b._max.finalScore == null ? null : Number(b._max.finalScore),
    ])
  );
  const selected = new Set(selections.map((s) => scoreKey(s.studentId, s.eventId)));

  const summaries = new Map(
    matches.map((m) => {
      // A student only competes in the age group's events of their own gender.
      const eventScores = events
        .filter((e) => e.gender === m.gender)
        .map((e) => ({
          eventId: e.id,
          finalScore: scores.get(scoreKey(m.id, e.id)) ?? null,
          selectedForPerformanceTwo: selected.has(scoreKey(m.id, e.id)),
        }));
      const scored = eventScores.filter((e) => e.finalScore != null);
      const selectedCount = eventScores.filter((e) => e.selectedForPerformanceTwo).length;
      return [
        m.id,
        {
          eventScores,
          totalScore: scored.length ? Math.round(scored.reduce((sum, e) => sum + e.finalScore!, 0) * 1000) / 1000 : null,
          scoredEventCount: scored.length,
          eligibleEventCount: eventScores.length,
          selectedEventCount: selectedCount,
          selectedForPerformanceTwo: eventScores.length > 0 && selectedCount === eventScores.length,
        },
      ];
    })
  );

  const ranked = [...matches].sort((a, b) => {
    const ta = summaries.get(a.id)!.totalScore;
    const tb = summaries.get(b.id)!.totalScore;
    if (ta !== tb) {
      if (ta == null) return 1;
      if (tb == null) return -1;
      return tb - ta;
    }
    return a.code.localeCompare(b.code);
  });

  const { page, pageSize } = filters;
  const pageIds = ranked.slice((page - 1) * pageSize, page * pageSize).map((s) => s.id);
  const order = new Map(pageIds.map((id, i) => [id, i]));
  const students = pageIds.length
    ? (
        await prisma.student.findMany({ where: { id: { in: pageIds } }, include: { club: true, ageGroup: true } })
      ).sort((a, b) => order.get(a.id)! - order.get(b.id)!)
    : [];

  return {
    mode: "AGE_GROUP" as const,
    ageGroupId: ageGroup.id,
    ageGroupName: ageGroup.name,
    performanceId: performance.id,
    performanceName: performance.name,
    events,
    items: students.map((s) => ({ ...s, ...summaries.get(s.id)! })),
    total: ranked.length,
    page,
    pageSize,
    totalPages: Math.ceil(ranked.length / pageSize),
  };
}
