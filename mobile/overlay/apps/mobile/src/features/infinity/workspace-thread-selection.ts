import { createContext } from "react";

import type { Thread } from "./splitTree";

/** Lets an embedded thread hand linked-thread actions back to the split host. */
export const WorkspaceThreadSelectionContext = createContext<((target: Thread) => void) | null>(
  null,
);
