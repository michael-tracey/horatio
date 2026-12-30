"""How what a troupe has written or listed for itself is shared
(horatio.troupe_settings_share): downtime keywords, house merits and flaws, written
rules, changes to book traits, teachers, specialisations, fill tables and news agencies,
each applied as its editor in Setting up applies it."""

import uuid
from collections.abc import Mapping
from typing import Any, cast

from fastapi import HTTPException
from sqlalchemy import select

from horatio import (
    book_traits,
    downtimes,
    house_traits,
    keywords,
    posts,
    responses,
    specializations,
    teaching,
    written_rules,
)
from horatio.models import (
    HouseTrait,
    NewsAgency,
    RandomTable,
    TeacherRule,
    TroupeSpecialization,
    User,
    WrittenRule,
)
from horatio.rules.teachers import TeacherRuleData
from horatio.settings_share_document import (
    BookTraitItem,
    FillTableItem,
    HouseTraitItem,
    KeywordItem,
    NewsAgencyItem,
    SpecialisationItem,
    TeacherRuleItem,
    TraitLinkItem,
    WrittenRuleItem,
)
from horatio.settings_share_kinds import Editable, Kind, Target, for_splat, unprocessable


def keyword_item(keyword: keywords.Keyword) -> KeywordItem:
    return KeywordItem(
        key=keyword.key,
        name=keyword.name,
        explanation=keyword.explanation,
        fields=list(keyword.fields),
        action_kinds=list(keyword.action_kinds),
        computers_only=keyword.computers_only,
        science=keyword.science,
        cost=keyword.cost,
        required_for=list(keyword.required_for),
        step=keyword.step,
    )


class KeywordKind(Kind[KeywordItem]):
    editable = (Editable("name", "Name"), Editable("explanation", "Explanation"))

    def export(self, target: Target) -> list[KeywordItem]:
        # Only a troupe that has changed them; then only those it changed or added.
        if not keywords.rows(target.db, target.troupe.id):
            return []
        found: list[KeywordItem] = []
        for keyword in keywords.troupe_keywords(target.db, target.troupe.id):
            if keyword.retired:
                continue
            item = keyword_item(keyword)
            default = keywords.DEFAULT_BY_KEY.get(keyword.key)
            if default is None or keyword_item(default).model_dump() != item.model_dump():
                found.append(item)
        return found

    def label(self, target: Target, item: KeywordItem) -> str:
        return item.name

    def current(self, target: Target, item: KeywordItem) -> KeywordItem | None:
        found = keywords.by_key(keywords.troupe_keywords(target.db, target.troupe.id)).get(item.key)
        return keyword_item(found) if found is not None else None

    def problem(self, target: Target, item: KeywordItem) -> str | None:
        if item.key not in keywords.DEFAULT_KEYS and not item.key.startswith("own_"):
            return "Not one of Horatio's keywords, nor a troupe's own."
        return None

    def apply(
        self, target: Target, user: User, item: KeywordItem, current: KeywordItem | None
    ) -> None:
        change = keywords.Change(
            name=item.name,
            explanation=item.explanation,
            fields=list(item.fields),
            action_kinds=list(item.action_kinds),
            computers_only=item.computers_only,
            science=item.science,
            cost=item.cost,
            required_for=list(item.required_for),
            step=item.step,
        )
        kinds = downtimes.troupe_action_kinds(target.db, target.troupe)
        if current is None:
            keywords.add(target.db, user, target.troupe, change, kinds, key=item.key)
        else:
            # The troupe's first change writes Horatio's list for it first.
            keywords.change(target.db, user, target.troupe, item.key, change, kinds)


def house_trait_item(row: HouseTrait) -> HouseTraitItem:
    return HouseTraitItem(
        splat=row.splat,
        category=cast(Any, row.category),
        name=row.name,
        points=row.points,
        kind=cast(Any, row.kind),
        availability=cast(Any, row.availability),
        creation_only=row.creation_only,
        description=row.description,
        requirement=row.requirement,
        effects=row.effects,
    )


class HouseTraitKind(Kind[HouseTraitItem]):
    editable = (
        Editable("name", "Name"),
        Editable("description", "Description", multiline=True),
        Editable("requirement", "Requirement"),
    )

    def rows(self, target: Target) -> list[HouseTrait]:
        return list(
            target.db.scalars(
                select(HouseTrait)
                .where(HouseTrait.troupe_id == target.troupe.id)
                .order_by(HouseTrait.splat, HouseTrait.category, HouseTrait.name)
            )
        )

    def export(self, target: Target) -> list[HouseTraitItem]:
        return [house_trait_item(r) for r in self.rows(target) if r.archived_at is None]

    def label(self, target: Target, item: HouseTraitItem) -> str:
        return for_splat(f"★ {item.name} ({house_traits.noun(item.category)})", item.splat)

    def row(self, target: Target, item: HouseTraitItem) -> HouseTrait | None:
        return next(
            (
                r
                for r in self.rows(target)
                if (r.splat, r.category, r.name.lower())
                == (item.splat, item.category, item.name.strip().lower())
            ),
            None,
        )

    def current(self, target: Target, item: HouseTraitItem) -> HouseTraitItem | None:
        row = self.row(target, item)
        return house_trait_item(row) if row is not None else None

    def problem(self, target: Target, item: HouseTraitItem) -> str | None:
        problem = target.splat_problem(item.splat)
        if problem:
            return problem
        other = next(
            (
                r
                for r in self.rows(target)
                if r.splat == item.splat
                and r.category != item.category
                and r.name.lower() == item.name.strip().lower()
            ),
            None,
        )
        if other is not None:
            noun = house_traits.noun(other.category)
            return f"This troupe already has a {noun} called {other.name}."
        return None

    def apply(
        self, target: Target, user: User, item: HouseTraitItem, current: HouseTraitItem | None
    ) -> None:
        spec = house_traits.Spec(
            category=item.category,
            name=item.name.strip(),
            points=item.points,
            kind=item.kind,
            availability=item.availability,
            creation_only=item.creation_only,
            description=item.description.strip(),
            requirement=item.requirement.strip(),
            splat=item.splat,
            effects=tuple(item.effects),
        )
        row = self.row(target, item)
        if row is None:
            house_traits.create(target.db, user, target.troupe, spec)
        else:
            house_traits.change(target.db, user, target.troupe, row, spec)


class WrittenRuleKind(Kind[WrittenRuleItem]):
    editable = (
        Editable("section", "Section"),
        Editable("title", "Title"),
        Editable("body", "The rule", multiline=True),
    )

    def export(self, target: Target) -> list[WrittenRuleItem]:
        found = written_rules.listed(target.db, target.troupe.id)
        traits = written_rules.linked_traits(target.db, found)
        return [self.item(r, traits) for r in found]

    def item(
        self, rule: WrittenRule, traits: Mapping[uuid.UUID, written_rules.LinkedTrait]
    ) -> WrittenRuleItem:
        trait = traits.get(rule.trait_definition_id) if rule.trait_definition_id else None
        return WrittenRuleItem(
            section=rule.section,
            title=rule.title,
            body=rule.body,
            trait=TraitLinkItem(splat=trait.splat, category=trait.category, name=trait.name)
            if trait
            else None,
            page=rule.page,
        )

    def row(self, target: Target, item: WrittenRuleItem) -> WrittenRule | None:
        return next(
            (
                r
                for r in written_rules.listed(target.db, target.troupe.id)
                if (r.section, r.title) == (item.section.strip(), item.title.strip())
            ),
            None,
        )

    def label(self, target: Target, item: WrittenRuleItem) -> str:
        return f"{item.section}: {item.title}" if item.section else item.title

    def current(self, target: Target, item: WrittenRuleItem) -> WrittenRuleItem | None:
        row = self.row(target, item)
        if row is None:
            return None
        return self.item(row, written_rules.linked_traits(target.db, [row]))

    def problem(self, target: Target, item: WrittenRuleItem) -> str | None:
        if item.trait is None:
            return None
        return target.trait_problem(item.trait.splat, item.trait.category, item.trait.name)

    def apply(
        self, target: Target, user: User, item: WrittenRuleItem, current: WrittenRuleItem | None
    ) -> None:
        trait = None
        if item.trait is not None:
            found = written_rules.find_trait(
                target.db, target.troupe.id, item.trait.splat, item.trait.category, item.trait.name
            )
            if found is None:
                raise unprocessable(f"There is no {item.trait.category} trait {item.trait.name!r}.")
            trait = found.id
        words = written_rules.Words(
            section=item.section.strip(),
            title=item.title.strip(),
            body=item.body,
            trait_definition_id=trait,
            page=(item.page or "").strip() or None,
        )
        if not words.title:
            raise unprocessable("Give it a title.")
        row = self.row(target, item)
        if row is None:
            written_rules.add(target.db, user, target.troupe, words)
        else:
            written_rules.change(target.db, user, target.troupe, row, words)


class BookTraitKind(Kind[BookTraitItem]):
    editable = (
        Editable("wording", "House wording", multiline=True),
        Editable("ban_reason", "Why it is banned"),
    )
    labels = {"wording_mode": "Wording", "kind": "Category", "ban_reason": "Why"}

    def export(self, target: Target) -> list[BookTraitItem]:
        return [
            self.item(splat, change.category, change.name, change)
            for splat, change in book_traits.changes(target.db, target.troupe)
        ]

    def item(self, splat: str, category: str, name: str, change: Any) -> BookTraitItem:
        return BookTraitItem(
            splat=splat,
            category=category,
            name=name,
            banned=change.banned,
            ban_reason=change.ban_reason,
            wording=change.wording,
            wording_mode=change.wording_mode,
            kind=change.kind,
        )

    def label(self, target: Target, item: BookTraitItem) -> str:
        return for_splat(item.name, item.splat)

    def current(self, target: Target, item: BookTraitItem) -> BookTraitItem | None:
        if target.splat_problem(item.splat):
            return None
        found = target.rules(item.splat).trait_changes.get((item.category, item.name))
        return self.item(item.splat, item.category, item.name, found) if found else None

    def problem(self, target: Target, item: BookTraitItem) -> str | None:
        problem = target.splat_problem(item.splat)
        if problem:
            return problem
        try:
            book_traits.book_definition(target.db, item.splat, item.category, item.name)
        except HTTPException:
            return f"{item.name} isn't in this troupe's rule set."
        return None

    def apply(
        self, target: Target, user: User, item: BookTraitItem, current: BookTraitItem | None
    ) -> None:
        db, troupe = target.db, target.troupe
        definition = book_traits.book_definition(db, item.splat, item.category, item.name)
        book_traits.set_ban(
            db,
            user,
            troupe,
            item.splat,
            definition,
            item.category,
            banned=item.banned,
            reason=item.ban_reason,
        )
        book_traits.set_wording(
            db,
            user,
            troupe,
            item.splat,
            definition,
            item.category,
            wording=item.wording,
            mode=item.wording_mode,
        )
        now = book_traits.change_of(db, troupe, item.splat, item.category, item.name)
        if now.kind != item.kind:
            book_traits.set_kind(
                db, user, troupe, item.splat, definition, item.category, kind=item.kind
            )


def teacher_item(row: TeacherRule) -> TeacherRuleItem:
    data = teaching.rule_data(row)
    return TeacherRuleItem(
        splat=data.splat,
        category=data.category,
        names=list(data.names),
        name_prefix=data.name_prefix,
        condition=dict(data.condition) if data.condition else None,
        always=data.always,
        holds=data.holds,
        rating=data.rating,
        actions=data.actions,
        willpower=data.willpower,
        games=data.games,
        months=data.months,
    )


class TeacherRuleKind(Kind[TeacherRuleItem]):
    def export(self, target: Target) -> list[TeacherRuleItem]:
        return [teacher_item(r) for r in teaching.rule_rows(target.db, target.troupe.id)]

    def label(self, target: Target, item: TeacherRuleItem) -> str:
        what = ", ".join(item.names) or (
            f"{item.name_prefix}…"
            if item.name_prefix
            else target.category_name(item.splat, item.category)
        )
        return for_splat(f"Teachers for {what}", item.splat)

    def current(self, target: Target, item: TeacherRuleItem) -> TeacherRuleItem | None:
        mine = item.model_dump()
        return next((t for t in self.export(target) if t.model_dump() == mine), None)

    def problem(self, target: Target, item: TeacherRuleItem) -> str | None:
        problem = target.trait_problem(item.splat, item.category, None)
        if problem is None:
            missing = [n for n in item.names if not target.has_trait(item.splat, item.category, n)]
            if missing:
                return f"{missing[0]} isn't in this troupe's rule set."
        return problem

    def apply(
        self, target: Target, user: User, item: TeacherRuleItem, current: TeacherRuleItem | None
    ) -> None:
        teaching.create(
            target.db,
            user,
            target.troupe,
            TeacherRuleData(
                splat=item.splat,
                category=item.category,
                names=tuple(dict.fromkeys(n for n in item.names if n)),
                name_prefix=item.name_prefix or None,
                condition=item.condition or None,
                always=item.always,
                holds=item.holds,
                rating=item.rating if item.holds == "rating" else None,
                actions=item.actions,
                willpower=item.willpower,
                games=item.games if item.willpower else 0,
                months=item.months if item.willpower else 0,
            ),
        )


class SpecialisationKind(Kind[SpecialisationItem]):
    def export(self, target: Target) -> list[SpecialisationItem]:
        return [
            SpecialisationItem(category=category, name=name)
            for category, names in sorted(
                specializations.troupe_options(target.db, target.troupe.id).items()
            )
            for name in names
        ]

    def label(self, target: Target, item: SpecialisationItem) -> str:
        return f"{target.category_name('vampire', item.category)}: {item.name}"

    def current(self, target: Target, item: SpecialisationItem) -> SpecialisationItem | None:
        found = target.db.scalar(
            select(TroupeSpecialization).where(
                TroupeSpecialization.troupe_id == target.troupe.id,
                TroupeSpecialization.category_key == item.category,
                TroupeSpecialization.name == item.name.strip(),
            )
        )
        return item if found is not None else None

    def problem(self, target: Target, item: SpecialisationItem) -> str | None:
        category = target.rules("vampire").rule_set.categories.get(item.category)
        if category is None or not category.specializes:
            return "Not a kind of specialisation in this troupe's rule set."
        return None

    def apply(
        self,
        target: Target,
        user: User,
        item: SpecialisationItem,
        current: SpecialisationItem | None,
    ) -> None:
        listed = specializations.troupe_options(target.db, target.troupe.id).get(item.category, [])
        specializations.set_troupe_options(
            target.db, user, target.troupe, item.category, [*listed, item.name]
        )


class FillTableKind(Kind[FillTableItem]):
    editable = (Editable("entries", "Entries, one per line", multiline=True, lines=True),)

    def export(self, target: Target) -> list[FillTableItem]:
        return [
            FillTableItem(name=t.name, entries=t.entries)
            for t in target.db.scalars(
                select(RandomTable)
                .where(RandomTable.troupe_id == target.troupe.id)
                .order_by(RandomTable.name)
            )
        ]

    def label(self, target: Target, item: FillTableItem) -> str:
        return item.name

    def current(self, target: Target, item: FillTableItem) -> FillTableItem | None:
        return next((t for t in self.export(target) if t.name == item.name.strip()), None)

    def apply(
        self, target: Target, user: User, item: FillTableItem, current: FillTableItem | None
    ) -> None:
        responses.save_table(target.db, target.troupe.id, item.name.strip(), item.entries)

    def same(self, item: FillTableItem, current: FillTableItem | None) -> bool:
        tidy = [e.strip() for e in item.entries if e.strip()]
        return current is not None and current.entries == tidy


class NewsAgencyKind(Kind[NewsAgencyItem]):
    editable = (Editable("name", "Name"), Editable("description", "Description", multiline=True))

    def rows(self, target: Target) -> list[NewsAgency]:
        return list(
            target.db.scalars(
                select(NewsAgency)
                .where(NewsAgency.troupe_id == target.troupe.id)
                .order_by(NewsAgency.name)
            )
        )

    def export(self, target: Target) -> list[NewsAgencyItem]:
        return [
            NewsAgencyItem(name=a.name, description=a.description, colour=a.colour)
            for a in self.rows(target)
            if a.retired_at is None
        ]

    def label(self, target: Target, item: NewsAgencyItem) -> str:
        return item.name

    def row(self, target: Target, item: NewsAgencyItem) -> NewsAgency | None:
        return next((a for a in self.rows(target) if a.name == item.name.strip()), None)

    def current(self, target: Target, item: NewsAgencyItem) -> NewsAgencyItem | None:
        row = self.row(target, item)
        if row is None:
            return None
        return NewsAgencyItem(name=row.name, description=row.description, colour=row.colour)

    def apply(
        self, target: Target, user: User, item: NewsAgencyItem, current: NewsAgencyItem | None
    ) -> None:
        posts.keep_agency(
            target.db,
            user,
            target.troupe,
            self.row(target, item),
            item.name,
            item.description,
            item.colour,
        )
