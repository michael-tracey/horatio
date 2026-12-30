import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Me } from "../../api/types";

const signedIn = (client: QueryClient) => client.getQueryData<Me | null>(["me"])?.id ?? null;

/** Whoever opened the page: what it keeps on the device is theirs, though someone else signs in meanwhile (#1789), as its taps are (usePlay.ts). */
export function useOpener(): string | null {
  const client = useQueryClient();
  return useState(() => signedIn(client))[0];
}

/** Whether someone else is known to be signed in now, in another tab say. */
export function someoneElse(client: QueryClient, who: string | null): boolean {
  const now = signedIn(client);
  return !!who && !!now && now !== who;
}
