import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { samePoint, WITHIN, type Reach } from "./borders";
import type { ImageOverlay } from "./ImageMap";
import { onPicture, type Editing, type Point } from "./mapEdit";
import { PinMark } from "./mapParts";

// A handle's mark and its target, in screen pixels at any zoom: the target is 44 px across.
const DOT = 7;
const TARGET = 22;
// A finger moves a little in a tap: past this many screen pixels it is a drag.
const SLOP = 6;
// How far an arrow key moves a handle, in screen pixels.
const NUDGE = 10;
// The ring round a point that has snapped to a border (#1624), in screen pixels.
const RING = 14;

/**
 * The staff's tools on a picture map (#1522), drawn over its places in the picture's
 * pixels (ImageMap's `overlay`): while drawing or placing a pin, a layer over the whole
 * picture takes each tap; the shape being drawn, with its points; and the chosen area's
 * points, each a handle to drag. Pins are dragged as players' are (pinDrag.ts, #1523). Pressing a handle drags it rather than
 * the map (`data-map-drag`); a drag anywhere else still pans.
 */
export function ImageMapTools({ o, editing }: { o: ImageOverlay; editing: Editing }) {
  const { w, h, px } = o;
  const { tool, area } = editing;
  const xy = ([x, y]: Point) => [x * w, y * h] as const;
  // A drag in screen pixels, to the picture: kept on it.
  const to = (clientX: number, clientY: number) => {
    const p = o.at(clientX, clientY);
    return p ? onPicture(p) : null;
  };
  const nudged = ([x, y]: Point, dx: number, dy: number): Point => onPicture([x + (dx * px) / w, y + (dy * px) / h]);
  const placing = tool.kind === "draw" || tool.kind === "pin";
  // How near a point snaps to a border (#1624), by what is moving it.
  const reach = (by: keyof typeof WITHIN): Reach => ({ on: ([x, y]) => [(x * w) / px, (y * h) / px], within: WITHIN[by] });
  const finger = useRef(false);
  const ringed = (p: Point) => !!editing.snapped && samePoint(p, editing.snapped);
  const draft = tool.kind === "draw" || tool.kind === "drawn" ? tool.points : null;

  return (
    <g>
      {placing && (
        <rect
          data-testid="map-taps"
          width={w}
          height={h}
          fill="transparent"
          className="cursor-crosshair"
          onPointerDown={(e) => (finger.current = e.pointerType === "touch")}
          onClick={(e) => {
            e.stopPropagation();
            const p = to(e.clientX, e.clientY);
            if (p) editing.tap(p, reach(finger.current ? "finger" : "mouse"));
          }}
        />
      )}
      {draft && draft.length > 0 && (
        <>
          <polyline
            points={[...draft, ...(tool.kind === "drawn" ? [draft[0]!] : [])].map((p) => xy(p).join(",")).join(" ")}
            fill={tool.kind === "drawn" ? "var(--color-gold)" : "none"}
            fillOpacity={0.15}
            stroke="var(--color-gold)"
            strokeWidth={2}
            strokeDasharray="6 4"
            vectorEffect="non-scaling-stroke"
            className="pointer-events-none"
          />
          {draft.map((p, i) => {
            const closes = i === 0 && tool.kind === "draw" && draft.length >= 3;
            return (
              <Handle
                key={i}
                at={xy(p)}
                px={px}
                strong={closes}
                label={closes ? "Finish the shape at its first point" : `Point ${i + 1} of the new shape`}
                onTap={() => editing.tapDraft(i)}
                snapped={ringed(p)}
                onDrag={(x, y, _done, by) => {
                  const q = to(x, y);
                  if (q) editing.dragDraft(i, q, reach(by));
                }}
                onNudge={(dx, dy) => editing.dragDraft(i, nudged(p, dx, dy), reach("key"))}
              />
            );
          })}
        </>
      )}
      {tool.kind === "pin" && tool.at && <PinMark layer="labels" x={tool.at[0] * w} y={tool.at[1] * h} r={8 * px} chosen />}
      {tool.kind === "look" &&
        area?.points.map((p, i) => (
          <Handle
            key={`${area.id}-${i}`}
            at={xy(p)}
            px={px}
            chosen={area.vertex === i}
            label={`Point ${i + 1} of ${area.name || "the area"}`}
            onTap={() => editing.tapPoint(i)}
            snapped={ringed(p)}
            onDrag={(x, y, done, by) => {
              const q = to(x, y);
              if (q) editing.dragPoint(i, q, done, reach(by));
            }}
            onNudge={(dx, dy) => editing.dragPoint(i, nudged(p, dx, dy), true, reach("key"))}
          />
        ))}
    </g>
  );
}

/**
 * A point to drag, 44 px across to tap. A press that moves past a few pixels drags it,
 * and `onDrag` hears it move and, `done`, let go; one that doesn't is a tap. From the
 * keyboard, Enter taps it and the arrow keys move it.
 */
function Handle({
  at: [x, y],
  px,
  label,
  strong = false,
  chosen = false,
  snapped,
  onTap,
  onDrag,
  onNudge,
}: {
  at: readonly [number, number];
  px: number;
  label: string;
  /** The point that finishes the shape: drawn larger. */
  strong?: boolean;
  chosen?: boolean;
  /** It has snapped to a border: ringed. */
  snapped: boolean;
  onTap?: () => void;
  onDrag: (clientX: number, clientY: number, done: boolean, by: "finger" | "mouse") => void;
  onNudge: (dx: number, dy: number) => void;
}) {
  const press = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const down = (e: PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
  };
  const by = (e: PointerEvent) => (e.pointerType === "touch" ? "finger" : "mouse");
  const move = (e: PointerEvent) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < SLOP) return;
    p.moved = true;
    onDrag(e.clientX, e.clientY, false, by(e));
  };
  const up = (e: PointerEvent) => {
    const p = press.current;
    press.current = null;
    if (!p || p.id !== e.pointerId) return;
    if (p.moved) onDrag(e.clientX, e.clientY, true, by(e));
    else onTap?.();
  };
  const keys = (e: KeyboardEvent) => {
    const step: Record<string, [number, number]> = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] };
    if (step[e.key]) {
      e.preventDefault();
      onNudge(...step[e.key]!);
    } else if ((e.key === "Enter" || e.key === " ") && onTap) {
      e.preventDefault();
      onTap();
    }
  };
  const r = (strong ? 10 : DOT) * px;
  return (
    <g
      data-map-drag
      data-snapped={snapped || undefined}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-pressed={onTap ? chosen : undefined}
      className="cursor-move focus:outline-none [&:focus-visible>circle:last-child]:stroke-parchment"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => (press.current = null)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={keys}
    >
      <circle cx={x} cy={y} r={TARGET * px} fill="transparent" />
      {snapped && <circle cx={x} cy={y} r={RING * px} fill="none" stroke="var(--color-gold)" strokeWidth={3} vectorEffect="non-scaling-stroke" />}
      <circle
        cx={x}
        cy={y}
        r={r}
        fill={chosen || strong ? "var(--color-gold)" : "var(--color-parchment)"}
        stroke="var(--color-night)"
        strokeWidth={chosen ? 3 : 1.5}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
}
