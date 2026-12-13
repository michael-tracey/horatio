import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Copies, choicesLeft, shortText, type Copy } from "./Copies";

afterEach(cleanup);

const SKILLS = ["Melee", "Occult", "Stealth", "Crafts"];
const TWO: Copy[] = [
  { key: "a", detail: "Occult" },
  { key: "b", detail: "Melee" },
];

function aptitude(over: Partial<Parameters<typeof Copies>[0]> = {}) {
  const onAdd = vi.fn();
  const onRemove = vi.fn();
  render(
    <Copies
      name="Skill Aptitude"
      points={2}
      copies={TWO}
      choices={SKILLS}
      fields={new Set(["Crafts"])}
      asks="Which skill?"
      left={3}
      onAdd={onAdd}
      onRemove={onRemove}
      {...over}
    />,
  );
  return { onAdd, onRemove };
}

const another = () => screen.getByRole("group", { name: "Add another Skill Aptitude" });

describe("Copies (#1452)", () => {
  it("shows each copy on its own line, with the count beside the name", () => {
    aptitude();

    expect(screen.getByText("×2")).toBeTruthy();
    const lines = within(screen.getByRole("list", { name: "Skill Aptitude taken" })).getAllByRole("listitem");
    expect(lines.map((l) => l.textContent)).toEqual(["Skill Aptitude: OccultRemove", "Skill Aptitude: MeleeRemove"]);
    // No one switch for them all.
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("adds a copy for the choice made", () => {
    const { onAdd } = aptitude();
    const add = within(another()).getByRole("button", { name: "Add · 2 points" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Another Skill Aptitude: Which skill?"), { target: { value: "Stealth" } });
    expect(add.disabled).toBe(false);
    fireEvent.click(add);

    expect(onAdd).toHaveBeenCalledWith("Stealth");
  });

  it("leaves out the choices another copy already has", () => {
    aptitude();

    const options = within(screen.getByLabelText("Another Skill Aptitude: Which skill?")).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Which skill?", "Stealth", "Crafts"]);
    expect(choicesLeft(SKILLS, TWO)).toEqual(["Stealth", "Crafts"]);
  });

  it("can't add another when the budget is short, saying what it needs", () => {
    aptitude({ left: 1 });

    fireEvent.change(screen.getByLabelText("Another Skill Aptitude: Which skill?"), { target: { value: "Stealth" } });
    expect((within(another()).getByRole("button", { name: "Add · 2 points" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Needs 2 points; 1 left.")).toBeTruthy();
  });

  it("goes past the budget where it may (flaws)", () => {
    expect(shortText(2, null)).toBeNull();
    expect(shortText(1, 0)).toBe("Needs 1 point; 0 left.");
  });

  it("shows the rules' refusal of another, and adds none", () => {
    aptitude({ refused: "Skill Aptitude is not for this character." });

    fireEvent.change(screen.getByLabelText("Another Skill Aptitude: Which skill?"), { target: { value: "Stealth" } });
    expect((within(another()).getByRole("button", { name: "Add · 2 points" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Skill Aptitude is not for this character.")).toBeTruthy();
  });

  it("removes one copy, by itself", () => {
    const { onRemove } = aptitude();

    fireEvent.click(screen.getByRole("button", { name: "Remove Skill Aptitude: Melee" }));

    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith(TWO[1]);
  });

  it("asks for a detail typed in where there are no choices, refusing one a copy has", () => {
    const onAdd = vi.fn();
    render(
      <Copies
        name="Derangement"
        points={2}
        copies={[{ key: "Derangement", detail: "Phobia: water" }]}
        fields={new Set()}
        asks="Which derangement?"
        left={null}
        onAdd={onAdd}
        onRemove={vi.fn()}
      />,
    );
    const box = screen.getByLabelText("Another Derangement: Which derangement?");
    const add = screen.getByRole("button", { name: "Add · 2 points" }) as HTMLButtonElement;

    fireEvent.change(box, { target: { value: "phobia: water" } });
    expect(add.disabled).toBe(true);
    expect(screen.getByText("Picked already for that; give this one another.")).toBeTruthy();

    fireEvent.change(box, { target: { value: "Paranoia " } });
    fireEvent.click(add);
    expect(onAdd).toHaveBeenCalledWith("Paranoia");
    // One copy: no count.
    expect(screen.queryByText("×1")).toBeNull();
  });
});
