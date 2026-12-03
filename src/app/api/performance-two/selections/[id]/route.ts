import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePerformanceAccess, apiErrorResponse, ApiError } from "@/lib/api-auth";
import { getPerformanceTwo } from "@/lib/performances";

/** Take a student back out of Performance 2 for an event - blocked once their Performance 2 marks exist. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const performanceTwo = await getPerformanceTwo();
    await requirePerformanceAccess(performanceTwo.id);
    const { id } = await params;

    const selection = await prisma.performanceTwoSelection.findUnique({ where: { id } });
    if (!selection) throw new ApiError(404, "Selection not found");

    const markCount = await prisma.markEntry.count({
      where: { studentId: selection.studentId, eventId: selection.eventId, performanceId: performanceTwo.id },
    });
    if (markCount > 0) {
      throw new ApiError(409, "Cannot remove a student who already has Performance 2 marks for this event");
    }

    await prisma.performanceTwoSelection.delete({ where: { id } });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return apiErrorResponse(err);
  }
}
