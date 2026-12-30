import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { api, unwrap } from "../api/client";
import { Avatar } from "../components/Avatar";
import { useToast } from "../components/Toast";
import { Button, Card, ErrorText, SessionCheckFailed } from "../components/ui";
import { LinkButton } from "../components/LinkButton";
import { useDates } from "../dates";
import { useAction, useMe } from "../hooks";
import { useLoaded } from "../loaded";
import { withNext } from "../next";

/**
 * Where a claim link lands (#481): the character a troupe is giving its player, with
 * its portrait. Signed in, claim it; signed out, sign up (or in) first and come back
 * here. It asks first, so a mail program that opens links to check them claims nothing.
 */
export function ClaimPage() {
  const { token = "" } = useParams();
  const me = useMe();
  const dates = useDates();
  const toast = useToast();
  const navigate = useNavigate();
  const here = `/claim/${token}`;
  const claim = useQuery({
    queryKey: ["claim", token, !!me.data],
    queryFn: () => unwrap(api.GET("/api/claims/{token}", { params: { path: { token } } })),
    retry: false,
    enabled: !me.isPending,
  });
  const loaded = useLoaded(claim);
  const take = useAction(async () => {
    const character = await unwrap(api.POST("/api/claims/{token}", { params: { path: { token } } }));
    toast({ message: `${character.name} is yours now.` });
    navigate(`/characters/${character.id}`);
  });

  return (
    <div className="mx-auto mt-2 max-w-sm sm:mt-8">
      <Card title="Claim your character">
        <div className="flex flex-col gap-4 text-sm">
          {loaded.instead ? (
            loaded.instead
          ) : (
            <>
              <div className="flex items-center gap-4">
                <Avatar name={loaded.data.character_name} picture={loaded.data.picture} clan={loaded.data.clan} size="md" />
                <div>
                  <p className="font-display text-lg text-gold">{loaded.data.character_name}</p>
                  <p className="text-mist">{loaded.data.clan ? `${loaded.data.clan}, of ${loaded.data.troupe_name}` : loaded.data.troupe_name}</p>
                </div>
              </div>
              <p>
                {loaded.data.troupe_name} is giving you {loaded.data.character_name}: once you claim it, it is your character, at home in the troupe and already accepted.
                {loaded.data.carried_xp > 0 && <> It comes with {loaded.data.carried_xp} unspent XP carried over.</>}
              </p>
              <p className="text-xs text-mist">This link works once, until {dates.dateTime(loaded.data.expires_at)}.</p>
              {me.data ? (
                <>
                  <ErrorText error={take.error} />
                  <Button onClick={() => take.mutate(undefined)} disabled={take.isPending}>
                    Claim {loaded.data.character_name}
                  </Button>
                  <p className="text-xs text-mist">Signed in as @{me.data.handle}. Not you? Sign out first.</p>
                </>
              ) : me.isError ? (
                // Not known to be signed out: don't offer an account (#621).
                <SessionCheckFailed />
              ) : (
                <>
                  <LinkButton to={withNext("/sign-up", here)}>Sign up to claim it</LinkButton>
                  <p className="text-center">
                    Already have an account?{" "}
                    <Link to={withNext("/sign-in", here)} className="text-gold underline">
                      Sign in
                    </Link>
                  </p>
                </>
              )}
            </>
          )}
        </div>
      </Card>
    </div>
  );
}
