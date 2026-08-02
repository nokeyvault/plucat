// Shape of the reference-page data.
//
// This lives in a plain .ts module rather than beside the component that
// renders it because src/data/*.ts files import it for their own annotations,
// and `tsc` cannot resolve a type out of a .astro file. Importing it from the
// component meant three data files failed typechecking with TS2307 while the
// Astro build, which understands .astro imports, stayed green. Only the type
// moved: ReferenceTable.astro re-exports both names, so any existing import
// from the component keeps working.

export interface ReferenceEntry {
  /** The thing people search for: "137", "CrashLoopBackOff", "Evicted". */
  code: string;
  /** Short human name, when the code is not self-describing. */
  name?: string;
  /** What it actually means. */
  meaning: string;
  /** What to do about it. Concrete. */
  action?: string;
  /** The command that shows the evidence. */
  command?: string;
}

export interface ReferenceGroup {
  title: string;
  blurb?: string;
  entries: ReferenceEntry[];
}
