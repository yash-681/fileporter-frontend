# Backend gaps found while building the new design

Nothing here was invented in the front end: each screen is built, and the missing part is left out or disabled with a reason.
Checked against the backend's `bindings/` on 25 December 2026.

## Still missing

| Area | What the design needs | What the app does today |
|---|---|---|
| Window | Overlay title bar (`titleBarStyle: Overlay`) so the top bar can carry the real window buttons; minimum size 1100x700 (config says 900x600) | Normal title bar; every screen also fits 900x600. Needs a `tauri.conf.json` change |
| App menu | `Settings…` in the FilePorter menu (macOS) | Cmd+, and the gear open Settings |
| Accent colour | The macOS accent colour | Uses the design's own blue |
| Clean, scanning | A total for a scan (`ScanProgress.total` stays empty while walking) and the folder being read | Counts files and folders, no percentage |
| Clean, junk | Progress, item names and one result per item from `junk_apply`; `junk_history` names at most five places | Shows the finished counts; asks `junk_history` for the names it has |
| Clean, system junk | A way to stop `junk_system_clean` | No Stop button for that step |
| Clean, junk | `com.fileporter.desktop` in the `exclude` list of the `user-caches` rule, next to Homebrew | FilePorter's own cache is taken out of the preview and the result here; the measured total still has it (under 1 MB) |
| Clean, leftovers | The size of each place in `junk_orphans_scan` (it gives one size per app) | A removed app's caches count under System junk and under Leftovers, so the total found is too high by that much. Cleaning both works and removes them once |
| Apps | One result per app from `junk_apply`, and the skipped folders `apps_list` could not read | Works out each app from the history entry; says nothing about unreadable folders |
| Apps (Windows) | App removal | A plain explanation instead of the button |
| Organize, preview | Date and file type on planned actions | No date on "To organize" rows; the type comes from the folder or the file name |
| Organize, preview | Applying part of a plan that isn't `categorize` | The whole plan is previewed again for just those files |
| Organize, duplicates | Time of the last check (`duplicates_list`) | "Checked … ago" is known for the current session only |
| Organize, rules | Rule id in history entries | "Last run" matches the rule's name |
| Organize, rules | "New folder each time" for rules that start by themselves | The rule editor says those runs use the existing folder |
| Organize, storage | Snapshot sizes in bytes (macOS has no public API for them) | Shows how many there are |
| Transfer | Pause a running transfer; search and filter in `transfers_list` | Stop and Resume; the list is filtered in the app |
| History | Entries for removed apps in `history_list` | No Apps filter; Apps shows its own recent removals |
| Drag and drop | Drop positions in physical pixels on macOS (they arrive as points) | Handled in the Protected list |
| Themes | Six of the seven themes have no approved design | Design gap, not backend |

## Checked and available

- File thumbnails (`files_thumbnail`) and app icons (`apps_icons`).
- Rebuildable folders and duplicate folders (`regenerable_folders_list`, `folder_duplicates_list`).
- Undo for single files: `operation_undo` takes `itemIds`.
- Undo of one exact run: Cmd+Z takes the latest entry, and every result opens its own.
- **The first `apps_list` still counts every file** (10 to 27 s, once). After that sizes are remembered and it takes about 0.3 s. Sending names first and sizes after would hide the first wait too.
- **`categorize_preview` is used for counts** and takes 1.9 to 5.1 s on 20,000 files. `categorize_count` lacks `byKind`, the clash count and the file ids the Organize tab shows.
