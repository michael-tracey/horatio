import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, unwrap } from "../../api/client";
import type { ConversationChoiceOut, ConversationOut, ConversationTroupeOut } from "../../api/types";
import { CharacterPicker } from "../../components/CharacterPicker";
import { Dialog } from "../../components/Dialog";
import { useToast } from "../../components/Toast";
import { Badge, Button, Empty, ErrorText, Field, Input, Loading, Select } from "../../components/ui";
import { useAction } from "../../hooks";
import { askingTroupes, channelSlug, listed, stateLabel } from "./conversations";

/** A character's private conversations, and whether it can ask for another where. */
export function useCharacterConversations(characterId: string) {
  return useQuery({
    queryKey: ["conversations", "character", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}/conversations", { params: { path: { character_id: characterId } } })),
  });
}

/**
 * "Talk privately with…" (#1465): a button opening the form, where the character can
 * ask for a conversation in any of its troupes. Nothing shows where no troupe of its
 * offers them; a player stopped from asking is told the storytellers turned it off.
 */
export function TalkPrivatelyButton({ characterId, characterName, variant = "secondary" }: { characterId: string; characterName: string; variant?: "secondary" | "ghost" }) {
  const found = useCharacterConversations(characterId);
  const [open, setOpen] = useState(false);
  if (!found.data) return null;
  const { can, why } = askingTroupes(found.data.troupes);
  if (!can.length) return why ? <p className="text-sm text-mist">{why}</p> : null;
  return (
    <>
      <Button type="button" variant={variant} onClick={() => setOpen(true)}>
        Talk privately with…
      </Button>
      <Dialog title={`Talk privately as ${characterName}`} open={open} onClose={() => setOpen(false)} phoneFull>
        {open && <TalkPrivately characterId={characterId} characterName={characterName} troupes={can} onDone={() => setOpen(false)} />}
      </Dialog>
    </>
  );
}

/**
 * Asking for a private conversation between the character and others of its troupe, on
 * its Discord or held in Horatio (#1510):
 * pick them one at a time (the same pickers as the troupe's others, which leave out
 * archived NPCs), and with three or more, name it, seeing as they type the name Discord
 * will show. A set of characters with a conversation already goes to it.
 */
export function TalkPrivately({
  characterId,
  characterName,
  troupes,
  onDone,
}: {
  characterId: string;
  characterName: string;
  troupes: ConversationTroupeOut[];
  onDone: () => void;
}) {
  const [troupeId, setTroupeId] = useState(troupes[0]!.troupe_id);
  const troupe = troupes.find((t) => t.troupe_id === troupeId) ?? troupes[0]!;
  const [picked, setPicked] = useState<ConversationChoiceOut[]>([]);
  const [name, setName] = useState("");
  const navigate = useNavigate();
  const toast = useToast();
  const choices = useQuery({
    queryKey: ["conversations", "choices", characterId, troupeId],
    queryFn: () =>
      unwrap(
        api.GET("/api/characters/{character_id}/conversations/choices", {
          params: { path: { character_id: characterId }, query: { troupe_id: troupeId } },
        }),
      ),
  });
  const ask = useAction(() =>
    unwrap(
      api.POST("/api/characters/{character_id}/conversations", {
        params: { path: { character_id: characterId } },
        body: { troupe_id: troupeId, others: picked.map((c) => c.id), name: picked.length >= 2 ? name : null },
      }),
    ),
  );
  const named = picked.length >= 2;
  const slug = channelSlug(name);
  const full = picked.length + 1 >= troupe.most_characters;
  const left = (choices.data ?? []).filter((c) => !picked.some((p) => p.id === c.id));
  const two = [characterName, ...picked.map((c) => c.name)].sort((a, b) => a.localeCompare(b));
  const here = troupe.place === "horatio";
  const done = (found: { conversation: ConversationOut; existing: boolean }) => {
    toast({
      message: found.existing
        ? `${listed(two)} have a conversation already: here it is.`
        : found.conversation.state === "waiting"
          ? "Asked: the storytellers approve it first."
          : found.conversation.place === "horatio"
            ? "It's open: write the first message."
            : "Asked: Horatio makes it on Discord shortly.",
    });
    onDone();
    navigate(`/conversations/${found.conversation.id}`);
  };
  return (
    <form
      aria-label="Talk privately"
      className="flex flex-col gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        ask.mutate(undefined, { onSuccess: done });
      }}
    >
      <p className="text-mist">
        {here ? `A private conversation in Horatio between ${characterName} and the characters you pick.` : `A private channel on ${troupe.troupe_name}'s Discord between ${characterName} and the characters you pick.`} Their players
        are let in, and the troupe's staff can read it.
        {troupe.mode === "approval" && troupe.as_player ? " The storytellers approve it first." : ""}
        {troupe.on_behalf ? ` You ask as staff, on ${characterName}'s behalf.` : ""}
      </p>
      {troupes.length > 1 && (
        <Field label="Troupe">
          <Select
            value={troupeId}
            onChange={(e) => {
              setTroupeId(e.target.value);
              setPicked([]);
            }}
          >
            {troupes.map((t) => (
              <option key={t.troupe_id} value={t.troupe_id}>
                {t.troupe_name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {picked.length > 0 && (
        <ul aria-label="Talking with" className="flex flex-wrap gap-2">
          {picked.map((c) => (
            <li key={c.id} className="flex items-center gap-1 rounded-full border border-ash px-3 py-1">
              <span className="text-parchment">{c.name}</span>
              <button type="button" className="text-mist hover:text-parchment" aria-label={`Leave out ${c.name}`} onClick={() => setPicked(picked.filter((p) => p.id !== c.id))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className="text-mist">{troupe.troupe_name} allows at most {troupe.most_characters} characters in one conversation.</p>
      ) : (
        <CharacterPicker
          key={picked.length}
          label={picked.length ? "And with" : "Talk with"}
          listLabel="Characters"
          choices={left}
          picked={null}
          onPick={(choice) => choice && setPicked([...picked, choice])}
          loading={choices.isPending}
        />
      )}
      {named && (
        <Field label="Name" hint={slug ? (here ? "Its name, as you write it." : `On Discord: #${slug}`) : "A conversation of three or more needs a name, with a letter or a number in it."}>
          <Input value={name} maxLength={200} placeholder="The Boathouse" onChange={(e) => setName(e.target.value)} />
        </Field>
      )}
      {picked.length === 1 && !here && <p className="text-xs text-mist">On Discord: #{channelSlug(two.join(" "))}</p>}
      <ErrorText error={ask.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!picked.length || (named && !slug) || ask.isPending}>
          {picked.length ? `Ask for a conversation with ${listed(picked.map((c) => c.name))}` : "Ask"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** One conversation in a list: its name, who is in it, where it stands, and its link. */
export function ConversationRow({ conversation, dates, activity = false }: { conversation: ConversationOut; dates?: { date: (at: string) => string }; activity?: boolean }) {
  const inIt = conversation.members.filter((m) => !m.left_at).map((m) => m.name);
  return (
    <li className="flex flex-col gap-1 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
      <Link to={`/conversations/${conversation.id}`} className="font-semibold break-all text-parchment underline-offset-2 hover:underline">
        {conversation.title}
      </Link>
      <span className="min-w-0 text-mist sm:flex-1">{listed(inIt)}</span>
      {activity && dates && conversation.state === "made" && (
        <span className="text-xs text-mist">
          {conversation.last_active_at ? `Last written in ${dates.date(conversation.last_active_at)}` : conversation.place === "horatio" ? "Nobody has written yet" : "Not checked yet"}
        </span>
      )}
      <span className="flex flex-wrap items-center gap-2">
        <Badge tone={conversation.state === "made" ? "gold" : "mist"}>{stateLabel(conversation)}</Badge>
        {conversation.unread && <Badge tone="blood">New messages</Badge>}
        {conversation.closing_at && dates && <Badge tone="blood">Closing {dates.date(conversation.closing_at)}</Badge>}
        {conversation.link && (
          <a href={conversation.link} target="_blank" rel="noreferrer" className="text-sm underline hover:text-parchment">
            Open in Discord
          </a>
        )}
      </span>
    </li>
  );
}

/** A character's private conversations, on its page: a way to ask for one, and each it is in. */
export function CharacterConversations({ characterId, characterName }: { characterId: string; characterName: string }) {
  const found = useCharacterConversations(characterId);
  if (found.isPending) return <Loading />;
  if (found.error) return <ErrorText error={found.error} />;
  const live = found.data.conversations.filter((c) => c.state !== "closed");
  const closed = found.data.conversations.filter((c) => c.state === "closed");
  return (
    <section aria-label="Private conversations" className="flex flex-col gap-3 rounded-lg border border-ash bg-dusk p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg text-gold">Private conversations</h2>
        <TalkPrivatelyButton characterId={characterId} characterName={characterName} />
      </div>
      <p className="text-sm text-mist">
        {found.data.troupes.length > 0 && found.data.troupes.every((t) => t.place === "horatio")
          ? `Private conversations in Horatio between ${characterName} and other characters.`
          : `Private channels on the troupe's Discord between ${characterName} and other characters.`}{" "}
        Each is its own set of characters: asking for the same ones again takes you to theirs.
      </p>
      {live.length === 0 ? (
        <Empty>{characterName} isn't in any conversation yet.</Empty>
      ) : (
        <ul aria-label={`${characterName}'s conversations`} className="flex flex-col divide-y divide-ash text-sm">
          {live.map((c) => (
            <ConversationRow key={c.id} conversation={c} />
          ))}
        </ul>
      )}
      {closed.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-mist">Closed ({closed.length})</summary>
          <ul className="flex flex-col divide-y divide-ash">
            {closed.map((c) => (
              <ConversationRow key={c.id} conversation={c} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/**
 * On the Play View (#1465): "Talk privately with…", and how many conversations the
 * character is in, which its page lists. Nothing shows where none of its troupes offers
 * them and it is in none.
 */
export function PlayConversations({ characterId, characterName }: { characterId: string; characterName: string }) {
  const found = useCharacterConversations(characterId);
  if (!found.data) return null;
  const live = found.data.conversations.filter((c) => c.state !== "closed");
  const { can, why } = askingTroupes(found.data.troupes);
  if (!can.length && !why && !live.length) return null;
  return (
    <section aria-label="Private conversations" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-ash bg-dusk/60 p-3 text-sm">
      <span>
        <span className="font-semibold text-parchment">Private conversations</span>{" "}
        {live.length > 0 ? (
          <Link to={`/characters/${characterId}/conversations`} className="text-mist underline hover:text-parchment">
            {live.length === 1 ? "1 conversation" : `${live.length} conversations`}
          </Link>
        ) : (
          <span className="text-mist">None yet.</span>
        )}
      </span>
      <TalkPrivatelyButton characterId={characterId} characterName={characterName} />
    </section>
  );
}

/** A character to add to a conversation, and a name when it makes three. */
export function AddToConversation({ conversation }: { conversation: ConversationOut }) {
  const [picked, setPicked] = useState<ConversationChoiceOut | null>(null);
  const [name, setName] = useState("");
  const choices = useQuery({
    queryKey: ["conversations", "adding", conversation.id],
    queryFn: () => unwrap(api.GET("/api/conversations/{conversation_id}/choices", { params: { path: { conversation_id: conversation.id } } })),
  });
  const add = useAction(() =>
    unwrap(
      api.POST("/api/conversations/{conversation_id}/characters", {
        params: { path: { conversation_id: conversation.id } },
        body: { character_id: picked!.id, name: conversation.needs_name_to_add ? name : null },
      }),
    ),
  );
  const slug = channelSlug(name);
  const duplicate = (add.error as { detail?: { conversation_id?: string } } | null)?.detail?.conversation_id;
  return (
    <form
      aria-label="Add a character"
      className="flex flex-col gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (picked)
          add.mutate(undefined, {
            onSuccess: () => {
              setPicked(null);
              setName("");
            },
          });
      }}
    >
      <CharacterPicker key={picked?.id ?? "none"} label="Add a character" listLabel="Characters" choices={choices.data ?? []} picked={picked?.id ?? null} onPick={setPicked} loading={choices.isPending} />
      {picked && conversation.needs_name_to_add && (
        <Field label="Name" hint={slug && conversation.place !== "horatio" ? `With three characters it needs a name. On Discord: #${slug}` : "With three characters it needs a name."}>
          <Input value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        </Field>
      )}
      <ErrorText error={add.error} />
      {duplicate && (
        <Link to={`/conversations/${duplicate}`} className="underline hover:text-parchment">
          Go to their conversation
        </Link>
      )}
      <div>
        <Button type="submit" variant="secondary" disabled={!picked || (conversation.needs_name_to_add && !slug) || add.isPending}>
          {picked ? `Add ${picked.name}` : "Add"}
        </Button>
      </div>
    </form>
  );
}
