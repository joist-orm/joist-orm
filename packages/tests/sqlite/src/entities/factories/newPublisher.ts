import { type DeepNew, type FactoryOpts, newTestInstance } from "joist-orm";

import { type EntityManager, Publisher } from "../entities";

export function newPublisher(em: EntityManager, opts: FactoryOpts<Publisher> = {}): DeepNew<Publisher> {
  return newTestInstance(em, Publisher, opts, {});
}
