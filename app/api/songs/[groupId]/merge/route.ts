import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import { badRequest, jsonError } from "@/lib/api-response";
import { mergeErrorStatus, mergeSongGroups } from "@/lib/song-merge";
import { isTransactionConflict, TX_CONFLICT_MESSAGE } from "@/lib/tx-conflict";

type RouteParams = { params: Promise<{ groupId: string }> };

// POST /api/songs/:groupId/merge  { targetGroupId } -- merges this song (the source) into the
// target (the survivor) and deletes the source group. Irreversible; the whole thing is one
// transaction, so a failure anywhere leaves both songs exactly as they were. See
// lib/song-merge.ts for the semantics and the decisions `song-delete-and-merge` /
// `song-merge-details` in the Hive project's decisions.md.
export const POST = async (request: NextRequest, { params }: RouteParams) => {
  const { groupId } = await params;
  const body = await request.json().catch(() => null);
  if (typeof body?.targetGroupId !== "string") {
    return badRequest("targetGroupId must be a string");
  }

  try {
    // Longer than the 5 s default: one UPDATE per source version plus the repoints, and
    // production runs over Neon's network round trips.
    const result = await prisma.$transaction((tx) => mergeSongGroups(tx, groupId, body.targetGroupId), {
      timeout: 20_000,
    });
    return NextResponse.json(result);
  } catch (error) {
    const mapped = mergeErrorStatus(error);
    if (mapped) return jsonError(mapped.message, mapped.status);
    // A concurrent writer broke an invariant (version unique clash, FK restrict on the source
    // group) -- the transaction rolled back, so report it as a retryable conflict.
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2003")) {
      return jsonError("Song changed during the merge - nothing was merged, please retry", 409);
    }
    // Deadlock against a concurrent tracklist PUT (it locks event rows first, we lock the song
    // groups first); Postgres aborted this side, so nothing was merged.
    if (isTransactionConflict(error)) return jsonError(TX_CONFLICT_MESSAGE, 409);
    throw error;
  }
};
