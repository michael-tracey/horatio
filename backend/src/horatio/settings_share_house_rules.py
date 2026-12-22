"""How a troupe's house rules are shared (horatio.troupe_settings_share): checks, its own
checks, costs, starting points and traits, and downtime action kinds and allowances,
each applied as its editor in Setting up applies it."""

import uuid
from collections.abc import Sequence
from typing import Any, cast

from sqlalchemy import select

from horatio import house_checks
from horatio.models import HouseCheck, User
from horatio.rules import conditions
from horatio.rules.house_checks import HouseCheckData, is_house_check
from horatio.rules.model import (
    ActionKindData,
    AllowanceRuleData,
    CostRuleData,
    CreationRuleData,
    StartingTraitData,
)
from horatio.rules.splats import SPLATS
from horatio.rules.store import (
    TiedHouseRule,
    add_house_action_kind,
    add_house_allowance_rule,
    add_house_rule,
    change_house_action_kind,
    change_house_allowance_rule,
    change_house_rule,
    check_house_creation_conditions,
    check_house_price,
    house_allowance_rules,
    house_cost_rules,
    same_subject,
    set_check_override,
    set_house_creation_rules,
    set_house_starting_trait,
)
from horatio.settings_share_document import (
    ActionKindItem,
    AllowanceItem,
    CheckItem,
    CostItem,
    CreationItem,
    HouseCheckItem,
    StartingRuleItem,
    StartingTraitItem,
)
from horatio.settings_share_kinds import Editable, Kind, Target, for_splat, unprocessable


def known_checks(target: Target) -> dict[str, str]:
    """The rule set's checks the troupe can play differently: key -> what it says."""
    found: dict[str, str] = {}
    for splat in target.splats:
        for check in target.rules(splat).rule_set.checks:
            if not is_house_check(check.key):
                found.setdefault(
                    check.key, check.message or check.name or check.name_prefix or check.key
                )
    return found


class CheckKind(Kind[CheckItem]):
    labels = {"strength": "Setting"}

    def export(self, target: Target) -> list[CheckItem]:
        return [
            CheckItem(check=key, strength=cast(Any, strength))
            for key, strength in sorted(target.rules("vampire").check_overrides.items())
        ]

    def label(self, target: Target, item: CheckItem) -> str:
        return known_checks(target).get(item.check, item.check)

    def current(self, target: Target, item: CheckItem) -> CheckItem | None:
        strength = target.rules("vampire").check_overrides.get(item.check)
        return CheckItem(check=item.check, strength=cast(Any, strength)) if strength else None

    def problem(self, target: Target, item: CheckItem) -> str | None:
        if item.check not in known_checks(target):
            return "Not a check in this troupe's rule set."
        return None

    def apply(self, target: Target, user: User, item: CheckItem, current: CheckItem | None) -> None:
        set_check_override(target.db, target.troupe.id, item.check, item.strength)


def house_check_item(row: HouseCheck) -> HouseCheckItem:
    return HouseCheckItem(
        splat=row.splat,
        category=row.category,
        name=row.name,
        name_prefix=row.name_prefix,
        kind=row.kind,
        mode=cast(Any, row.mode),
        condition=row.condition,
        strength=cast(Any, row.strength),
        message=row.message,
        step=row.step,
    )


class HouseCheckKind(Kind[HouseCheckItem]):
    editable = (Editable("message", "Message"),)

    def rows(self, target: Target) -> list[HouseCheck]:
        return list(
            target.db.scalars(
                select(HouseCheck)
                .where(HouseCheck.troupe_id == target.troupe.id)
                .order_by(HouseCheck.created_at, HouseCheck.id)
            )
        )

    def export(self, target: Target) -> list[HouseCheckItem]:
        return [house_check_item(r) for r in self.rows(target)]

    def label(self, target: Target, item: HouseCheckItem) -> str:
        return item.message or item.name or item.name_prefix or item.category

    def current(self, target: Target, item: HouseCheckItem) -> HouseCheckItem | None:
        # Only one just like it: one that differs is another check, added beside it.
        mine = item.model_dump()
        return next((c for c in self.export(target) if c.model_dump() == mine), None)

    def problem(self, target: Target, item: HouseCheckItem) -> str | None:
        return target.trait_problem(item.splat, item.category, item.name)

    def apply(
        self, target: Target, user: User, item: HouseCheckItem, current: HouseCheckItem | None
    ) -> None:
        house_checks.create(
            target.db,
            user,
            target.troupe,
            HouseCheckData(
                splat=item.splat,
                category=item.category,
                name=item.name or None,
                name_prefix=item.name_prefix or None,
                kind=item.kind or None,
                mode=item.mode,
                condition=item.condition,
                strength=item.strength,
                message=item.message,
                step=item.step or None,
            ),
        )


def cost_item(splat: str, rule: CostRuleData) -> CostItem:
    return CostItem(
        splat=splat,
        category=rule.category,
        trait=rule.trait,
        condition=dict(rule.condition) if rule.condition else None,
        scheme=rule.scheme,
        rate=rule.rate,
        table=list(rule.table) if rule.table is not None else None,
        text=rule.text,
    )


def cost_rule(item: CostItem) -> CostRuleData:
    """A house price as the Costs editor makes one: only the amount or table its
    scheme uses."""
    return CostRuleData(
        category=item.category,
        trait=item.trait,
        condition=item.condition or None,
        scheme=item.scheme,
        rate=item.rate if item.scheme in ("per_dot", "progressive", "fixed") else None,
        table=tuple(item.table) if item.scheme == "table" and item.table is not None else None,
        text=(item.text or "").strip() or None,
        house=True,
    )


class CostKind(Kind[CostItem]):
    editable = (Editable("text", "Wording", multiline=True),)
    labels = {"text": "Wording"}

    def export(self, target: Target) -> list[CostItem]:
        return [
            cost_item(splat, rule)
            for splat in target.splats
            for _, rule in house_cost_rules(target.db, splat, target.troupe.id)
        ]

    def label(self, target: Target, item: CostItem) -> str:
        what = item.trait or target.category_name(item.splat, item.category)
        splat = SPLATS.get(item.splat)
        when = conditions.describe(item.condition, splat.fact_words) if splat else None
        return for_splat(f"{what} ({when})" if when else what, item.splat)

    def found(self, target: Target, item: CostItem) -> tuple[uuid.UUID, CostRuleData] | None:
        rule = cost_rule(item)
        return next(
            (
                (i, r)
                for i, r in house_cost_rules(target.db, item.splat, target.troupe.id)
                if same_subject(r, rule)
            ),
            None,
        )

    def current(self, target: Target, item: CostItem) -> CostItem | None:
        found = self.found(target, item)
        return cost_item(item.splat, found[1]) if found else None

    def problem(self, target: Target, item: CostItem) -> str | None:
        problem = target.trait_problem(item.splat, item.category, item.trait)
        rule_set = target.rules(item.splat).rule_set if problem is None else None
        if rule_set is None or (item.trait and (item.category, item.trait) not in rule_set.traits):
            # A house merit coming in the same import is checked as it is priced.
            return problem
        # As the Costs editor checks it: a condition some character could meet, and
        # no tie with another of the troupe's prices.
        found = self.found(target, item)
        others = [
            r
            for i, r in house_cost_rules(target.db, item.splat, target.troupe.id)
            if found is None or i != found[0]
        ]
        try:
            check_house_price(cost_rule(item), others, rule_set)
        except TiedHouseRule as error:
            return self.tie_reason(target, item.splat, error)
        except ValueError as error:
            return str(error)
        return None

    def tie_reason(self, target: Target, splat: str, error: TiedHouseRule) -> str:
        other = cost_item(splat, error.other)
        return (
            f"It ties with this troupe's price for {self.label(target, other)}: a character "
            "could meet both conditions, and neither is more specific."
        )

    def apply(self, target: Target, user: User, item: CostItem, current: CostItem | None) -> None:
        rule = cost_rule(item)
        found = self.found(target, item)
        try:
            if found is None:
                add_house_rule(target.db, target.troupe.id, item.splat, rule)
            else:
                change_house_rule(target.db, target.troupe.id, item.splat, found[0], rule)
        except TiedHouseRule as error:
            raise unprocessable(self.tie_reason(target, item.splat, error)) from error


class CreationKind(Kind[CreationItem]):
    def export(self, target: Target) -> list[CreationItem]:
        found: list[CreationItem] = []
        for splat in target.splats:
            rules = target.rules(splat)
            for category in rules.rule_set.categories:
                mine = [r for r in rules.house_creation_rules if r.category == category]
                if mine:
                    found.append(self.item(splat, category, mine))
        return found

    def item(self, splat: str, category: str, rules: Sequence[CreationRuleData]) -> CreationItem:
        return CreationItem(
            splat=splat,
            category=category,
            rules=[
                StartingRuleItem(
                    rating=r.rating,
                    picks=r.picks,
                    points=r.points,
                    restriction=r.restriction,
                    when=dict(r.when) if r.when else None,
                )
                for r in rules
            ],
        )

    def label(self, target: Target, item: CreationItem) -> str:
        return for_splat(target.category_name(item.splat, item.category), item.splat)

    def current(self, target: Target, item: CreationItem) -> CreationItem | None:
        mine = [
            r for r in target.rules(item.splat).house_creation_rules if r.category == item.category
        ]
        return self.item(item.splat, item.category, mine) if mine else None

    def problem(self, target: Target, item: CreationItem) -> str | None:
        problem = target.trait_problem(item.splat, item.category, None)
        if problem is None and not any(
            r.category == item.category for r in target.rules(item.splat).rule_set.creation_rules
        ):
            return "This troupe's rule set gives no starting points in it."
        return problem

    def apply(
        self, target: Target, user: User, item: CreationItem, current: CreationItem | None
    ) -> None:
        rules = [
            CreationRuleData(
                category=item.category,
                rating=r.rating,
                picks=r.picks,
                points=r.points,
                restriction=r.restriction or None,
                when=r.when or None,
                house=True,
            )
            for r in item.rules
        ]
        check_house_creation_conditions(rules, target.rules(item.splat).rule_set, item.category)
        set_house_creation_rules(target.db, target.troupe.id, item.splat, item.category, rules)


class StartingTraitKind(Kind[StartingTraitItem]):
    def export(self, target: Target) -> list[StartingTraitItem]:
        return [
            StartingTraitItem(splat=splat, category=t.category, name=t.name, rating=t.rating)
            for splat in target.splats
            for t in target.rules(splat).house_starting_traits
        ]

    def label(self, target: Target, item: StartingTraitItem) -> str:
        return for_splat(item.name, item.splat)

    def current(self, target: Target, item: StartingTraitItem) -> StartingTraitItem | None:
        return next(
            (
                t
                for t in self.export(target)
                if (t.splat, t.category, t.name) == (item.splat, item.category, item.name)
            ),
            None,
        )

    def problem(self, target: Target, item: StartingTraitItem) -> str | None:
        return target.trait_problem(item.splat, item.category, item.name)

    def apply(
        self,
        target: Target,
        user: User,
        item: StartingTraitItem,
        current: StartingTraitItem | None,
    ) -> None:
        set_house_starting_trait(
            target.db,
            target.troupe.id,
            item.splat,
            StartingTraitData(
                category=item.category, name=item.name, rating=item.rating, house=True
            ),
        )


class ActionKindKind(Kind[ActionKindItem]):
    def export(self, target: Target) -> list[ActionKindItem]:
        return [
            ActionKindItem(
                splat=splat,
                key=k.key,
                name=k.name,
                fields=[dict(f) for f in k.fields],
                actions=[dict(a) for a in k.actions],
            )
            for splat in target.splats
            for k in target.rules(splat).house_action_kinds
        ]

    def label(self, target: Target, item: ActionKindItem) -> str:
        return for_splat(item.name, item.splat)

    def current(self, target: Target, item: ActionKindItem) -> ActionKindItem | None:
        return next(
            (k for k in self.export(target) if (k.splat, k.key) == (item.splat, item.key)), None
        )

    def problem(self, target: Target, item: ActionKindItem) -> str | None:
        return target.splat_problem(item.splat)

    def apply(
        self, target: Target, user: User, item: ActionKindItem, current: ActionKindItem | None
    ) -> None:
        kind = ActionKindData(
            key=item.key, name=item.name, fields=tuple(item.fields), actions=tuple(item.actions)
        )
        if current is None:
            add_house_action_kind(target.db, target.troupe.id, item.splat, kind)
        else:
            change_house_action_kind(target.db, target.troupe.id, item.splat, kind)


def allowance_item(splat: str, rule: AllowanceRuleData) -> AllowanceItem:
    return AllowanceItem(
        splat=splat,
        action_kind=rule.action_kind,
        category=rule.category,
        trait=rule.trait,
        min_rating=rule.min_rating,
        scheme=rule.scheme,
        amount=rule.amount,
        note=rule.note,
        detail_ratings=list(rule.detail_ratings),
    )


class AllowanceKind(Kind[AllowanceItem]):
    editable = (Editable("note", "Note", multiline=True),)
    labels = {"min_rating": "Least rating"}

    def export(self, target: Target) -> list[AllowanceItem]:
        return [
            allowance_item(splat, rule)
            for splat in target.splats
            for _, rule in house_allowance_rules(target.db, splat, target.troupe.id)
        ]

    def data(self, item: AllowanceItem) -> AllowanceRuleData:
        return AllowanceRuleData(
            action_kind=item.action_kind,
            scheme=item.scheme,
            amount=item.amount,
            category=item.category or None,
            trait=item.trait or None,
            min_rating=item.min_rating,
            house=True,
            note=item.note.strip(),
            detail_ratings=tuple(item.detail_ratings),
        )

    def found(
        self, target: Target, item: AllowanceItem
    ) -> tuple[uuid.UUID, AllowanceRuleData] | None:
        # The troupe has one rule for each action kind and trait, as the editor allows.
        key = self.data(item).key
        return next(
            (
                (i, r)
                for i, r in house_allowance_rules(target.db, item.splat, target.troupe.id)
                if r.key == key
            ),
            None,
        )

    def label(self, target: Target, item: AllowanceItem) -> str:
        kinds = (
            target.rules(item.splat).action_kinds() if not target.splat_problem(item.splat) else {}
        )
        kind = kinds[item.action_kind].name if item.action_kind in kinds else item.action_kind
        return for_splat(f"{item.trait or 'Everyone'}: {kind}", item.splat)

    def current(self, target: Target, item: AllowanceItem) -> AllowanceItem | None:
        found = self.found(target, item)
        return allowance_item(item.splat, found[1]) if found else None

    def problem(self, target: Target, item: AllowanceItem) -> str | None:
        problem = target.splat_problem(item.splat)
        if problem is None and item.category is not None:
            problem = target.trait_problem(item.splat, item.category, item.trait)
        return problem

    def apply(
        self, target: Target, user: User, item: AllowanceItem, current: AllowanceItem | None
    ) -> None:
        found = self.found(target, item)
        if found is None:
            add_house_allowance_rule(target.db, target.troupe.id, item.splat, self.data(item))
        else:
            change_house_allowance_rule(target.db, target.troupe.id, found[0], self.data(item))
