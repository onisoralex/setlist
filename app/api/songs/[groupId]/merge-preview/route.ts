import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api-response";
import { mergeErrorStatus, previewSongMerge } from "@/lib/song-merge";

type RouteParams = { params: Promise<{ groupId: string }> };

// GET /api/songs/:groupId/merge-preview?targetGroupId=<uuid> -- read-only numbers for the merge
// confirm dialog. Advisory only: POST .../merge re-validates and recounts inside its transaction.
export const GET = async (request: NextRequest, { params }: RouteParams) => {
  const { groupId } = await params;
  const targetGroupId = request.nextUrl.searchParams.get("targetGroupId");
  if (!targetGroupId) {
    return jsonError("targetGroupId is required", 400);
  }

  try {
    return NextResponse.json(await previewSongMerge(prisma, groupId, targetGroupId));
  } catch (error) {
    const mapped = mergeErrorStatus(error);
    if (mapped) return jsonError(mapped.message, mapped.status);
    throw error;
  }
};
