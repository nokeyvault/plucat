# UUID Generator

> v4 for random, v7 for sortable. Generate UUIDs in bulk, version 4 or the newer time-ordered version 7, in any format you need.

- Canonical page: https://www.cloudopstoolkit.com/uuid-generator/
- Category: Identifiers
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Using v4 as a database primary key

**Why it goes wrong.** It is fully random, so inserts land anywhere in the index and fragment it badly. On a large table this is a measurable write penalty.

**Instead.** Use v7, which is time-ordered and indexes like a sequential key while staying unique.

### Treating a UUID as unguessable

**Why it goes wrong.** v4 is random and effectively unguessable. v1 and v7 encode a timestamp, and v1 historically encoded a MAC address.

**Instead.** Use v4 for anything that must not be predictable.

### Storing a UUID as a 36-character string

**Why it goes wrong.** That is more than double the 16 bytes it needs, in every row and every index.

**Instead.** Store as binary or the database's native uuid type.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
