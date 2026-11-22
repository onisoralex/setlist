"use client";

import Button from "@mui/material/Button";
import SvgIcon from "@mui/material/SvgIcon";

type SongEventsIconButtonProps = {
  onClick: () => void;
};

// Calendar "events this song was used in" button; sibling of EditIconButton and built the same
// way (inlined Material "CalendarMonth" path, no @mui/icons-material dependency, same small
// secondary styling so the two sit together in one row).
const SongEventsIconButton = ({ onClick }: SongEventsIconButtonProps) => (
  <Button
    type="button"
    variant="contained"
    color="secondary"
    size="small"
    onClick={onClick}
    aria-label="Events this song was used in"
    title="Events this song was used in"
    sx={{ minWidth: 0, paddingInline: "var(--space-sm)" }}
  >
    <SvgIcon fontSize="small">
      <path d="M19 4h-1V2h-2v2H8V2H6v2H5c-1.11 0-1.99.9-1.99 2L3 20c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zm0-12H5V6h14v2zM9 14H7v-2h2v2zm4 0h-2v-2h2v2zm4 0h-2v-2h2v2zm-8 4H7v-2h2v2zm4 0h-2v-2h2v2zm4 0h-2v-2h2v2z" />
    </SvgIcon>
  </Button>
);

export default SongEventsIconButton;
