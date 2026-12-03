import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-auth";

const DEFAULT_AGE_GROUP_NAME = "Open";

/**
 * The fallback age group for students/events created without one. The
 * migration and seed both create it; the upsert is only a safety net so a
 * fresh or hand-edited database never breaks student/event creation.
 */
export async function getDefaultAgeGroup() {
  const existing = await prisma.ageGroup.findFirst({ where: { isDefault: true } });
  if (existing) return existing;
  return prisma.ageGroup.upsert({
    where: { name: DEFAULT_AGE_GROUP_NAME },
    update: { isDefault: true },
    create: { name: DEFAULT_AGE_GROUP_NAME, isDefault: true },
  });
}

async function requireAgeGroupId(id: string): Promise<string> {
  const ageGroup = await prisma.ageGroup.findUnique({ where: { id }, select: { id: true } });
  if (!ageGroup) throw new ApiError(404, "Age group not found");
  return ageGroup.id;
}

/** On create: an omitted/null age group falls back to the default "Open" group. */
export async function resolveAgeGroupIdForCreate(input: string | null | undefined): Promise<string> {
  if (input == null) return (await getDefaultAgeGroup()).id;
  return requireAgeGroupId(input);
}

/** On update: omitted leaves it untouched, null resets it to "Open", a value is validated. */
export async function resolveAgeGroupIdForUpdate(input: string | null | undefined): Promise<string | undefined> {
  if (input === undefined) return undefined;
  return resolveAgeGroupIdForCreate(input);
}

/**
 * An "Open" event is open to every age group; any other event is only for
 * students in that exact age group. Used to decide which events count toward
 * a student's age-grouped All Rounders total and who may be sent to
 * Performance 2 for an event.
 */
export function isEventOpenToAgeGroup(
  eventAgeGroupId: string | null,
  studentAgeGroupId: string | null,
  defaultAgeGroupId: string
): boolean {
  const eventGroup = eventAgeGroupId ?? defaultAgeGroupId;
  const studentGroup = studentAgeGroupId ?? defaultAgeGroupId;
  return eventGroup === defaultAgeGroupId || eventGroup === studentGroup;
}
