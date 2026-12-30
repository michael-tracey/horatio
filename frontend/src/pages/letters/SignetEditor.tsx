import { useState } from "react";
import { api, unwrap } from "../../api/client";
import type { Signet } from "../../api/types";
import { Segmented } from "../../components/Segmented";
import { Button, ErrorText, Input } from "../../components/ui";
import { useAction } from "../../hooks";
import { Seal } from "./Seal";
import { SIGNET_STYLES, SIGNET_WAXES, styleOf, waxOf, type SignetStyle, type SignetWax } from "./signet";

/**
 * A character's signet (#1475), on its Letters tab where its troupe uses letters: the seal on its
 * letters, its initial, style and wax, saved as each changes. Nothing needs choosing: until
 * someone does, it is the first letter of the character's name, decorative, in deep red wax.
 */
export function SignetEditor({ characterId, characterName, signet }: { characterId: string; characterName: string; signet: Signet }) {
  const [initial, setInitial] = useState(signet.initial ?? "");
  const save = useAction((chosen: { initial?: string | null; style?: SignetStyle; wax?: SignetWax }) =>
    unwrap(
      api.PUT("/api/characters/{character_id}/signet", {
        params: { path: { character_id: characterId } },
        body: {
          initial: signet.initial,
          style: signet.style,
          wax: signet.wax,
          ...chosen,
        },
      }),
    ),
  );
  const reset = useAction(
    () =>
      unwrap(
        api.PUT("/api/characters/{character_id}/signet", {
          params: { path: { character_id: characterId } },
          body: {},
        }),
      ),
    [["letters", "character", characterId]],
    { done: (found) => setInitial(found.initial ?? "") },
  );
  const typed = (value: string) => {
    const letter =
      [...value]
        .filter((ch) => /\p{L}/u.test(ch))
        .pop()
        ?.toUpperCase() ?? "";
    setInitial(letter);
    if (letter && letter !== signet.initial) save.mutate({ initial: letter });
  };
  return (
    <section aria-label="Signet" className="flex flex-col gap-3 rounded-md border border-ash p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <Seal
          look={signet}
          size={56}
          title={`${characterName}'s signet: ${signet.initial ?? "plain"}, ${styleOf(signet.style).label.toLowerCase()}, in ${waxOf(signet.wax).label.toLowerCase()} wax`}
        />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-parchment">Signet</h3>
          <p className="text-mist">
            The seal pressed into the wax of {characterName}'s letters.
            {signet.default ? " It starts as the first letter of the name; change it if you like." : ""}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1">
          <span className="text-mist">Initial</span>
          <Input className="w-14 text-center" value={initial} maxLength={2} autoComplete="off" onChange={(e) => typed(e.target.value)} />
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-mist">Style</span>
          <Segmented
            label="Style"
            value={signet.style}
            onChange={(style) => save.mutate({ style })}
            options={SIGNET_STYLES.map((s) => ({
              value: s.value,
              label: <span style={{ fontFamily: s.font }}>{s.label}</span>,
            }))}
          />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-mist">Wax</span>
        <Segmented
          label="Wax"
          value={signet.wax}
          onChange={(wax) => save.mutate({ wax })}
          options={SIGNET_WAXES.map((w) => ({
            value: w.value,
            label: (
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-3.5 w-3.5 rounded-full"
                  style={{
                    background: `radial-gradient(circle at 35% 35%, ${w.shine}, ${w.wax} 60%, ${w.shadow})`,
                  }}
                />
                {w.label}
              </span>
            ),
          }))}
        />
      </div>
      <ErrorText error={save.error ?? reset.error} />
      {!signet.default && (
        <div>
          <Button
            type="button"
            variant="ghost"
            disabled={reset.isPending}
            onClick={() =>
              reset.mutate(undefined)
            }
          >
            Back to the default
          </Button>
        </div>
      )}
    </section>
  );
}
