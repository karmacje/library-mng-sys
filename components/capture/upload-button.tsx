"use client";

import { type ComponentProps, useRef } from "react";

import { Button } from "@/components/ui/button";
import { PHOTO_TYPES } from "@/lib/images";

type Props = Omit<ComponentProps<typeof Button>, "onClick" | "children"> & {
  onFiles: (files: File[]) => unknown;
  multiple?: boolean;
};

/** **Upload**: opens the browser's own file or photo picker. */
export function UploadButton({ onFiles, multiple = true, ...props }: Props) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button {...props} onClick={() => input.current!.click()}>
        Upload
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        accept={PHOTO_TYPES}
        multiple={multiple}
        onChange={(event) => {
          const files = [...event.target.files!];
          // Otherwise the same file could not be chosen a second time.
          event.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}
