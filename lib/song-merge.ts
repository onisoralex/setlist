import { prisma } from "./prisma";
import type { Prisma } from "../generated/prisma/client";

type PrismaClientOrTx = typeof prisma | Prisma.TransactionClient;

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Each error maps to one HTTP status in the routes (400 / 404 / 409), see mergeErrorStatus.
export class MergeBadRequestError extends Error {}
export class MergeNotFoundError extends Error {}
export class MergeConflictError extends Error {}

export const mergeErrorStatus = (error: unknown): { status: number; message: string } | null => {
  if (error instanceof MergeBadRequestError) return { status: 400, message: error.message };
  if (error instanceof MergeNotFoundError) return { status: 404, message: error.message };
  if (error instanceof MergeConflictError) return { status: 409, message: error.message };
  return null;
};

export type MergeCounts = {
  // Source versions that move into the survivor group.
  versionsMoved: number;
  // Distinct events (all statuses, archived included) with at least one source tracklist row.
  eventsRepointed: number;
  // Distinct events containing BOTH songs -- these will list the survivor twice afterwards.
  eventsWithBoth: number;
  // Survivor's current version number BEFORE the merge.
  targetCurrentVersion: number;
};

export type MergePreview = MergeCounts & { sourceTitle: string; targetTitle: string };

export type MergeResult = MergeCounts & {
  groupId: string;
  sourceGroupId: string;
  // Version number of the new top version appended to the survivor.
  newCurrentVersion: number;
};

const distinctEventIds = async (db: PrismaClientOrTx, songGroupId: string): Promise<Set<string>> => {
  const rows = await db.trackListSong.findMany({
    where: { songGroupId },
    distinct: ["eventId"],
    select: { eventId: true },
  });
  return new Set(rows.map((row) => row.eventId));
};

// Shared by the preview endpoint and the merge itself (which re-runs it inside its transaction,
// so the preview is never trusted). Throws the 400/404/409 errors for an invalid pair.
const loadAndValidate = async (db: PrismaClientOrTx, sourceGroupId: string, targetGroupId: string) => {
  if (!UUID_PATTERN.test(sourceGroupId) || !UUID_PATTERN.test(targetGroupId)) {
    throw new MergeBadRequestError("groupId and targetGroupId must be UUIDs");
  }
  if (sourceGroupId.toLowerCase() === targetGroupId.toLowerCase()) {
    throw new MergeBadRequestError("A song cannot be merged into itself");
  }

  const [source, target] = await Promise.all([
    db.songGroup.findUnique({ where: { id: sourceGroupId }, include: { songs: { orderBy: { version: "asc" } } } }),
    db.songGroup.findUnique({ where: { id: targetGroupId }, include: { songs: { orderBy: { version: "asc" } } } }),
  ]);
  if (!source || source.songs.length === 0) {
    throw new MergeNotFoundError(`Song group ${sourceGroupId} not found`);
  }
  if (!target || target.songs.length === 0) {
    throw new MergeNotFoundError(`Song group ${targetGroupId} not found`);
  }
  if (target.archived) {
    throw new MergeConflictError("Cannot merge into an archived song");
  }

  const targetCurrent = target.songs[target.songs.length - 1];
  const sourceEvents = await distinctEventIds(db, sourceGroupId);
  const targetEvents = await distinctEventIds(db, targetGroupId);
  const counts: MergeCounts = {
    versionsMoved: source.songs.length,
    eventsRepointed: sourceEvents.size,
    eventsWithBoth: [...sourceEvents].filter((eventId) => targetEvents.has(eventId)).length,
    targetCurrentVersion: targetCurrent.version,
  };
  return { source, target, targetCurrent, counts };
};

export const previewSongMerge = async (
  db: PrismaClientOrTx,
  sourceGroupId: string,
  targetGroupId: string,
): Promise<MergePreview> => {
  const { source, target, counts } = await loadAndValidate(db, sourceGroupId, targetGroupId);
  return { ...counts, sourceTitle: source.title, targetTitle: target.title };
};

const isBlank = (value: string | null | undefined) => value == null || value.trim() === "";

/**
 * Merges `source` into `target` (the survivor). Must run inside a `prisma.$transaction` -- the
 * caller passes its `tx`.
 *
 * Why renumber + append an extra top version instead of just re-parenting the source's songs:
 * "current version" is MAX(version) per group (decision `song-current-version-lookup`), so
 * plain re-parenting would make whichever version number is highest -- possibly the SOURCE's
 * content -- the survivor's current content, silently. Instead the source rows are moved to
 * survivorMax+1.. (keeping their ids, so locked/played events that reference a source song id
 * keep resolving identical content; only the version number shown for them changes), and then
 * one new top version copies the survivor's previous current content, so "current" is unchanged.
 */
export const mergeSongGroups = async (
  tx: Prisma.TransactionClient,
  sourceGroupId: string,
  targetGroupId: string,
): Promise<MergeResult> => {
  if (!UUID_PATTERN.test(sourceGroupId) || !UUID_PATTERN.test(targetGroupId)) {
    throw new MergeBadRequestError("groupId and targetGroupId must be UUIDs");
  }

  // FOR UPDATE (not NO KEY UPDATE) on purpose: inserting a song / track_list_song row that
  // references a group takes FOR KEY SHARE on it, which conflicts only with FOR UPDATE. So a
  // concurrent add-to-event / version bump on either group waits until this transaction ends
  // instead of slipping a row in between our reads and the writes. Sorted order = no deadlock
  // between two merges touching the same pair.
  for (const id of [sourceGroupId, targetGroupId].sort()) {
    await tx.$queryRaw`SELECT id FROM song_group WHERE id = ${id}::uuid FOR UPDATE`;
  }

  const { source, target, targetCurrent, counts } = await loadAndValidate(tx, sourceGroupId, targetGroupId);

  // 1. Re-parent + renumber the source versions after the survivor's. Ascending, so the
  // source's original order is preserved. No collision with @@unique([songGroupId, version]):
  // every new number is above the survivor's current max.
  let nextVersion = targetCurrent.version;
  for (const song of source.songs) {
    nextVersion += 1;
    await tx.song.update({ where: { id: song.id }, data: { songGroupId: targetGroupId, version: nextVersion } });
  }

  // 2. New top version = copy of the survivor's previous current content.
  const newTop = await tx.song.create({
    data: {
      songGroupId: targetGroupId,
      version: nextVersion + 1,
      key: targetCurrent.key,
      transpose: targetCurrent.transpose,
      instrument: targetCurrent.instrument,
      notes: targetCurrent.notes,
      sheet: targetCurrent.sheet,
    },
  });

  // 3. Tracklist rows. Unlocked draft/scheduled events follow a new version (spec 00-foundation
  // §3.1 / §3.2, same predicate as bumpSongVersion), so those rows move to the survivor AND to
  // the new top version -- identical content to the survivor's old current, so nothing visibly
  // changes except that the source's content is now what they show. Locked / played / archived-
  // played rows keep their songId (a source version row that now lives in the survivor group)
  // and only get the new group id. Must run before the plain group repoint below, which would
  // otherwise leave nothing to match on. Overrides are not touched.
  await tx.trackListSong.updateMany({
    where: { songGroupId: sourceGroupId, event: { status: { in: ["draft", "scheduled"] }, lockedAt: null } },
    data: { songGroupId: targetGroupId, songId: newTop.id },
  });
  await tx.trackListSong.updateMany({
    where: { songGroupId: sourceGroupId },
    data: { songGroupId: targetGroupId },
  });

  // 4. Fill the survivor's empty German/English names from the source; never overwrite.
  const nameFill: { titleDe?: string; titleEn?: string } = {};
  if (isBlank(target.titleDe) && !isBlank(source.titleDe)) nameFill.titleDe = source.titleDe!;
  if (isBlank(target.titleEn) && !isBlank(source.titleEn)) nameFill.titleEn = source.titleEn!;
  if (Object.keys(nameFill).length > 0) {
    await tx.songGroup.update({ where: { id: targetGroupId }, data: nameFill });
  }

  // 5. The source group must now be empty. Assert it (cheap, and turns any concurrency or logic
  // slip into a rollback instead of a half-merged state) before deleting it.
  const [leftoverSongs, leftoverRows] = await Promise.all([
    tx.song.count({ where: { songGroupId: sourceGroupId } }),
    tx.trackListSong.count({ where: { songGroupId: sourceGroupId } }),
  ]);
  if (leftoverSongs !== 0 || leftoverRows !== 0) {
    throw new MergeConflictError("Song changed during the merge - nothing was merged, please retry");
  }
  await tx.songGroup.delete({ where: { id: sourceGroupId } });

  return { ...counts, groupId: targetGroupId, sourceGroupId, newCurrentVersion: newTop.version };
};
