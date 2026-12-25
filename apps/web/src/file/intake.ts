/*
 * The ways a file comes in: picked with a button (`openFiles`), dropped on the page, or opened with
 * the installed app from the computer's file manager (the manifest's `file_handlers`, which only
 * Chromium knows; the others offer the app for no file, and picking and dropping work everywhere).
 */

let take: ((files: File[]) => void) | undefined;

/** Reads these files and shows what is in them (FileView.tsx). */
export const openFiles = (files: File[]) => take?.(files);

/** What a file can end with; a phone's picker goes by the types. */
export const FILE_TYPES =
  ".gpx,.kml,.kmz,.geojson,.json,application/gpx+xml,application/geo+json,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz";

interface LaunchQueue {
  setConsumer(consumer: (launch: { files?: { getFile(): Promise<File> }[] }) => void): void;
}

/** (a picture dragged inside the page counts as a file too, with the HTML it is drawn by) */
const hasFiles = (event: DragEvent) => {
  const types = event.dataTransfer?.types ?? [];
  return types.includes("Files") && !types.includes("text/html");
};

export function takeFiles(open: (files: File[]) => void): () => void {
  take = open;
  // without this the browser leaves the app and shows the file's text
  const over = (event: DragEvent) => {
    if (hasFiles(event)) event.preventDefault();
  };
  const drop = (event: DragEvent) => {
    if (!hasFiles(event) || event.defaultPrevented) return;
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length) open(files);
  };
  window.addEventListener("dragover", over);
  window.addEventListener("drop", drop);
  const { launchQueue } = window as { launchQueue?: LaunchQueue };
  launchQueue?.setConsumer(({ files }) => {
    if (files?.length)
      void Promise.all(files.map((file) => file.getFile())).then(open, () => {
        // moved or deleted since: the browser has said so
      });
  });
  return () => {
    window.removeEventListener("dragover", over);
    window.removeEventListener("drop", drop);
  };
}
