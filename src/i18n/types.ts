import type { en } from "./messages/en";

export type DeepMessageShape<T> = {
  [K in keyof T]: T[K] extends string
    ? string
    : T[K] extends (...args: infer Args) => infer Result
      ? (...args: Args) => Result
      : DeepMessageShape<T[K]>;
};

export type Messages = DeepMessageShape<typeof en>;
