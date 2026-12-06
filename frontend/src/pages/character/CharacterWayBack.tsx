import { useQuery } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { BackLink } from "../../components/BackLink";
import { Breadcrumb } from "../../components/Breadcrumb";
import { useCharacterTrail } from "./characterTrail";

/**
 * The way back at the top of one of a character's own pages outside its sheet, its printed
 * sheet, badge or Jyhad card (#1345): the trail through where it lives, then the character,
 * for those who have one; for anyone else `back`, the way back the page has always had.
 * Nothing while that is being worked out. `print` for a print page's bar.
 */
export function CharacterWayBack({ characterId, back, print = false }: { characterId: string; back: { label: string; to: string }; print?: boolean }) {
  const character = useQuery({
    queryKey: ["character", characterId],
    queryFn: () => unwrap(api.GET("/api/characters/{character_id}", { params: { path: { character_id: characterId } } })),
  });
  const trail = useCharacterTrail(character.data, true);
  if (trail) return <Breadcrumb crumbs={trail} print={print} />;
  if (trail === null || character.error) return <BackLink print={print} label={back.label} to={back.to} />;
  return null;
}
