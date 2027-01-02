"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Camera } from "@/components/capture/camera";
import { Covers } from "@/components/capture/covers";
import { Problems } from "@/components/capture/problems";
import { UploadButton } from "@/components/capture/upload-button";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { batchLimit, openBatch } from "@/lib/batch";
import { useMode } from "@/lib/session";
import { useBatch } from "@/lib/use-batch";

/** Camera, upload and the covers of the batch that is open. */
export function Capture() {
  const { locked, broken, tryAgain } = useBatch();
  if (locked) {
    return <Notice tone="warn">This batch is open in another tab. Close that tab to continue here.</Notice>;
  }
  if (broken) {
    return (
      <Notice tone="error" button={<Button variant="secondary" onClick={tryAgain}>Try again</Button>}>
        Your batch could not be read from this browser. Nothing was changed or deleted.
      </Notice>
    );
  }
  return <OpenBatch />;
}

function OpenBatch() {
  const { state, addPhotos, retakePhoto, adding } = useBatch();
  /** The camera is open for new covers, or for the row with this ID. */
  const [camera, setCamera] = useState<"new" | { retake: string } | null>(null);
  const limit = batchLimit(useMode());
  const rows = openBatch(state)?.rows ?? [];
  const later = state.current.phase !== "collecting";
  const name = later ? "Next batch" : "Covers";
  const retaking = camera && camera !== "new" ? rows.findIndex((row) => row.id === camera.retake) : -1;
  const close = () => setCamera(null);
  const dropping = useDrop(addPhotos);

  const count = (
    <p role="status" className="text-sm text-muted">
      <span className="text-base font-semibold text-foreground">
        {rows.length}/{limit}
      </span>{" "}
      covers
      {adding && `. Adding ${adding.done + 1} of ${adding.total}…`}
      {!adding && rows.length >= limit && (later ? ". The next batch is full." : ". This batch is full.")}
    </p>
  );

  return (
    <section
      aria-labelledby="capture-title"
      className={`grid gap-4 rounded-2xl border bg-paper p-4 md:p-6 ${dropping ? "border-dashed border-green bg-tint" : "border-line"}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="capture-title" tabIndex={-1} className="text-lg font-semibold">
          {name}
        </h2>
        {count}
      </div>
      {later ? (
        <p className="text-sm text-muted">
          New covers go to the next batch. You can scan it after this batch is saved or discarded.
        </p>
      ) : (
        !rows.length && (
          <p className="text-sm text-muted">
            Photograph the front cover of each book, or upload photos.
            <span className="hidden md:inline"> You can also drop them here.</span>
          </p>
        )
      )}
      {!camera && <Problems />}
      <div className="flex flex-wrap gap-3">
        <Button
          variant={later ? "secondary" : "primary"}
          onClick={() => setCamera("new")}
          className="flex-1 md:flex-none"
        >
          Camera
        </Button>
        {/* Returns nothing: photos may be added while others are still being prepared. */}
        <UploadButton variant="secondary" onFiles={(files) => void addPhotos(files)} className="flex-1 md:flex-none" />
      </div>
      <Covers rows={rows} folded={later} onRetake={(retake) => setCamera({ retake })} />
      {camera === "new" && (
        <Camera
          title={later ? "Camera: next batch" : "Camera"}
          full={rows.length >= limit}
          onPhotos={addPhotos}
          onClose={close}
        >
          <Problems />
          {count}
        </Camera>
      )}
      {retaking >= 0 && (
        <Camera
          single
          title={`Retake cover ${retaking + 1}`}
          onPhotos={async ([photo]) => {
            if (await retakePhoto(rows[retaking].id, photo)) close();
          }}
          onClose={close}
        >
          <Problems />
        </Camera>
      )}
    </section>
  );
}

/** Files dropped anywhere on the page. Without this, the browser would leave the page to show the file. */
function useDrop(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const inside = useRef(0);
  const drop = useEffectEvent(onFiles);

  useEffect(() => {
    const on = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      if (event.type === "dragover") return;
      // Each element under the pointer sends its own enter and leave.
      inside.current = event.type === "drop" ? 0 : inside.current + (event.type === "dragenter" ? 1 : -1);
      setOver(inside.current > 0 && !document.querySelector("dialog[open]"));
      const files = [...event.dataTransfer.files];
      if (event.type === "drop" && files.length && !document.querySelector("dialog[open]")) drop(files);
    };
    const names = ["dragenter", "dragover", "dragleave", "drop"] as const;
    for (const name of names) window.addEventListener(name, on);
    return () => names.forEach((name) => window.removeEventListener(name, on));
  }, []);

  return over;
}
