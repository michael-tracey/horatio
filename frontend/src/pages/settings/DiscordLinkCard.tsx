import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { api, unwrap } from "../../api/client";
import type { DiscordAccount } from "../../api/types";
import { SectionLabel } from "../../components/Headings";
import { Button, ErrorText } from "../../components/ui";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { page } from "../../navigate";
import { useSearchParamsUpdate } from "../../useSearchParamsUpdate";

/** What Discord's callback said (`?discord=` on /account/sign-in), in plain words. */
export function outcome(said: string | null): { ok: boolean; text: string } | null {
  if (!said) return null;
  if (said === "linked") return { ok: true, text: "Your Discord account is linked." };
  if (said === "cancelled") return { ok: false, text: "Nothing was linked: you cancelled on Discord." };
  if (said === "taken") return { ok: false, text: "That Discord account is already linked to another Horatio account." };
  return { ok: false, text: said };
}

/**
 * Linking the player's own Discord account (#857): Discord confirms who they are,
 * so staff and the troupe's Discord know it's really them, not just a username
 * they typed. Once linked, it signs them in too (#1128), and confirms it's them in
 * place of a password they haven't got (#1140). A part of "Your second steps" on
 * Account › Sign-in (#1193), after the recovery codes.
 */
export function DiscordLinkSection() {
  const [params, setParams] = useSearchParamsUpdate();
  const account = useQuery({
    queryKey: ["account-discord"],
    queryFn: () => unwrap(api.GET("/api/account/discord")),
  });
  const accountLoaded = useLoaded(account);
  const link = useAction(async () => {
    const { url } = await unwrap(api.POST("/api/account/discord/link"));
    page.load(url);
  });
  const unlink = useAction(() => unwrap(api.DELETE("/api/account/discord")), [["account-discord"], ["player"]]);
  const said = outcome(params.get("discord"));
  // Back from Discord, the card is lower down the page than a phone shows at first.
  const told = useRef<HTMLParagraphElement>(null);
  const loaded = !!accountLoaded.data;
  const text = said?.text;
  useEffect(() => {
    if (text && loaded) told.current?.scrollIntoView?.({ block: "center" });
  }, [text, loaded]);
  const dismiss = () =>
    setParams(
      (now) => {
        now.delete("discord");
        return now;
      },
      { replace: true },
    );

  if (accountLoaded.instead) return account.isPending ? null : accountLoaded.instead;
  const data: DiscordAccount = accountLoaded.data;
  if (!data.available && !data.linked) return null;

  return (
    <section aria-label="Discord account" className="flex flex-col gap-2">
      <SectionLabel>Discord account</SectionLabel>
      <div className="flex flex-col gap-3">
        {said && (
          <p ref={told} role="status" className={`flex flex-wrap items-center gap-2 ${said.ok ? "text-parchment" : "text-blood-bright"}`}>
            {said.text}
            <Button type="button" variant="ghost" className="min-h-8 px-2" onClick={dismiss}>
              Dismiss
            </Button>
          </p>
        )}
        {data.linked ? (
          <>
            <p className="text-mist">
              Linked to <span className="text-parchment">@{data.handle}</span>, as Discord confirmed it. Your profile shows that username, and staff can see it's really you.
              {data.available && " You can sign in with Discord too."}
            </p>
            {data.can_unlink ? (
              <Button type="button" variant="secondary" className="self-start" disabled={unlink.isPending} onClick={() => unlink.mutate(undefined)}>
                Unlink Discord
              </Button>
            ) : (
              <p className="text-mist">
                Discord is your only way to sign in, so it stays linked. To unlink it, set a password first: ask for a link from{" "}
                <Link to="/forgot-password" className="text-gold underline">
                  Forgot your password?
                </Link>
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-mist">
              Link your Discord account so staff and your troupe's Discord know it's really you. Discord tells Horatio your username and nothing else. Once it's linked, you can
              sign in with Discord too.
            </p>
            <Button type="button" variant="secondary" className="self-start" disabled={link.isPending} onClick={() => link.mutate(undefined)}>
              Link my Discord
            </Button>
          </>
        )}
        <ErrorText error={link.error ?? unlink.error} />
      </div>
    </section>
  );
}
