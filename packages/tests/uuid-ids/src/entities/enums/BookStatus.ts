import type { EnumMetadata } from "joist-orm";

export enum BookStatus {
  Draft = "DRAFT",
  Published = "PUBLISHED",
}

export type BookStatusDetails = { id: string; code: BookStatus; name: string };

const details: Record<BookStatus, BookStatusDetails> = {
  [BookStatus.Draft]: { id: "00000000-0000-0000-0000-000000000001", code: BookStatus.Draft, name: "Draft" },
  [BookStatus.Published]: { id: "00000000-0000-0000-0000-000000000002", code: BookStatus.Published, name: "Published" },
};

const detailsById: Record<string, BookStatusDetails> = {
  "00000000-0000-0000-0000-000000000001": details[BookStatus.Draft],
  "00000000-0000-0000-0000-000000000002": details[BookStatus.Published],
};

export const BookStatusDetails = { Draft: details[BookStatus.Draft], Published: details[BookStatus.Published] };

export const BookStatuses: EnumMetadata<BookStatus, BookStatusDetails, string> = {
  name: "BookStatus",

  getByCode(code: BookStatus): BookStatusDetails {
    return details[code];
  },

  findByCode(code: string): BookStatusDetails | undefined {
    return details[code as BookStatus];
  },

  findById(id: string): BookStatusDetails | undefined {
    return detailsById[id];
  },

  getValues(): ReadonlyArray<BookStatus> {
    return Object.values(BookStatus);
  },

  getDetails(): ReadonlyArray<BookStatusDetails> {
    return Object.values(details);
  },
};
