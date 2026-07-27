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

  export function loadAll(
    input: string,
    iterator: (document: unknown) => void,
    options?: unknown,
  ): void;

  export function dump(input: unknown, options?: unknown): string;
}
