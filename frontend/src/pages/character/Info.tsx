import type { ReactNode } from "react";
import { Link } from "react-router";
import type { CatalogueOut } from "../../api/types";
import { useClanName } from "../../components/ClanNames";
import { ClanWeakness, hasWeakness, type Weakened } from "../../components/ClanWeakness";
import { InfoButton } from "../../components/InfoButton";
import { PageRef, pageLabel } from "../../components/TraitInfo";
import { categoryInfo, choiceInfo, partInfo } from "./categoryInfo";

function Lines({ about, facts }: { about: string; facts: string[] }) {
  return (
    <>
      <span className="block">{about}</span>
      {facts.map((f) => (
        <span key={f} className="mt-1 block text-mist">
          {f}
        </span>
      ))}
    </>
  );
}

/** The ⓘ beside a part of the sheet's title (Skills, Backgrounds…); nothing for a part with no copy. */
export function PartInfo({ part, catalogue, rules }: { part: string; catalogue: CatalogueOut | undefined; rules?: string | null }) {
  const info = partInfo(part, catalogue);
  if (!info) return null;
  return (
    <InfoButton label={`About ${part}`}>
      <Lines {...info} />
      {/* Every one of them in the rules browser, as the character's troupe plays them. */}
      {rules && (
        <Link to={rules} className="mt-1 block text-gold underline hover:text-parchment">
          See all {part.toLowerCase()} in the rules
        </Link>
      )}
    </InfoButton>
  );
}

/** The ⓘ beside a category's heading within a part (Merits, Flaws); nothing for one with no copy. */
export function CategoryInfo({ category, name, catalogue }: { category: string; name: string; catalogue: CatalogueOut | undefined }) {
  const info = categoryInfo(category, catalogue);
  if (!info) return null;
  return (
    <InfoButton label={`About ${name}`}>
      <Lines {...info} />
    </InfoButton>
  );
}

/** A clan's in-clan disciplines as they are for the character, and the merit that sets them, if one does. */
export type InClanAbout = { in_clan?: string[] | null; in_clan_from?: string | null; in_clan_page?: string | null };

/**
 * "In-clan disciplines: Daimoinon, Potence, Presence." and, where a merit sets them in
 * place of the clan's, which merit and its page: "(Infernal Acolyte, Vol. 2 Issue 1, p. 46)".
 */
export function inClanLine(about: InClanAbout | undefined): string | null {
  if (!about?.in_clan?.length) return null;
  const page = pageLabel(about.in_clan_page);
  const from = about.in_clan_from ? ` (${[about.in_clan_from, page].filter(Boolean).join(", ")})` : "";
  return `In-clan disciplines: ${about.in_clan.join(", ")}${from}.`;
}

/**
 * The ⓘ beside a choice in the page title (clan, archetype…): what the choice
 * is, then the rules' description of the choice, its in-clan disciplines, a clan's
 * weakness as the character's troupe plays it (#1127), the player's note and the book
 * page, where it has them. Nothing when there is nothing to say. The sheet editor's
 * title and the Play View's subheader both use it.
 */
export function ChoiceInfo({
  choice,
  shown,
  about,
}: {
  choice: { category: string; category_name: string; note: string };
  shown: string;
  /** The rules' entry for the choice. */
  about: (InClanAbout & { description?: string | null; page_reference?: string | null } & Weakened) | undefined;
}) {
  const named = useClanName();
  const what = choiceInfo(choice.category);
  const inClan = inClanLine(about);
  const page = pageLabel(about?.page_reference) && <PageRef page={about?.page_reference} />;
  const weakness = choice.category === "clan" && hasWeakness(about) && <ClanWeakness trait={about} />;
  const lines: ReactNode[] = [named(about?.description), inClan, weakness, choice.note, page].filter(Boolean);
  if (!what && lines.length === 0) return null;
  return (
    <InfoButton label={`About ${shown}`} className="ml-1">
      <span className="block text-gold">{choice.category_name}</span>
      {what && <span className="mt-1 block">{what}</span>}
      {lines.map((line, i) => (
        <span key={i} className="mt-1 block text-mist">
          {line}
        </span>
      ))}
    </InfoButton>
  );
}
