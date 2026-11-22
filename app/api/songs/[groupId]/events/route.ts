import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { notFound } from "@/lib/api-response";
import { resolveTrackListEntry } from "@/lib/track-list";
import type { SongEventUsage } from "@/lib/types";

type RouteParams = { params: Promise<{ groupId: string }> };

// GET /api/songs/:groupId/events -- every non-archived event whose tracklist contains any
// version of this song group (all statuses), newest first. One row per tracklist entry, so a
// song placed twice in one event appears twice (each placement can carry its own overrides).
// Key/transpose/instrument are resolved via resolveTrackListEntry (override ?? pinned version).
export const GET = async (_request: NextRequest, { params }: RouteParams) => {
  const { groupId } = await params;

  const group = await prisma.songGroup.findUnique({ where: { id: groupId }, select: { id: true } });
  if (!group) {
    return notFound(`Song group ${groupId} not found`);
  }

  const rows = await prisma.trackListSong.findMany({
    where: { songGroupId: groupId, entryType: "song", event: { archived: false } },
    include: { event: true, song: { include: { songGroup: true } } },
    // Same ordering convention as GET /api/events (date desc, createdAt desc as same-day
    // tiebreak); position keeps repeated placements within one event stable.
    orderBy: [{ event: { date: "desc" } }, { event: { createdAt: "desc" } }, { position: "asc" }],
  });

  const usages: SongEventUsage[] = rows.map((row) => {
    const resolved = resolveTrackListEntry(row, row.song);
    if (resolved.entryType !== "song") {
      throw new Error(`Track list row ${row.id} is not a song entry`);
    }
    return {
      entryId: row.id,
      eventId: row.event.id,
      date: row.event.date.toISOString(),
      type: row.event.type,
      name: row.event.name,
      status: row.event.status,
      version: row.song!.version,
      key: resolved.key,
      transpose: resolved.transpose,
      instrument: resolved.instrument,
    };
  });

  return NextResponse.json(usages);
};
