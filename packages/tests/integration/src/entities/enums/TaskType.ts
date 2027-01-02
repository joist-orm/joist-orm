import type { EnumMetadata } from "joist-orm";

export enum TaskType {
  Old = "OLD",
  New = "NEW",
  Third = "THIRD",
}

export type TaskTypeDetails = { id: number; code: TaskType; name: string };

const details: Record<TaskType, TaskTypeDetails> = {
  [TaskType.Old]: { id: 1, code: TaskType.Old, name: "Old" },
  [TaskType.New]: { id: 2, code: TaskType.New, name: "New" },
  [TaskType.Third]: { id: 3, code: TaskType.Third, name: "Third" },
};

const detailsById: Record<number, TaskTypeDetails> = {
  1: details[TaskType.Old],
  2: details[TaskType.New],
  3: details[TaskType.Third],
};

export const TaskTypeDetails = {
  Old: details[TaskType.Old],
  New: details[TaskType.New],
  Third: details[TaskType.Third],
};

export const TaskTypes: EnumMetadata<TaskType, TaskTypeDetails, number> = {
  name: "TaskType",

  getByCode(code: TaskType): TaskTypeDetails {
    return details[code];
  },

  findByCode(code: string): TaskTypeDetails | undefined {
    return details[code as TaskType];
  },

  findById(id: number): TaskTypeDetails | undefined {
    return detailsById[id];
  },

  getValues(): ReadonlyArray<TaskType> {
    return Object.values(TaskType);
  },

  getDetails(): ReadonlyArray<TaskTypeDetails> {
    return Object.values(details);
  },
};
