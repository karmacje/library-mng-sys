import { useEffect } from "react";

const DOUBLE_TAP = 500;
const SAME_PLACE = 30;

/** For a dialog: the second half of a double tap that closed it must not press what was under it. */
export function useDoubleTapGuard() {
  useEffect(() => {
    let last: MouseEvent | undefined;
    let closed = false;
    const click = (event: MouseEvent) => {
      if (event.detail === 0) return; // A key, which has no place.
      const again =
        last &&
        event.timeStamp - last.timeStamp < DOUBLE_TAP &&
        Math.hypot(event.clientX - last.clientX, event.clientY - last.clientY) < SAME_PLACE;
      if (closed && again) {
        event.preventDefault();
        event.stopPropagation();
      } else last = event;
    };
    window.addEventListener("click", click, true);
    return () => {
      closed = true;
      setTimeout(() => window.removeEventListener("click", click, true), DOUBLE_TAP);
    };
  }, []);
}
