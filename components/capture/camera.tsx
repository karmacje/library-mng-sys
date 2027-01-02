"use client";

import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { UploadButton } from "@/components/capture/upload-button";
import { useDoubleTapGuard } from "@/components/capture/use-double-tap-guard";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Notice } from "@/components/ui/notice";

type Props = {
  title: string;
  /** One photo from the camera, or those chosen with **Upload**. **Capture** waits for the promise. */
  onPhotos: (photos: Blob[]) => unknown;
  onClose: () => void;
  /** Takes one photo only, such as for **Retake**. The parent closes it. **Upload** is always offered. */
  single?: boolean;
  /** No photo can be taken now. */
  full?: boolean;
  /** Between the picture and the buttons, such as a count. */
  children?: ReactNode;
};

/** The live camera in a dialog. It stays open for the next book. Show it only while it is needed. */
export function Camera({ title, onPhotos, onClose, single = false, full = false, children }: Props) {
  const { ref, live, problem, tryAgain, setLive } = useCamera();
  useDoubleTapGuard();

  async function capture() {
    const video = ref.current!;
    const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    const photo = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
    // The pause keeps a double tap from taking the same book twice.
    await Promise.all([onPhotos([photo]), new Promise((resolve) => setTimeout(resolve, 400))]);
  }

  return (
    <Dialog open onClose={onClose} title={title}>
      <div className="grid gap-4">
        {problem ? (
          <Notice
            tone="error"
            button={
              <Button variant="secondary" onClick={tryAgain}>
                Try again
              </Button>
            }
          >
            {problem} You can upload photos instead.
          </Notice>
        ) : (
          <video
            ref={ref}
            aria-label="Camera picture"
            autoPlay
            muted
            playsInline
            onPlaying={() => setLive(true)}
            className="h-[50dvh] w-full rounded-xl bg-foreground object-contain"
          />
        )}
        {children}
        <div className="flex flex-wrap gap-3">
          {!problem && (
            <Button onClick={capture} disabled={!live || full} className="flex-1">
              Capture
            </Button>
          )}
          {(problem || single) && (
            <UploadButton
              variant={problem ? "primary" : "secondary"}
              multiple={!single}
              disabled={full}
              onFiles={onPhotos}
              className="flex-1"
            />
          )}
          <Button variant="secondary" onClick={onClose} className="flex-1">
            {single ? "Cancel" : "Done"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** The camera is on only while the dialog is open and the page can be seen. */
function useCamera() {
  const ref = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const visible = usePageVisible();
  const on = visible && !problem;

  useEffect(() => {
    if (!on) return;
    const video = ref.current!;
    let stream: MediaStream | undefined;
    let closed = false;
    const stop = () => stream?.getTracks().forEach((track) => track.stop());

    async function start() {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        // The answer may come after closing: then the camera must go off again.
        if (closed) return stop();
        // Unplugged, or no longer allowed. `stop()` does not send this.
        stream.getVideoTracks()[0].addEventListener("ended", () => setProblem("The camera was turned off."));
        video.srcObject = stream;
        await video.play();
      } catch (error) {
        stop();
        if (!closed) setProblem(words(error));
      }
    }
    void start();
    return () => {
      closed = true;
      stop();
      video.srcObject = null;
      setLive(false);
    };
  }, [on]);

  return { ref, live, problem, setLive, tryAgain: () => setProblem(null) };
}

function words(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError") return "The camera is not allowed. You can allow it in the settings of the browser.";
  if (name === "NotReadableError" || name === "AbortError") return "The camera did not start. Another app may be using it.";
  return "No camera was found.";
}

const usePageVisible = () =>
  useSyncExternalStore(
    (changed) => {
      document.addEventListener("visibilitychange", changed);
      return () => document.removeEventListener("visibilitychange", changed);
    },
    () => !document.hidden,
    () => true,
  );
