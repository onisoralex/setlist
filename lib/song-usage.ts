import { prisma } from "./prisma";
import type { Prisma } from "../generated/prisma/client";

type PrismaClientOrTx = typeof prisma | Prisma.TransactionClient;

// Number of distinct events whose tracklist references this song group. Deliberately does NOT
// filter on event status or `archived` (unlike GET /api/songs/:groupId/events): any surviving
// track_list_song row, even in an archived or played event, is history that a hard delete
// would destroy or FK-fail on. Spacer rows have a NULL song_group_id and never match.
export const countEventsUsingSong = async (db: PrismaClientOrTx, groupId: string): Promise<number> => {
  const rows = await db.trackListSong.findMany({
    where: { songGroupId: groupId },
    distinct: ["eventId"],
    select: { eventId: true },
  });
  return rows.length;
};
