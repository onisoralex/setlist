"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import { apiFetch } from "@/lib/api-client";
import { formatGermanDate } from "@/lib/date-format";
import type { EventStatus, EventType, SongEventUsage } from "@/lib/types";
import styles from "./SongEventsModal.module.css";

const EVENT_TYPE_LABELS: Record<EventType, string> = {
  sunday_morning: "Sunday Morning",
  sunday_evening: "Sunday Evening",
  other: "Other",
};

const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  played: "Played",
};

type SongEventsModalProps = {
  groupId: string;
  songName: string;
  onClose: () => void;
};

// Read-only list of the events a song was used in (GET /api/songs/:groupId/events). Mounted
// only while open (like ChangeTitleModal), so every open fetches fresh data -- no cache, since
// events can change between opens. Dialog supplies Escape/backdrop close.
const SongEventsModal = ({ groupId, songName, onClose }: SongEventsModalProps) => {
  const [usages, setUsages] = useState<SongEventUsage[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    apiFetch<SongEventUsage[]>(`/api/songs/${groupId}/events`)
      .then(setUsages)
      .catch((err) => setError(err.message));
  }, [groupId]);

  useEffect(load, [load]);

  const handleRetry = () => {
    setError(null);
    load();
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle sx={{ overflowWrap: "anywhere" }}>Events: {songName}</DialogTitle>
      <DialogContent dividers>
        {error && (
          <div className={styles.error}>
            <span>{error}</span>
            <Button type="button" variant="contained" color="secondary" size="small" onClick={handleRetry}>
              Retry
            </Button>
          </div>
        )}
        {!error && !usages && <p className={styles.message}>Loading...</p>}
        {usages && usages.length === 0 && <p className={styles.message}>Not used in any event yet.</p>}
        {usages && usages.length > 0 && (
          <List disablePadding>
            {usages.map((usage) => (
              <ListItemButton
                key={usage.entryId}
                component={Link}
                href={`/events/${usage.eventId}`}
                onClick={onClose}
                sx={{ flexDirection: "column", alignItems: "flex-start", gap: "var(--space-xs)" }}
              >
                <span className={styles.rowTop}>
                  <span className={styles.rowTitle}>
                    {formatGermanDate(usage.date)} &middot; {usage.name ?? EVENT_TYPE_LABELS[usage.type]}
                  </span>
                  <Chip size="small" variant="outlined" label={EVENT_STATUS_LABELS[usage.status]} />
                </span>
                <span className={styles.rowDetails}>
                  v{usage.version} &middot; {usage.key} ({usage.transpose}) &middot; {usage.instrument}
                </span>
              </ListItemButton>
            ))}
          </List>
        )}
      </DialogContent>
      <DialogActions>
        <Button type="button" variant="contained" color="secondary" onClick={onClose}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default SongEventsModal;
