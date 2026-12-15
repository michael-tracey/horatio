import { api, unwrap } from "../../api/client";
import type { components } from "../../api/schema";
import { Badge, Button, ErrorText } from "../../components/ui";
import { SectionLabel } from "../../components/Headings";
import { useAction } from "../../hooks";
import { page } from "../../navigate";
import { listed } from "./botPermissions";

type Server = components["schemas"]["ServerOut"];

// Discord's limits: channels in a server, categories included, and in a category.
export const SERVER_LIMIT = 500;
export const CATEGORY_LIMIT = 50;

/**
 * The troupe's Discord servers (#1464): the main server, then its overflow servers
 * in order, with how many channels each has of the 500 Discord allows, and each of
 * Horatio's categories of 50. Staff add an overflow server through Discord's add-bot
 * screen, put them in order, remove one, and add the bot again to one it was
 * removed from.
 */
export function DiscordServers({ troupeId, servers, canEdit }: { troupeId: string; servers: Server[]; canEdit: boolean }) {
  const path = { params: { path: { troupe_id: troupeId } } };
  const invite = useAction(async (guildId: string | null) => {
    const { url } = await unwrap(
      guildId === "main"
        ? api.POST("/api/troupes/{troupe_id}/discord/invite", path)
        : api.POST("/api/troupes/{troupe_id}/discord/servers/invite", { ...path, body: { guild_id: guildId } }),
    );
    page.load(url);
  });
  const order = useAction((guildIds: string[]) => unwrap(api.PUT("/api/troupes/{troupe_id}/discord/servers", { ...path, body: { order: guildIds } })));
  const remove = useAction((guildId: string) =>
    unwrap(api.DELETE("/api/troupes/{troupe_id}/discord/servers/{guild_id}", { params: { path: { troupe_id: troupeId, guild_id: guildId } } })),
  );
  const overflow = servers.filter((s) => !s.main).map((s) => s.guild_id);
  const move = (guildId: string, by: number) => {
    const next = [...overflow];
    const at = next.indexOf(guildId);
    next.splice(at, 1);
    next.splice(at + by, 0, guildId);
    order.mutate(next);
  };
  const busy = invite.isPending || order.isPending || remove.isPending;

  return (
    <section aria-label="Discord servers" className="flex flex-col gap-2 rounded-md border border-ash p-3">
      <SectionLabel>Servers</SectionLabel>
      <p className="text-xs text-mist">
        Discord allows {SERVER_LIMIT} channels in a server, categories included, and {CATEGORY_LIMIT} in a category. When the main server is full, new
        channels that can go anywhere go on the first overflow server with room. Results, news, announcements, the In-Character channel and each
        character's channel always stay on the main server. Every player joins every server: Horatio invites anyone missing from one it needs them on.
      </p>
      <ul aria-label="The troupe's Discord servers" className="flex flex-col divide-y divide-ash">
        {servers.map((s) => {
          const n = overflow.indexOf(s.guild_id);
          return (
            <li key={s.guild_id} className="flex flex-col gap-1 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-parchment">{s.name}</span>
                <Badge tone={s.main ? "gold" : "mist"}>{s.main ? "Main server" : `Overflow ${n + 1}`}</Badge>
                {s.channels != null && <Count used={s.channels} limit={SERVER_LIMIT} what="channels" />}
                {canEdit && !s.main && (
                  <span className="flex flex-wrap gap-1">
                    {n > 0 && (
                      <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" aria-label={`Move ${s.name} up`} disabled={busy} onClick={() => move(s.guild_id, -1)}>
                        Up
                      </Button>
                    )}
                    {n < overflow.length - 1 && (
                      <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" aria-label={`Move ${s.name} down`} disabled={busy} onClick={() => move(s.guild_id, 1)}>
                        Down
                      </Button>
                    )}
                    <Button type="button" variant="ghost" className="min-h-8 px-2 text-xs" aria-label={`Remove ${s.name}`} disabled={busy} onClick={() => remove.mutate(s.guild_id)}>
                      Remove
                    </Button>
                  </span>
                )}
              </div>
              {s.categories.length > 0 && (
                <ul aria-label={`Horatio's categories on ${s.name}`} className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  {s.categories.map((c) => (
                    <li key={c.id}>
                      {c.name}: <Count used={c.channels} limit={CATEGORY_LIMIT} what="channels" />
                    </li>
                  ))}
                </ul>
              )}
              {s.problem && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-blood-bright">{s.problem}</span>
                  {canEdit && s.readd && (
                    <Button type="button" variant="secondary" className="min-h-8 px-2 text-xs" disabled={busy} onClick={() => invite.mutate(s.main ? "main" : s.guild_id)}>
                      Add the bot again
                    </Button>
                  )}
                </div>
              )}
              {!s.main && s.lacks && s.lacks.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-blood-bright">To make and close conversations here, the Horatio bot needs {listed(s.lacks)}.</span>
                  {canEdit && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-h-8 px-2 text-xs"
                      aria-label={`Update the bot's permissions on ${s.name}`}
                      disabled={busy}
                      onClick={() => invite.mutate(s.guild_id)}
                    >
                      Update the bot's permissions
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {canEdit && (
        <div>
          <Button type="button" variant="secondary" className="min-h-8 px-3 text-xs" disabled={busy} onClick={() => invite.mutate(null)}>
            Add an overflow server
          </Button>
        </div>
      )}
      <ErrorText error={invite.error ?? order.error ?? remove.error} />
    </section>
  );
}

/** How many of Discord's limit are used: gold when nearly full, red when full. */
function Count({ used, limit, what }: { used: number; limit: number; what: string }) {
  const tone = used >= limit ? "text-blood-bright" : used >= limit * 0.9 ? "text-gold" : "text-mist";
  return (
    <span className={`text-xs ${tone}`}>
      {used} of {limit} {what}
    </span>
  );
}
