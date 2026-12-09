"use client";

import { useEffect, useState } from "react";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import SongForm, { type SongFormValues } from "@/components/SongForm";
import { apiFetch } from "@/lib/api-client";
import { clearEventDetailCache } from "@/lib/event-detail-cache";
import { invalidateSongsCache } from "@/lib/songs-list-cache";
import { formatSongDisplayName } from "@/lib/song-display-name";
import type { SongDetail } from "@/lib/types";
import styles from "./EditSongModal.module.css";

type EditSongModalProps = {
  open: boolean;
  groupId: string;
  onSaved: () => void;
  onCancel: () => void;
  // Called after the song was hard-deleted (only possible while no event references it). The
  // host must drop the song from whatever it shows and not reopen this modal for that groupId.
  onDeleted: (groupId: string) => void;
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
const EditSongModal = ({ open, groupId, onSaved, onCancel, onDeleted }: EditSongModalProps) => {
  const [song, setSong] = useState<SongDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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

  const closeConfirm = () => {
    if (deleting) return;
    setConfirmOpen(false);
    setDeleteError(null);
  };

  const usedIn = song?.usedInEventCount ?? 0;
  const displayName = song ? formatSongDisplayName(song) : "";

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
      </DialogContent>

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
