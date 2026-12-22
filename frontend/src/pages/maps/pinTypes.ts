import type { MapPinOut } from "../../api/types";

/*
 * The types of pin (#1608; CONTEXT.md: Pin Type): what kind of place a pin stands for,
 * by an icon in its mark and in words. The list is horatio.pin_types', in its order.
 * The icons are Horatio's own, drawn as components/Icon.tsx's are: one path each, stroked,
 * on a 24 by 24 grid. They have few lines, so they can be told apart at 15 px on a phone.
 */

export type PinType = NonNullable<MapPinOut["pin_type"]>;

export const PIN_TYPES: Record<PinType, { label: string; icon: string }> = {
  bar: { label: "Bar or club", icon: "M4 4h16l-8 9zM12 13v7M7 20h10" },
  restaurant: { label: "Restaurant", icon: "M7 3v18M3.5 3v5a3.5 3.5 0 0 0 7 0V3M17 21V3c-3 2-4 6-3.5 11H17" },
  shop: { label: "Shop", icon: "M5 8h14l1.5 13h-17zM8.5 11V7a3.5 3.5 0 0 1 7 0v4" },
  office: { label: "Office", icon: "M5 21V3h14v18zM9.5 8h5M9.5 12h5M9.5 16h5" },
  hotel: { label: "Hotel", icon: "M3 4v16M3 16h18M21 20v-7a3 3 0 0 0-3-3h-7v6M7 11h.01" },
  house: { label: "House", icon: "M2.5 12L12 3l9.5 9M5.5 9.5V21h13V9.5M12 21v-6" },
  church: { label: "Church", icon: "M12 2v9M8.5 5.5h7M4 21v-5l8-5 8 5v5zM12 21v-4" },
  graveyard: { label: "Graveyard", icon: "M6 21V9a6 6 0 0 1 12 0v12M2.5 21h19M12 8v8M9 11h6" },
  hospital: { label: "Hospital", icon: "M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" },
  police: { label: "Police", icon: "M12 2l8.5 3v7c0 5-3.5 8-8.5 10-5-2-8.5-5-8.5-10V5zM12 7.5v7M8.5 9.5l7 3M15.5 9.5l-7 3" },
  school: { label: "School or library", icon: "M12 6C9.5 4 6 4 2.5 4v14c3.5 0 7 0 9.5 2 2.5-2 6-2 9.5-2V4C18 4 14.5 4 12 6zM12 6v14" },
  museum: { label: "Museum or gallery", icon: "M2.5 9L12 3l9.5 6zM6 9v9M12 9v9M18 9v9M2.5 21h19" },
  theatre: { label: "Theatre", icon: "M4 4c5 2 11 2 16 0v7a8 8 0 0 1-16 0zM8 9.5h1.5M14.5 9.5H16M8.5 14c2 2 5 2 7 0" },
  park: { label: "Park", icon: "M12 22v-6M12 2l5.5 7.5h-3L19 16H5l4.5-6.5h-3z" },
  industrial: { label: "Industrial", icon: "M3 21V11l6 4v-4l6 4V3h6v18z" },
  docks: { label: "Docks", icon: "M12 7v14M12 7a2.2 2.2 0 1 0 0-4.4A2.2 2.2 0 0 0 12 7zM8 11h8M3.5 13a8.5 8.5 0 0 0 17 0" },
  station: { label: "Station", icon: "M5.5 3h13v13h-13zM5.5 10h13M9 13h.01M15 13h.01M8 16l-3 5M16 16l3 5" },
  landmark: { label: "Landmark", icon: "M12 3l2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.3l-5.5 3 1-6.2L3 9.7l6.2-.9z" },
};

/** Every type, in the order they are offered. */
export const PIN_TYPE_KEYS = Object.keys(PIN_TYPES) as PinType[];

/** A type in words, or "" for none. */
export function pinTypeName(type: PinType | null | undefined): string {
  return type ? PIN_TYPES[type].label : "";
}
