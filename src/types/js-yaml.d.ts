// js-yaml ships no type definitions and @types/js-yaml is not a dependency
// here, so this declares only the surface the Kubernetes validator uses.

declare module "js-yaml" {
  export interface Mark {
    /** 0-based. */
    line: number;
    /** 0-based. */
    column: number;
    position: number;
    buffer: string;
    name?: string;
    snippet?: string;
  }

  export class YAMLException extends Error {
    name: string;
    reason: string;
    mark?: Mark;
  }

  export function load(input: string, options?: unknown): unknown;

  // Two real forms, and only the iterator one was declared here before. Called
  // with no iterator, js-yaml returns the documents as an array (verified against
  // the installed version); called with one, it returns nothing and hands each
  // document to the callback. The YAML splitter uses the array form, so under the
  // old single declaration it typechecked as `void` and had to be cast, and
  // indexing the result was an error even though the runtime value was an array.
  export function loadAll(
    input: string,
    iterator?: null,
    options?: unknown,
  ): unknown[];
  export function loadAll(
    input: string,
    iterator: (document: unknown) => void,
    options?: unknown,
  ): void;

  export function dump(input: unknown, options?: unknown): string;
}
