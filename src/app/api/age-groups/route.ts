import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin, requireSession, apiErrorResponse, parseBody } from "@/lib/api-auth";
import { ageGroupSchema } from "@/lib/validators";
import { getDefaultAgeGroup } from "@/lib/age-groups";

/** List age groups (e.g. for the student/event form dropdown). The default "Open" group is always listed first. */
export async function GET() {
  try {
    await requireSession();
    await getDefaultAgeGroup();
    const ageGroups = await prisma.ageGroup.findMany({ orderBy: [{ isDefault: "desc" }, { name: "asc" }] });
    return NextResponse.json({ ageGroups });
  } catch (err) {
    return apiErrorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    await requireAdmin();
    const body = await req.json().catch(() => ({}));
    const data = parseBody(ageGroupSchema, body);

    const ageGroup = await prisma.ageGroup.create({ data });
    return NextResponse.json({ ageGroup }, { status: 201 });
  } catch (err) {
    return apiErrorResponse(err);
  }
}
