import { prisma } from "@/lib/prisma";
import { getPerformanceOne, getPerformanceTwo } from "@/lib/performances";
import { getDefaultAgeGroup, isEventOpenToAgeGroup } from "@/lib/age-groups";
import {
  assignRanks,
  averageFinalScore,
  averageRoundMarks,
  requireEvent,
  toRoundMarks,
  type AveragedMark,
  type RoundMark,
} from "@/lib/result-service";
import type { Gender, Prisma, Team } from "@prisma/client";

// Results for age-grouped club mode (X-Grouping-Mode: 3). Only club students
// take part, bucketed by age group. Province and club modes are untouched -
// they live in result-service.ts.

type TeamValue = "A" | "B";

interface AgeGroupRef {
  id: string;
  name: string;
  isDefault: boolean;
}

/** Order buckets the same way GET /api/age-groups lists them: default "Open" first, then by name. */
function sortAgeGroups<T extends { ageGroup: AgeGroupRef }>(buckets: T[]): T[] {
  return buckets.sort(
    (a, b) => Number(b.ageGroup.isDefault) - Number(a.ageGroup.isDefault) || a.ageGroup.name.localeCompare(b.ageGroup.name)
  );
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

// ---------------------------------------------------------------------------
// All Rounders - age-group leaderboard, separate Performance 1 / Performance 2 totals
// ---------------------------------------------------------------------------

export interface AgeGroupPerformanceScore {
  hasMark: boolean;
  /** Mean of both rounds' final scores once round 2 is in; round 1's alone before that. */
  finalScore: number | null;
  /** D, E1-E4, P and final each averaged across the rounds entered. */
  average: AveragedMark | null;
  marks: RoundMark[];
}
export interface AgeGroupAllRounderEvent {
  eventId: string;
  eventName: string;
  selectedForPerformanceTwo: boolean;
  performanceOne: AgeGroupPerformanceScore;
  performanceTwo: AgeGroupPerformanceScore;
}
export interface AgeGroupAllRounderStudentRow {
  rank: number;
  studentId: string;
  code: string;
  fullName: string;
  gender: Gender;
  clubId: string | null;
  clubName: string | null;
  team: TeamValue | null;
  performanceOneTotal: number;
  performanceTwoTotal: number;
  performanceOneEventsScored: number;
  performanceTwoEventsScored: number;
  events: AgeGroupAllRounderEvent[];
}
export interface AgeGroupAllRounderGroup {
  ageGroupId: string;
  ageGroupName: string;
  /** PERFORMANCE_2 once anyone in this age group has a Performance 2 mark, otherwise PERFORMANCE_1. */
  rankedBy: "PERFORMANCE_1" | "PERFORMANCE_2";
  students: AgeGroupAllRounderStudentRow[];
}
export interface AgeGroupAllRounderResponse {
  groupBy: "AGE_CLUB";
  performanceOneId: string;
  performanceTwoId: string;
  ageGroups: AgeGroupAllRounderGroup[];
}

function toPerformanceScore(rounds: Parameters<typeof toRoundMarks>[0]): AgeGroupPerformanceScore {
  return {
    hasMark: rounds.length > 0,
    finalScore: rounds.length > 0 ? averageFinalScore(rounds) : null,
    average: averageRoundMarks(rounds),
    marks: toRoundMarks(rounds),
  };
}

/** Negative event scores (heavy penalties) never pull a total down - same rule as the province/club totals. */
const sumScores = (scores: (number | null)[]) => round3(scores.reduce<number>((sum, s) => sum + Math.max(0, s ?? 0), 0));

/** Students with no age group yet count as the default "Open" group. */
function ageGroupWhere(ageGroupId: string, defaultAgeGroupId: string): Prisma.StudentWhereInput {
  return ageGroupId === defaultAgeGroupId ? { OR: [{ ageGroupId }, { ageGroupId: null }] } : { ageGroupId };
}

/**
 * Each filter narrows the leaderboard to what the UI's dropdowns picked. With
 * eventId set, only that event is scored and only students eligible for it
 * (its gender, and its age group unless it's an "Open" event) are listed.
 */
export async function getAgeGroupAllRounderResults(filters?: {
  gender?: Gender;
  ageGroupId?: string;
  clubId?: string;
  eventId?: string;
  team?: TeamValue;
}): Promise<AgeGroupAllRounderResponse> {
  const [performanceOne, performanceTwo, defaultAgeGroup, selectedEvent] = await Promise.all([
    getPerformanceOne(),
    getPerformanceTwo(),
    getDefaultAgeGroup(),
    filters?.eventId ? requireEvent(filters.eventId) : Promise.resolve(null),
  ]);

  const and: Prisma.StudentWhereInput[] = [{ clubId: filters?.clubId ?? { not: null } }];
  if (filters?.gender) and.push({ gender: filters.gender });
  if (filters?.team) and.push({ team: filters.team as Team });
  if (filters?.ageGroupId) and.push(ageGroupWhere(filters.ageGroupId, defaultAgeGroup.id));
  if (selectedEvent) {
    and.push({ gender: selectedEvent.gender });
    const eventAgeGroupId = selectedEvent.ageGroupId ?? defaultAgeGroup.id;
    if (eventAgeGroupId !== defaultAgeGroup.id) and.push({ ageGroupId: eventAgeGroupId });
  }

  const [students, events, ageGroups] = await Promise.all([
    prisma.student.findMany({ where: { AND: and }, include: { club: true } }),
    selectedEvent ? Promise.resolve([selectedEvent]) : prisma.event.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.ageGroup.findMany(),
  ]);
  const ageGroupById = new Map(ageGroups.map((g) => [g.id, g]));
  const studentIds = students.map((s) => s.id);

  // Every round counts, averaged: a two-round event's score is the mean of both rounds.
  const [marks, selections] = studentIds.length
    ? await Promise.all([
        prisma.markEntry.findMany({
          where: {
            studentId: { in: studentIds },
            performanceId: { in: [performanceOne.id, performanceTwo.id] },
          },
        }),
        prisma.performanceTwoSelection.findMany({
          where: { studentId: { in: studentIds } },
          select: { studentId: true, eventId: true },
        }),
      ])
    : [[], []];

  const marksByKey = new Map<string, typeof marks>();
  for (const mark of marks) {
    const key = `${mark.studentId}|${mark.eventId}|${mark.performanceId}`;
    marksByKey.set(key, [...(marksByKey.get(key) ?? []), mark]);
  }
  const selectedKeys = new Set(selections.map((s) => `${s.studentId}|${s.eventId}`));

  const buckets = new Map<string, { ageGroup: AgeGroupRef; rows: Omit<AgeGroupAllRounderStudentRow, "rank">[] }>();

  for (const student of students) {
    const ageGroupId = student.ageGroupId ?? defaultAgeGroup.id;
    const ageGroup = ageGroupById.get(ageGroupId) ?? defaultAgeGroup;

    const studentEvents: AgeGroupAllRounderEvent[] = events
      .filter((e) => e.gender === student.gender && isEventOpenToAgeGroup(e.ageGroupId, ageGroupId, defaultAgeGroup.id))
      .map((event) => ({
        eventId: event.id,
        eventName: event.name,
        selectedForPerformanceTwo: selectedKeys.has(`${student.id}|${event.id}`),
        performanceOne: toPerformanceScore(marksByKey.get(`${student.id}|${event.id}|${performanceOne.id}`) ?? []),
        performanceTwo: toPerformanceScore(marksByKey.get(`${student.id}|${event.id}|${performanceTwo.id}`) ?? []),
      }));

    const bucket = buckets.get(ageGroup.id) ?? { ageGroup, rows: [] };
    bucket.rows.push({
      studentId: student.id,
      code: student.code,
      fullName: student.fullName,
      gender: student.gender,
      clubId: student.clubId,
      clubName: student.club?.name ?? null,
      team: student.team as TeamValue | null,
      performanceOneTotal: sumScores(studentEvents.map((e) => e.performanceOne.finalScore)),
      performanceTwoTotal: sumScores(studentEvents.map((e) => e.performanceTwo.finalScore)),
      performanceOneEventsScored: studentEvents.filter((e) => e.performanceOne.hasMark).length,
      performanceTwoEventsScored: studentEvents.filter((e) => e.performanceTwo.hasMark).length,
      events: studentEvents,
    });
    buckets.set(ageGroup.id, bucket);
  }

  const groups = sortAgeGroups([...buckets.values()]).map(({ ageGroup, rows }) => {
    const rankedBy = rows.some((r) => r.performanceTwoEventsScored > 0) ? "PERFORMANCE_2" : "PERFORMANCE_1";
    const primary = (r: (typeof rows)[number]) =>
      rankedBy === "PERFORMANCE_2" ? r.performanceTwoTotal : r.performanceOneTotal;
    const secondary = (r: (typeof rows)[number]) =>
      rankedBy === "PERFORMANCE_2" ? r.performanceOneTotal : r.performanceTwoTotal;
    const sorted = rows
      .slice()
      .sort((a, b) => primary(b) - primary(a) || secondary(b) - secondary(a) || a.code.localeCompare(b.code));

    return {
      ageGroupId: ageGroup.id,
      ageGroupName: ageGroup.name,
      rankedBy,
      students: assignRanks(sorted, primary),
    } satisfies AgeGroupAllRounderGroup;
  });

  return {
    groupBy: "AGE_CLUB",
    performanceOneId: performanceOne.id,
    performanceTwoId: performanceTwo.id,
    ageGroups: groups,
  };
}

// ---------------------------------------------------------------------------
// Performance Two - the students judges sent through for this event, per age group
// ---------------------------------------------------------------------------

export interface AgeGroupPerformanceTwoStudentRow {
  /** null until the student has a Performance 2 mark - unscored students are listed last. */
  rank: number | null;
  studentId: string;
  code: string;
  fullName: string;
  gender: Gender;
  clubId: string | null;
  clubName: string | null;
  team: TeamValue | null;
  hasMark: boolean;
  finalScore: number | null;
  /** D, E1-E4, P and final each averaged across the rounds entered. */
  average: AveragedMark | null;
  marks: RoundMark[];
  selectedAt: Date;
  selectedBy: { id: string; name: string };
}
export interface AgeGroupPerformanceTwoGroup {
  ageGroupId: string;
  ageGroupName: string;
  students: AgeGroupPerformanceTwoStudentRow[];
}
export interface AgeGroupPerformanceTwoResponse {
  groupBy: "AGE_CLUB";
  eventId: string;
  eventName: string;
  performanceId: string;
  performanceName: string;
  ageGroups: AgeGroupPerformanceTwoGroup[];
}

export async function getAgeGroupPerformanceTwoResults(
  eventId: string,
  filters?: { ageGroupId?: string; clubId?: string }
): Promise<AgeGroupPerformanceTwoResponse> {
  const [event, performance, defaultAgeGroup] = await Promise.all([
    requireEvent(eventId),
    getPerformanceTwo(),
    getDefaultAgeGroup(),
  ]);

  const studentWhere: Prisma.StudentWhereInput = { clubId: { not: null } };
  if (filters?.clubId) studentWhere.clubId = filters.clubId;
  if (filters?.ageGroupId) {
    studentWhere.OR =
      filters.ageGroupId === defaultAgeGroup.id
        ? [{ ageGroupId: filters.ageGroupId }, { ageGroupId: null }]
        : [{ ageGroupId: filters.ageGroupId }];
  }

  const selections = await prisma.performanceTwoSelection.findMany({
    where: { eventId, student: studentWhere },
    include: {
      student: { include: { club: true, ageGroup: true } },
      selectedBy: { select: { id: true, name: true } },
    },
  });

  const studentIds = selections.map((s) => s.studentId);
  // Every round counts here, averaged - same rule as the province/club Performance Two result.
  const marks = studentIds.length
    ? await prisma.markEntry.findMany({ where: { eventId, performanceId: performance.id, studentId: { in: studentIds } } })
    : [];
  const marksByStudent = new Map<string, typeof marks>();
  for (const mark of marks) marksByStudent.set(mark.studentId, [...(marksByStudent.get(mark.studentId) ?? []), mark]);

  const buckets = new Map<string, { ageGroup: AgeGroupRef; rows: Omit<AgeGroupPerformanceTwoStudentRow, "rank">[] }>();
  for (const selection of selections) {
    const { student } = selection;
    const ageGroup = student.ageGroup ?? defaultAgeGroup;
    const score = toPerformanceScore(marksByStudent.get(student.id) ?? []);

    const bucket = buckets.get(ageGroup.id) ?? { ageGroup, rows: [] };
    bucket.rows.push({
      studentId: student.id,
      code: student.code,
      fullName: student.fullName,
      gender: student.gender,
      clubId: student.clubId,
      clubName: student.club?.name ?? null,
      team: student.team as TeamValue | null,
      hasMark: score.hasMark,
      finalScore: score.finalScore,
      average: score.average,
      marks: score.marks,
      selectedAt: selection.createdAt,
      selectedBy: selection.selectedBy,
    });
    buckets.set(ageGroup.id, bucket);
  }

  const groups = sortAgeGroups([...buckets.values()]).map(({ ageGroup, rows }) => {
    const scored = rows
      .filter((r) => r.finalScore !== null)
      .sort((a, b) => (b.finalScore ?? 0) - (a.finalScore ?? 0) || a.code.localeCompare(b.code));
    const unscored = rows.filter((r) => r.finalScore === null).sort((a, b) => a.code.localeCompare(b.code));

    return {
      ageGroupId: ageGroup.id,
      ageGroupName: ageGroup.name,
      students: [
        ...assignRanks(scored, (r) => r.finalScore ?? 0),
        ...unscored.map((r) => ({ ...r, rank: null })),
      ],
    } satisfies AgeGroupPerformanceTwoGroup;
  });

  return {
    groupBy: "AGE_CLUB",
    eventId,
    eventName: event.name,
    performanceId: performance.id,
    performanceName: performance.name,
    ageGroups: groups,
  };
}
