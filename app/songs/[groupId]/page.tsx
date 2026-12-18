"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import EditIconButton from "@/components/EditIconButton";
import EditSongModal from "@/components/EditSongModal";
import SongEventsIconButton from "@/components/SongEventsIconButton";
import SongEventsModal from "@/components/SongEventsModal";
import { apiFetch } from "@/lib/api-client";
import { formatGermanDateTime } from "@/lib/date-format";
import { applyOctaveUpSymbol } from "@/lib/notation";
import { formatSongDisplayName } from "@/lib/song-display-name";
import { useSetHeaderTitle } from "@/components/HeaderTitleProvider";
import type { SongDetail, Settings } from "@/lib/types";
import styles from "./page.module.css";

type SongDetailPageProps = { params: Promise<{ groupId: string }> };

const SongDetailPage = ({ params }: SongDetailPageProps) => {
  const { groupId } = use(params);
  const router = useRouter();
  const [song, setSong] = useState<SongDetail | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);

  const loadSong = () => {
    Promise.all([
      apiFetch<SongDetail>(`/api/songs/${groupId}`),
      apiFetch<Settings>("/api/settings"),
    ])
      .then(([songResult, settingsResult]) => {
        setSong(songResult);
        setSettings(settingsResult);
      })
      .catch((err) => setError(err.message));
  };

  useEffect(loadSong, [groupId]);

  useSetHeaderTitle(song ? formatSongDisplayName(song) : "");

  if (error) return <p className={styles.error}>{error}</p>;
  if (!song || !settings) return <p>Loading...</p>;

  const displaySheet = song.sheet ? applyOctaveUpSymbol(song.sheet, settings.octaveUpDisplaySymbol) : null;

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <p className={styles.meta}>
          {song.key} ({song.transpose}) &middot; {song.instrument}
        </p>
        <div className={styles.actions}>
          <EditIconButton onClick={() => setEditOpen(true)} />
          <SongEventsIconButton onClick={() => setEventsOpen(true)} />
        </div>
      </div>

      {song.notes && <p className={styles.notes}>{song.notes}</p>}

      {displaySheet ? (
        <pre className={styles.sheet}>{displaySheet}</pre>
      ) : (
        <p className={styles.empty}>No chord sheet yet.</p>
      )}

      {song.versions.length > 1 && (
        <details className={styles.history}>
          <summary>Version history ({song.versions.length})</summary>
          <ul>
            {song.versions.map((v) => (
              <li key={v.id}>
                v{v.version} &mdash; {formatGermanDateTime(v.createdAt)}
              </li>
            ))}
          </ul>
        </details>
      )}

      {eventsOpen && (
        <SongEventsModal groupId={groupId} songName={formatSongDisplayName(song)} onClose={() => setEventsOpen(false)} />
      )}

      <EditSongModal
        open={editOpen}
        groupId={groupId}
        onSaved={() => {
          setEditOpen(false);
          loadSong();
        }}
        onCancel={() => setEditOpen(false)}
        onDeleted={() => router.push("/songs")}
        onMerged={(_sourceGroupId, survivorGroupId) => {
          setEditOpen(false);
          router.push(`/songs/${survivorGroupId}`);
        }}
      />
    </div>
  );
};

export default SongDetailPage;
