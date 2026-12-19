import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-auth";
import { getDefaultAgeGroup } from "@/lib/age-groups";
import { getPerformanceOne, getPerformanceTwo } from "@/lib/performances";
import type { Gender, Prisma } from "@prisma/client";

/**
 * Age-grouped club mode (x-grouping-mode: 3), no event picked: every event of
 * one age group side by side. Each student of that age group gets their final
 * score per event (averaged across rounds for a two-round event) and a total across the events; the list is ranked by
 * that total, high to low (unmarked last, ties by code). The events are
 * exactly those assigned to the age group - for the default "Open" group
 * that's the Open events.
 *
 * For Performance 1 every event is scored from Performance 1. For Performance
 * 2, each event is scored from Performance 2 if the student was sent through
 * to Performance 2 for it, and from Performance 1 otherwise - so a student
 * picked for event D but not C totals C's Performance 1 score + D's
 * Performance 2 score. A picked event with no Performance 2 mark yet counts as
 * unscored until one is entered.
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
  const [performance, performanceOne, performanceTwo, defaultAgeGroup] = await Promise.all([
    prisma.performance.findUnique({ where: { id: filters.performanceId } }),
    getPerformanceOne(),
    getPerformanceTwo(),
    getDefaultAgeGroup(),
  ]);
  if (!performance) throw new ApiError(404, "Performance not found");
  const isPerformanceTwo = performance.id === performanceTwo.id;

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
  if (isPerformanceTwo) {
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
          by: ["studentId", "eventId", "performanceId"],
          where: {
            // Performance 2 falls back to Performance 1 for events the student wasn't picked for.
            performanceId: { in: isPerformanceTwo ? [performanceOne.id, performanceTwo.id] : [performance.id] },
            eventId: { in: eventIds },
            studentId: { in: studentIds },
          },
          // A two-round event counts the mean of both rounds' final scores.
          _avg: { finalScore: true },
        }),
        prisma.performanceTwoSelection.findMany({
          where: { eventId: { in: eventIds }, studentId: { in: studentIds } },
          select: { studentId: true, eventId: true },
        }),
      ])
    : [[], []];

  const scoreKey = (studentId: string, eventId: string) => `${studentId}:${eventId}`;
  const bestFor = (performanceId: string) =>
    new Map(
      bestScores
        .filter((b) => b.performanceId === performanceId)
        .map((b) => [scoreKey(b.studentId, b.eventId), b._avg.finalScore == null ? null : Math.round(Number(b._avg.finalScore) * 1000) / 1000])
    );
  const performanceOneScores = bestFor(performanceOne.id);
  const performanceTwoScores = bestFor(performanceTwo.id);
  const selected = new Set(selections.map((s) => scoreKey(s.studentId, s.eventId)));

  const summaries = new Map(
    matches.map((m) => {
      // A student only competes in the age group's events of their own gender.
      const eventScores = events
        .filter((e) => e.gender === m.gender)
        .map((e) => {
          const key = scoreKey(m.id, e.id);
          const isSelected = selected.has(key);
          const performanceOneScore = performanceOneScores.get(key) ?? null;
          const performanceTwoScore = performanceTwoScores.get(key) ?? null;
          // Which performance this event's score is counted from.
          const scoreSource = isPerformanceTwo
            ? isSelected
              ? performanceTwo.id
              : performanceOne.id
            : performance.id;
          return {
            eventId: e.id,
            finalScore: scoreSource === performanceTwo.id ? performanceTwoScore : performanceOneScore,
            scoreSource: scoreSource === performanceTwo.id ? ("PERFORMANCE_2" as const) : ("PERFORMANCE_1" as const),
            performanceOneScore,
            performanceTwoScore,
            selectedForPerformanceTwo: isSelected,
          };
        });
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
