import type { MouseEvent } from "react";

/**
 * Leaves out the second click of a double tap. By then the list may have moved, or a dialog may have opened,
 * and that click would land on another button. A key press always counts.
 */
export const singleTap = (event: MouseEvent, action: () => unknown) => (event.detail > 1 ? undefined : action());
