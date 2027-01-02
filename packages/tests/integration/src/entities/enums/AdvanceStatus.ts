import type { EnumMetadata } from "joist-orm";

export enum AdvanceStatus {
  Pending = "PENDING",
  Signed = "SIGNED",
  Paid = "PAID",
}

export type AdvanceStatusDetails = { id: number; code: AdvanceStatus; name: string };

const details: Record<AdvanceStatus, AdvanceStatusDetails> = {
  [AdvanceStatus.Pending]: { id: 1, code: AdvanceStatus.Pending, name: "Pending" },
  [AdvanceStatus.Signed]: { id: 2, code: AdvanceStatus.Signed, name: "Signed" },
  [AdvanceStatus.Paid]: { id: 3, code: AdvanceStatus.Paid, name: "Paid" },
};

const detailsById: Record<number, AdvanceStatusDetails> = {
  1: details[AdvanceStatus.Pending],
  2: details[AdvanceStatus.Signed],
  3: details[AdvanceStatus.Paid],
};

export const AdvanceStatusDetails = {
  Pending: details[AdvanceStatus.Pending],
  Signed: details[AdvanceStatus.Signed],
  Paid: details[AdvanceStatus.Paid],
};

export const AdvanceStatuses: EnumMetadata<AdvanceStatus, AdvanceStatusDetails, number> = {
  name: "AdvanceStatus",

  getByCode(code: AdvanceStatus): AdvanceStatusDetails {
    return details[code];
  },

  findByCode(code: string): AdvanceStatusDetails | undefined {
    return details[code as AdvanceStatus];
  },

  findById(id: number): AdvanceStatusDetails | undefined {
    return detailsById[id];
  },

  getValues(): ReadonlyArray<AdvanceStatus> {
    return Object.values(AdvanceStatus);
  },

  getDetails(): ReadonlyArray<AdvanceStatusDetails> {
    return Object.values(details);
  },
};
