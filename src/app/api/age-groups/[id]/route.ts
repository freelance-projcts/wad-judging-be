import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin, apiErrorResponse, parseBody, ApiError } from "@/lib/api-auth";
import { ageGroupSchema } from "@/lib/validators";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const data = parseBody(ageGroupSchema, body);

    const ageGroup = await prisma.ageGroup.update({ where: { id }, data });
    return NextResponse.json({ ageGroup });
  } catch (err) {
    return apiErrorResponse(err);
  }
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id } = await params;

    const ageGroup = await prisma.ageGroup.findUnique({ where: { id } });
    if (!ageGroup) throw new ApiError(404, "Age group not found");
    if (ageGroup.isDefault) throw new ApiError(409, "The default age group cannot be deleted");

    const [studentCount, eventCount] = await Promise.all([
      prisma.student.count({ where: { ageGroupId: id } }),
      prisma.event.count({ where: { ageGroupId: id } }),
    ]);
    if (studentCount > 0 || eventCount > 0) {
      throw new ApiError(409, "Cannot delete an age group that students or events are assigned to");
    }

    await prisma.ageGroup.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiErrorResponse(err);
  }
}
