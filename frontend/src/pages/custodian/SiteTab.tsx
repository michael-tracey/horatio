import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, unwrap } from "../../api/client";
import { Badge, Button, Card, ErrorText, Field, Input } from "../../components/ui";
import { Loaded } from "../../loaded";
import { useToast } from "../../components/Toast";
import { useDates } from "../../dates";
import { useDraft } from "../../draft";
import { useAction } from "../../hooks";
import { useLoaded } from "../../loaded";
import { LoaderMark, loaders } from "../../loaders/art";
import { MOTIFS, motifFor, rememberMotif, type Motif, type MotifsBySplat } from "../../loaders/motifs";
import { SplashScreen } from "../../loaders/splash";
import { useAppearance } from "../../loaders/useMotif";
import { EmailDesignCard } from "./EmailDesign";
import { SiteFold } from "./SiteFold";
import { DiscordCard, MailCard } from "./SiteServices";

/** The site as a whole (#790): what everyone sees that only the custodian chooses,
 * how long Invite players stays on a new troupe's list (#1129), mail, its design and
 * Discord (#833, #830, #834), and what is running. Was the Settings and System tabs. */
export function SiteTab() {
  const appearance = useAppearance();
  return (
    <div className="flex flex-col gap-6">
      <Loaded query={appearance}>{(found) => <LoadingAnimationCard bySplat={found.loading_animation} />}</Loaded>
      <GettingReadyCard />
      <MailCard />
      <EmailDesignCard />
      <DiscordCard />
      <WhatIsRunningCard />
    </div>
  );
}

/**
 * The loading animation everyone sees (#568), each shown moving as it would: full
 * screen as Horatio opens, and small in a page while it waits for an answer. It is
 * kept by splat, so a splat can later have its own; this chooses the default and
 * leaves any splat's own as it is.
 */
function LoadingAnimationCard({ bySplat }: { bySplat: MotifsBySplat }) {
  const client = useQueryClient();
  const toast = useToast();
  const chosen = motifFor(bySplat);
  const [full, setFull] = useState<Motif | null>(null);
  const save = useMutation({
    mutationFn: (motif: Motif) => unwrap(api.PUT("/api/appearance/loading-animation", { body: { loading_animation: { ...bySplat, default: motif } } })),
    onSuccess: (saved, motif) => {
      client.setQueryData(["appearance"], saved);
      rememberMotif(motifFor(saved.loading_animation));
      toast({ message: `Horatio now shows the ${loaders[motif].label.toLowerCase()} while it loads.` });
    },
  });
  const shown = save.isPending ? save.variables : chosen;

  return (
    <Card title="Loading animation">
      <p className="mb-4 text-sm text-mist">
        What everyone sees while Horatio waits: full screen under the logo as it opens, signed in or not, and small in a page while it waits for an answer. Where a
        device asks for less motion, each stands still and fades gently instead.
      </p>
      {/* Two to a row on a phone, four on a desktop, so the four together are about a screen tall (#911). */}
      <div role="radiogroup" aria-label="Loading animation" className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {MOTIFS.map((motif) => {
          const { label, about } = loaders[motif];
          const on = shown === motif;
          return (
            <div key={motif} className={`flex flex-col gap-2 rounded-md border p-2 sm:gap-3 sm:p-3 ${on ? "border-gold bg-gold/10" : "border-ash"}`}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                aria-describedby={`loader-about-${motif}`}
                disabled={save.isPending}
                onClick={() => !on && save.mutate(motif)}
                className="flex flex-col items-center gap-2 rounded-md py-1 text-center sm:gap-3 sm:py-2"
              >
                <span className="grid h-16 place-items-center sm:h-20">
                  <LoaderMark motif={motif} size="block" />
                </span>
                <span className={on ? "font-medium text-gold" : "font-medium text-parchment"}>
                  {label}
                  {on && <span className="sr-only"> (chosen)</span>}
                </span>
              </button>
              <p id={`loader-about-${motif}`} className="text-center text-xs text-mist">
                {about}
              </p>
              <div className="mt-auto flex flex-wrap items-center justify-center gap-x-3 border-t border-ash pt-1 text-xs text-mist sm:pt-2">
                <span className="inline-flex items-center gap-1.5" aria-hidden="true">
                  <LoaderMark motif={motif} size="compact" />
                  Searching…
                </span>
                <Button variant="ghost" className="min-h-8 px-2 text-xs whitespace-nowrap" onClick={() => setFull(motif)} aria-label={`Preview ${label.toLowerCase()} full screen`}>
                  Full screen
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      <ErrorText error={save.error} />
      {full && <FullScreenPreview motif={full} onClose={() => setFull(null)} />}
    </Card>
  );
}

const GETTING_READY = ["site", "getting-ready"];

/** After how many days Invite players leaves every troupe's Getting your troupe ready (#1129). */
function GettingReadyCard() {
  const site = useQuery({ queryKey: GETTING_READY, queryFn: () => unwrap(api.GET("/api/site/getting-ready")) });
  return <Loaded query={site}>{(found) => <InviteDaysForm days={found.invite_players_days} />}</Loaded>;
}

function InviteDaysForm({ days }: { days: number }) {
  const toast = useToast();
  const [chosen, setChosen, settle] = useDraft(String(days));
  const save = useAction(async () => {
    const saved = await unwrap(api.PUT("/api/site/getting-ready", { body: { invite_players_days: Number(chosen) } }));
    settle(chosen);
    return saved;
  }, [GETTING_READY]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(undefined, { onSuccess: (saved) => toast({ message: `Saved. Invite players leaves the list once a troupe is ${saved.invite_players_days} days old.` }) });
  };
  return (
    <Card title="Getting your troupe ready">
      {/* The number in sight, the form folded, to keep Site short on a phone (#944). */}
      <div className="flex flex-col gap-4 text-sm">
        <p className="text-parchment">Invite players leaves a troupe's list once it is {days} days old.</p>
        <SiteFold summary="Change the number of days">
          <form onSubmit={submit} className="flex flex-col gap-3">
            <p className="text-mist">
              A new troupe's storytellers see its steps on the Overview. <strong className="font-medium text-parchment">Invite players</strong> leaves the list once the
              troupe is this many days old from the day it was made, done or not, and the count leaves it out. 30 until you change it.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Days before Invite players leaves">
                <Input type="number" inputMode="numeric" min={1} max={365} required className="w-28" value={chosen} onChange={(e) => setChosen(e.target.value)} />
              </Field>
              <Button type="submit" variant="secondary" disabled={save.isPending || chosen === String(days)}>
                Save
              </Button>
            </div>
            <ErrorText error={save.error} />
          </form>
        </SiteFold>
      </div>
    </Card>
  );
}

/** The loading screen as it shows when Horatio opens, over everything until closed. */
function FullScreenPreview({ motif, onClose }: { motif: Motif; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={`${loaders[motif].label}, full screen`}
      onClose={onClose}
      onClick={() => ref.current?.close()}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-night p-0 backdrop:bg-night"
    >
      <SplashScreen motif={motif} />
      <Button variant="secondary" autoFocus className="absolute top-safe-4 right-safe-4" onClick={() => ref.current?.close()}>
        Close
      </Button>
    </dialog>
  );
}

/** What is running here: the build deployed, since when, and whether the database
 * is on its latest migration. Enough to tell whether a fix has gone live. */
function WhatIsRunningCard() {
  const system = useQuery({ queryKey: ["system"], queryFn: () => unwrap(api.GET("/api/system")) });
  const dates = useDates();
  const loaded = useLoaded(system);
  if (loaded.instead) return loaded.instead;
  const s = loaded.data;
  const current = s.database_revision != null && s.database_revision === s.code_revision;

  return (
    <Card title="What is running">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        <Row label="Version">
          {s.commit && s.commit_url ? (
            <a href={s.commit_url} target="_blank" rel="noreferrer" className="font-mono text-gold hover:underline">
              {s.commit.slice(0, 7)}
              {s.commit.endsWith("-dirty") && " with uncommitted changes"}
            </a>
          ) : (
            <span className="text-mist">A local build, not deployed by deploy/deploy.sh</span>
          )}
        </Row>
        <Row label="Built">{s.built_at ? dates.dateTime(s.built_at) : <span className="text-mist">Unknown</span>}</Row>
        <Row label="Running since">{dates.dateTime(s.started_at)}</Row>
        <Row label="Database">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{s.database_revision ?? "not migrated"}</span>
            <Badge tone={current ? "gold" : "blood"}>{current ? "Up to date" : `Behind: this build expects ${s.code_revision ?? "unknown"}`}</Badge>
          </span>
        </Row>
        <Row label="PostgreSQL">{s.database_version}</Row>
      </dl>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-mist">{label}</dt>
      <dd>{children}</dd>
    </>
  );
}
