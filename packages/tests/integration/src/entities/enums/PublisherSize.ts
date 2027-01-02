import type { EnumMetadata } from "joist-orm";

export enum PublisherSize {
  Small = "SMALL",
  Large = "LARGE",
}

export type PublisherSizeDetails = { id: number; code: PublisherSize; name: string };

const details: Record<PublisherSize, PublisherSizeDetails> = {
  [PublisherSize.Small]: { id: 1, code: PublisherSize.Small, name: "Small" },
  [PublisherSize.Large]: { id: 2, code: PublisherSize.Large, name: "Large" },
};

const detailsById: Record<number, PublisherSizeDetails> = {
  1: details[PublisherSize.Small],
  2: details[PublisherSize.Large],
};

export const PublisherSizeDetails = { Small: details[PublisherSize.Small], Large: details[PublisherSize.Large] };

export const PublisherSizes: EnumMetadata<PublisherSize, PublisherSizeDetails, number> = {
  name: "PublisherSize",

  getByCode(code: PublisherSize): PublisherSizeDetails {
    return details[code];
  },

  findByCode(code: string): PublisherSizeDetails | undefined {
    return details[code as PublisherSize];
  },

  findById(id: number): PublisherSizeDetails | undefined {
    return detailsById[id];
  },

  getValues(): ReadonlyArray<PublisherSize> {
    return Object.values(PublisherSize);
  },

  getDetails(): ReadonlyArray<PublisherSizeDetails> {
    return Object.values(details);
  },
};
