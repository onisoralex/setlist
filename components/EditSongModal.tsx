"use client";

import { useEffect, useRef, useState } from "react";
import Autocomplete from "@mui/material/Autocomplete";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import TextField from "@mui/material/TextField";
import SongForm, { type SongFormValues } from "@/components/SongForm";
import { apiFetch } from "@/lib/api-client";
import { clearEventDetailCache } from "@/lib/event-detail-cache";
import { normalizeForSearch } from "@/lib/search-normalize";
import { fetchAndCacheSongs, getCachedSongs, invalidateSongsCache } from "@/lib/songs-list-cache";
import { formatSongDisplayName } from "@/lib/song-display-name";
import type { SongDetail, SongMergePreview, SongMergeResult, SongSummary } from "@/lib/types";
import styles from "./EditSongModal.module.css";

type EditSongModalProps = {
  open: boolean;
  groupId: string;
  onSaved: () => void;
  onCancel: () => void;
  // Called after the song was hard-deleted (only possible while no event references it). The
  // host must drop the song from whatever it shows and not reopen this modal for that groupId.
  onDeleted: (groupId: string) => void;
  // Called after this song was merged into another one and no longer exists. Same host duties
  // as onDeleted, plus: references to `sourceGroupId` must be remapped to `survivorGroupId`.
  onMerged: (sourceGroupId: string, survivorGroupId: string) => void;
};

// Wraps SongForm in a Dialog for editing an existing song, mirroring components/NewSongModal.tsx.
// Unlike NewSongModal it needs the current song's full detail before it can render the form.
// Most callers (the song list row, the tracklist editor's row pencil) only hold a SongSummary
// or a tracklist row, so it fetches GET /api/songs/:groupId itself whenever opened for a given
// groupId. Saving always
// PATCHes, which creates a new version (spec §3.1) -- same as the page this replaced, there is
// no "just this event" edit path here; that only exists from the tracklist editor's override
// form. DialogContent scrolls internally by default once the form (long chord sheets included)
// exceeds the dialog's max height, independent of the page-level scroll pattern in
// app/scroll.module.css.
const EditSongModal = ({ open, groupId, onSaved, onCancel, onDeleted, onMerged }: EditSongModalProps) => {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Merge state. `dirtyKey` records WHICH form instance (`${id}-${version}`) has unsaved edits,
  // so a remount on a new version can't inherit a stale "dirty" -- it is also cleared on every
  // closed->open transition below, since SongForm remounts fresh then with the same key.
  const [dirtyKey, setDirtyKey] = useState<string | null>(null);
  const [songs, setSongs] = useState<SongSummary[] | null>(() => getCachedSongs() ?? null);
  const [mergeTarget, setMergeTarget] = useState<SongSummary | null>(null);
  const [preview, setPreview] = useState<SongMergePreview | null>(null);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  // Number of the newest preview request; a response only applies if it is still the newest and
  // the dialog wasn't dismissed meanwhile (closeMergeConfirm bumps it).
  const latestPreview = useRef(0);

  // Reset per-open merge state during render on the closed->open transition (same pattern as
  // TracklistEditModal) -- the component stays mounted while closed.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setDirtyKey(null);
      setMergeTarget(null);
      setPreview(null);
      setMergeError(null);
      const cachedSongs = getCachedSongs();
      if (cachedSongs) setSongs(cachedSongs);
    }
  }

  // Song list for the merge picker: whatever is cached shows immediately, and a fresh copy
  // always replaces it (an archived/deleted-elsewhere song must not be offered from stale data).
  useEffect(() => {
    if (!open) return;
    let active = true;
    fetchAndCacheSongs()
      .then((result) => {
        if (active) setSongs(result);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    apiFetch<SongDetail>(`/api/songs/${groupId}`)
      .then((result) => {
        setSong(result);
        setError(null);
      })
      .catch((err) => setError(err.message));
  }, [open, groupId]);

  // Derived rather than a separate "loading" state set synchronously at the top of the effect
  // above (React discourages setState calls that aren't inside an async callback) -- SongDetail
  // always echoes back the requested groupId as `id`, so comparing against it distinguishes
  // "still fetching this song" from "showing a previous song's stale data while reopened for a
  // different one."
  const isCurrent = song !== null && song.id === groupId;

  const handleSubmit = async (values: SongFormValues) => {
    await apiFetch(`/api/songs/${groupId}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: values.title,
        titleDe: values.titleDe || null,
        titleEn: values.titleEn || null,
        key: values.key,
        transpose: values.transpose,
        instrument: values.instrument,
        notes: values.notes || null,
        sheet: values.sheet || null,
      }),
    });
    // A song edit re-points every draft/scheduled unlocked event to the new version, so any
    // cached event detail may now be stale (see clearEventDetailCache). Done here rather than
    // in each onSaved so every host of this modal (songs list, song pages, tracklist modal)
    // gets it. The cached song list (lib/songs-list-cache.ts) holds this song's old summary, so
    // it goes too -- which is also what makes the tracklist modal's post-edit refresh fetch
    // fresh data.
    clearEventDetailCache();
    invalidateSongsCache();
    onSaved();
  };

  const handleDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiFetch(`/api/songs/${groupId}`, { method: "DELETE" });
    } catch (err) {
      // Includes the server's 409 when the song became used since this modal loaded.
      setDeleteError(err instanceof Error ? err.message : "Delete failed");
      setDeleting(false);
      return;
    }
    setDeleting(false);
    setConfirmOpen(false);
    // Same cache rules as a save: cached event details embed this song, and the cached song
    // list still lists it.
    clearEventDetailCache();
    invalidateSongsCache();
    onDeleted(groupId);
  };

  const openMergeConfirm = (target: SongSummary) => {
    setMergeTarget(target);
    setPreview(null);
    setMergeError(null);
    const requestNumber = ++latestPreview.current;
    apiFetch<SongMergePreview>(`/api/songs/${groupId}/merge-preview?targetGroupId=${encodeURIComponent(target.id)}`)
      .then((result) => {
        if (requestNumber === latestPreview.current) setPreview(result);
      })
      .catch((err) => {
        if (requestNumber === latestPreview.current) {
          setMergeError(err instanceof Error ? err.message : "Could not load merge preview");
        }
      });
  };

  const closeMergeConfirm = () => {
    if (merging) return;
    latestPreview.current++;
    setMergeTarget(null);
    setPreview(null);
    setMergeError(null);
  };

  const handleMerge = async () => {
    if (!mergeTarget || !preview) return;
    setMerging(true);
    setMergeError(null);
    let result: SongMergeResult;
    try {
      result = await apiFetch<SongMergeResult>(`/api/songs/${groupId}/merge`, {
        method: "POST",
        body: JSON.stringify({ targetGroupId: mergeTarget.id }),
      });
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : "Merge failed");
      setMerging(false);
      return;
    }
    setMerging(false);
    setMergeTarget(null);
    setPreview(null);
    // Merge rewrites tracklist rows (event details embed the song) and removes a song (the
    // cached list still has it) -- same cache rules as delete.
    clearEventDetailCache();
    invalidateSongsCache();
    onMerged(groupId, result.groupId);
  };

  const closeConfirm = () => {
    if (deleting) return;
    setConfirmOpen(false);
    setDeleteError(null);
  };

  const usedIn = song?.usedInEventCount ?? 0;
  const displayName = song ? formatSongDisplayName(song) : "";
  const formKey = song ? `${song.id}-${song.version}` : null;
  const hasUnsavedChanges = formKey !== null && dirtyKey === formKey;
  // Archived songs are never valid survivors (server rejects them too), nor is the song itself.
  const mergeOptions = (songs ?? []).filter((candidate) => !candidate.archived && candidate.id !== groupId);
  const mergeTargetName = mergeTarget ? formatSongDisplayName(mergeTarget) : "";
  const previewCounts = (n: number, singular: string, plural: string) => `${n} ${n === 1 ? singular : plural}`;

  return (
    <Dialog open={open} onClose={onCancel} fullWidth maxWidth="sm">
      <DialogTitle>{isCurrent && song ? `Edit ${formatSongDisplayName(song)}` : "Edit Song"}</DialogTitle>
      <DialogContent>
        {error && <p className={styles.error}>{error}</p>}
        {!isCurrent && !error && <p>Loading...</p>}
        {isCurrent && song && (
          <SongForm
            // Re-keying on the fetched version resets SongForm's internal state whenever this
            // modal is reopened for a different song (or a stale fetch resolves late) --
            // otherwise a previous song's values could linger, same reasoning as NewSongModal's
            // initialTitle key.
            key={`${song.id}-${song.version}`}
            initialValues={{
              title: song.title,
              titleDe: song.titleDe ?? "",
              titleEn: song.titleEn ?? "",
              key: song.key,
              transpose: song.transpose,
              instrument: song.instrument,
              notes: song.notes ?? "",
              sheet: song.sheet ?? "",
            }}
            submitLabel="Save New Version"
            onSubmit={handleSubmit}
            onCancel={onCancel}
            onDirtyChange={(dirty) => setDirtyKey(dirty ? formKey : null)}
          />
        )}
        {isCurrent && song && (
          // Own block below the form, behind a divider, so a thumb aiming at Save/Cancel
          // can't land on it.
          <div className={styles.dangerZone}>
            <Button
              type="button"
              variant="contained"
              color="error"
              disabled={usedIn > 0}
              onClick={() => setConfirmOpen(true)}
            >
              Delete
            </Button>
            {usedIn > 0 && (
              // Visible text instead of a tooltip: a disabled button fires no hover/focus
              // events, and phones have no hover anyway.
              <p className={styles.dangerHint}>
                Used in {usedIn} {usedIn === 1 ? "event" : "events"} - merge or archive instead
              </p>
            )}
          </div>
        )}
        {isCurrent && song && (
          // Merge acts on the SAVED song only, hence disabled while the form has edits.
          <div className={styles.mergeZone}>
            <Autocomplete<SongSummary>
              options={mergeOptions}
              value={null}
              disabled={hasUnsavedChanges}
              onChange={(_event, option) => {
                if (option) openMergeConfirm(option);
              }}
              getOptionLabel={(option) => formatSongDisplayName(option)}
              filterOptions={(options, state) => {
                const q = normalizeForSearch(state.inputValue.trim());
                return options.filter((option) => normalizeForSearch(formatSongDisplayName(option)).includes(q));
              }}
              isOptionEqualToValue={(option, value) => option.id === value.id}
              renderInput={(params) => <TextField {...params} label="Merge into..." size="small" />}
              noOptionsText="No matching songs"
              fullWidth
            />
            {hasUnsavedChanges ? (
              <p className={styles.mergeHint}>Save or discard changes first</p>
            ) : (
              <p className={styles.mergeHint}>
                Moves this song&apos;s versions and event entries into another song, then removes this one.
              </p>
            )}
          </div>
        )}
      </DialogContent>

      <Dialog open={mergeTarget !== null} onClose={closeMergeConfirm} fullWidth maxWidth="xs">
        <DialogTitle>Merge songs?</DialogTitle>
        <DialogContent>
          <div className={styles.mergeDirection}>
            <div className={styles.mergeRemoved}>
              <span className={styles.mergeLabel}>Removed</span>
              <span className={styles.mergeName}>{displayName}</span>
            </div>
            <div className={styles.mergeKept}>
              <span className={styles.mergeLabel}>Kept</span>
              <span className={styles.mergeName}>{mergeTargetName}</span>
            </div>
          </div>
          <p className={styles.confirmText}>
            {displayName} will be removed. {mergeTargetName} keeps its current key, transpose, instrument, notes and sheet.
          </p>
          {preview && (
            <ul className={styles.mergeList}>
              <li>
                {previewCounts(preview.versionsMoved, "version", "versions")} of {displayName} move into {mergeTargetName}{" "}
                and get new version numbers (v{preview.targetCurrentVersion + 1} onward). Played and locked events keep
                showing the same key, transpose, instrument, notes and sheet; only the version number changes.{" "}
                Played and locked events that used {displayName} will show {mergeTargetName} as their title from now on; the
                removed title is not kept anywhere.
              </li>
              <li>
                {preview.eventsRepointed === 0
                  ? `No events use ${displayName}.`
                  : `${previewCounts(preview.eventsRepointed, "event", "events")} will switch from ${displayName} to ${mergeTargetName}. Unlocked draft and scheduled events then show ${mergeTargetName}'s current content.`}
              </li>
              {preview.eventsWithBoth > 0 && (
                <li>
                  {previewCounts(preview.eventsWithBoth, "event contains", "events contain")} both songs and will list{" "}
                  {mergeTargetName} twice (not removed automatically).
                </li>
              )}
            </ul>
          )}
          {!preview && !mergeError && <p className={styles.confirmText}>Loading...</p>}
          <p className={styles.confirmText}>
            <strong>This is final and cannot be undone.</strong>
          </p>
          {mergeError && <p className={styles.error}>{mergeError}</p>}
        </DialogContent>
        <DialogActions sx={{ justifyContent: "flex-start", gap: "var(--space-sm)", padding: "var(--space-md)" }}>
          <Button type="button" variant="contained" color="error" onClick={handleMerge} disabled={merging || !preview}>
            {merging ? "Merging..." : "Merge permanently"}
          </Button>
          <Button type="button" variant="contained" color="secondary" onClick={closeMergeConfirm} disabled={merging}>
            Cancel
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={confirmOpen} onClose={closeConfirm} fullWidth maxWidth="xs">
        <DialogTitle sx={{ overflowWrap: "anywhere" }}>Delete {displayName}?</DialogTitle>
        <DialogContent>
          <p className={styles.confirmText}>
            This permanently deletes the song and {song?.versions.length === 1 ? "its 1 version" : `all ${song?.versions.length ?? 0} of its versions`}.
            This is final and cannot be undone.
          </p>
          {deleteError && <p className={styles.error}>{deleteError}</p>}
        </DialogContent>
        <DialogActions sx={{ justifyContent: "flex-start", gap: "var(--space-sm)", padding: "var(--space-md)" }}>
          <Button type="button" variant="contained" color="error" onClick={handleDelete} disabled={deleting}>
            {deleting ? "Deleting..." : "Delete permanently"}
          </Button>
          <Button type="button" variant="contained" color="secondary" onClick={closeConfirm} disabled={deleting}>
            Cancel
          </Button>
        </DialogActions>
      </Dialog>
    </Dialog>
  );
};

export default EditSongModal;
