// snappyjs and lz4js both ship plain JavaScript with no type definitions, and
// neither has a @types package here. Following src/types/js-yaml.d.ts, this
// declares only the surface the Kafka compression comparison actually uses:
// one compress call each, over raw bytes.
//
// Declared rather than cast to `any` at the call site so the return type is
// checked. Both libraries return a byte buffer that the caller wraps in a
// Uint8Array before measuring its length.

declare module "snappyjs" {
  export function compress(input: Uint8Array | ArrayBuffer): Uint8Array;
  export function uncompress(input: Uint8Array | ArrayBuffer): Uint8Array;
}

declare module "lz4js" {
  export function compress(input: Uint8Array | number[]): Uint8Array;
  export function decompress(input: Uint8Array | number[]): Uint8Array;
}
