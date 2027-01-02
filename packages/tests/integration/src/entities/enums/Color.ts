import type { EnumMetadata } from "joist-orm";

export enum Color {
  Red = "RED",
  Green = "GREEN",
  Blue = "BLUE",
}

export type ColorDetails = { id: number; code: Color; name: string };

const details: Record<Color, ColorDetails> = {
  [Color.Red]: { id: 1, code: Color.Red, name: "Red" },
  [Color.Green]: { id: 2, code: Color.Green, name: "Green" },
  [Color.Blue]: { id: 3, code: Color.Blue, name: "Blue" },
};

const detailsById: Record<number, ColorDetails> = {
  1: details[Color.Red],
  2: details[Color.Green],
  3: details[Color.Blue],
};

export const ColorDetails = { Red: details[Color.Red], Green: details[Color.Green], Blue: details[Color.Blue] };

export const Colors: EnumMetadata<Color, ColorDetails, number> = {
  name: "Color",

  getByCode(code: Color): ColorDetails {
    return details[code];
  },

  findByCode(code: string): ColorDetails | undefined {
    return details[code as Color];
  },

  findById(id: number): ColorDetails | undefined {
    return detailsById[id];
  },

  getValues(): ReadonlyArray<Color> {
    return Object.values(Color);
  },

  getDetails(): ReadonlyArray<ColorDetails> {
    return Object.values(details);
  },
};
