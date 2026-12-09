import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { AskOptionOut, AskState } from "../../api/types";
import { RadioList } from "../../components/RadioList";
import {
  Badge,
  Button,
  ErrorText,
  Field,
  Select,
  Textarea,
} from "../../components/ui";
import {
  isOpen,
  REQUEST_KINDS,
  requestStatus,
  requestWhat,
  spendsUse,
  type RequestKind,
} from "../../gameRequests";
import { useAction } from "../../hooks";

/**
 * Asking the storytellers at a game (#1371), where the character's troupe takes requests:
 * a scene, a rules question, a Contacts or Allies use or something else, and where each
 * one stands. Nothing shows while none of its troupes has it on.
 */
export function AskStorytellers({
  characterId,
  online,
}: {
  characterId: string;
  online: boolean;
}) {
  const path = { params: { path: { character_id: characterId } } };
  const state = useQuery({
    queryKey: ["asks", characterId],
    queryFn: () =>
      unwrap(api.GET("/api/characters/{character_id}/requests", path)),
    // Staff answer while the game goes on.
    refetchInterval: (query) => (query.state.data?.game ? 30_000 : false),
  });
  const [asking, setAsking] = useState(false);
  const data = state.data;
  if (!data?.on) return null;
  return (
    <section
      aria-label="Ask the storytellers"
      className="mb-3 flex flex-col gap-3 rounded-md border border-ash bg-dusk/60 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-parchment">Ask the storytellers</h2>
        {data.game && !asking && (
          <Button
            variant="secondary"
            disabled={!online}
            onClick={() => setAsking(true)}
          >
            Ask…
          </Button>
        )}
      </div>
      {!data.game && (
        <p className="text-mist">
          Check in to a game to ask the storytellers there.
        </p>
      )}
      {data.game && asking && (
        <AskForm
          characterId={characterId}
          options={data.options}
          onDone={() => setAsking(false)}
        />
      )}
      <Asked state={data} online={online} />
    </section>
  );
}

function AskForm({
  characterId,
  options,
  onDone,
}: {
  characterId: string;
  options: AskOptionOut[];
  onDone: () => void;
}) {
  const kinds = REQUEST_KINDS.filter(
    (k) => !spendsUse(k.value) || options.some((o) => o.kind === k.value),
  );
  const [kind, setKind] = useState<RequestKind>("scene");
  const [traitKey, setTraitKey] = useState("");
  const [text, setText] = useState("");
  const offered = options.filter((o) => o.kind === kind);
  const chosen = offered.find((o) => o.key === traitKey);
  const ask = useAction(() =>
    unwrap(
      api.POST("/api/characters/{character_id}/requests", {
        params: { path: { character_id: characterId } },
        body: { kind, text, trait_key: spendsUse(kind) ? traitKey : "" },
      }),
    ).then(onDone),
  );
  const ready = spendsUse(kind)
    ? !!chosen && chosen.left > 0
    : text.trim().length > 0;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) ask.mutate(undefined);
      }}
    >
      <RadioList
        label="What do you need?"
        value={kind}
        options={kinds.map((k) => ({
          value: k.value,
          label: k.label,
          hint: k.hint,
        }))}
        onChange={(next) => {
          setKind(next);
          setTraitKey(
            options.find((o) => o.kind === next && o.left > 0)?.key ?? "",
          );
        }}
      />
      {spendsUse(kind) && (
        <Field
          label={kind === "contacts" ? "Which Contacts?" : "Which Allies?"}
        >
          <Select
            value={traitKey}
            onChange={(e) => setTraitKey(e.target.value)}
          >
            <option value="">Choose…</option>
            {offered.map((o) => (
              <option key={o.key} value={o.key} disabled={o.left < 1}>
                {o.label} ({o.left === 1 ? "1 use" : `${o.left} uses`} left)
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field
        label={spendsUse(kind) ? "What you ask of them" : "What you're asking"}
        hint={
          spendsUse(kind)
            ? "Asking spends one use now. Withdraw it before anyone takes it and the use comes back."
            : undefined
        }
      >
        <Textarea
          rows={2}
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <ErrorText error={ask.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!ready || ask.isPending}>
          Ask the storytellers
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Asked({ state, online }: { state: AskState; online: boolean }) {
  const withdraw = useAction((id: string) =>
    unwrap(
      api.POST("/api/requests/{request_id}/withdraw", {
        params: { path: { request_id: id } },
      }),
    ),
  );
  if (state.requests.length === 0) return null;
  return (
    <>
      <ul className="flex flex-col divide-y divide-ash">
        {state.requests.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-parchment">{requestWhat(r)}</span>
              <Badge tone={r.status === "answered" ? "gold" : "mist"}>
                {requestStatus(r)}
              </Badge>
            </div>
            {r.text && <p className="text-mist">“{r.text}”</p>}
            {r.answer && (
              <p className="border-l-2 border-gold/60 pl-2 text-parchment">
                {r.answer}
              </p>
            )}
            {isOpen(r) && (
              <div>
                <Button
                  variant="ghost"
                  disabled={!online || withdraw.isPending}
                  onClick={() => withdraw.mutate(r.id)}
                >
                  Withdraw
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ErrorText error={withdraw.error} />
    </>
  );
}
