# Redis Memory Unit Converter

> 1g and 1gb are not the same number. Convert redis.conf memory values and see the trap quantified: 1g is decimal and 1gb is binary, a difference of 73 MB per gigabyte.

- Canonical page: https://www.cloudopstoolkit.com/redis-memory-unit-converter/
- Category: Redis
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### The g versus gb trap

A decimal suffix where the binary one was meant, quantified in bytes

```
1g
1gb
```

Produces: `REDIS-MEM-DECIMAL`

### Common maxmemory values

What each redis.conf value actually resolves to

```
512mb
2gb
100mb
1073741824
```

Produces: `undefined`

## Common mistakes

### Writing `maxmemory 1g` meaning one gibibyte

**Why it goes wrong.** A suffix without `b` is decimal. 1g is 1,000,000,000 bytes and 1gb is 1,073,741,824, so the config gives about seven percent less than the capacity plan assumed.

**Instead.** Write `1gb`. The symptom otherwise is eviction starting earlier than expected, discovered weeks later.

### Setting a container memory limit equal to maxmemory

**Why it goes wrong.** maxmemory bounds the dataset as Redis accounts for it. Replication buffers, client output buffers, the AOF rewrite buffer and allocator fragmentation all sit outside it, so resident size is reliably larger.

**Instead.** Leave headroom. maxmemory at roughly 60 to 70 percent of the container limit is a common starting point.

### Using `maxmemory -1` for unlimited

**Why it goes wrong.** That is a parse error, not a synonym for unlimited. Redis refuses to start.

**Instead.** `maxmemory 0` means no limit, and is the default on a 64-bit build.

## Others in Redis

- [Redis TTL Converter](https://www.cloudopstoolkit.com/redis-ttl-converter.md): Convert TTL values between seconds, milliseconds and human durations, and get the EXPIRE or PEXPIRE command to set them.
- [Redis Eviction Policy Simulator](https://www.cloudopstoolkit.com/redis-eviction-simulator.md): Work out what happens at maxmemory under each policy. The trap is volatile-lru with keys that have no TTL, which silently behaves exactly like refusing writes.
- [Redis Maxmemory Config Generator](https://www.cloudopstoolkit.com/redis-maxmemory-config-generator.md): Work out a Redis maxmemory value from the machine size, with the eviction policy and the headroom that replication buffers and the save fork need.
- [Redis Memory Calculator](https://www.cloudopstoolkit.com/redis-memory-calculator.md): Estimate Redis memory as a range. The encoding a collection lands in changes the answer by two to three times, and it flips on a threshold.
- [Redis Key Count to Memory](https://www.cloudopstoolkit.com/redis-key-memory-calculator.md): How much memory N Redis keys take. Every key costs roughly 100 bytes before its value, which is why a million tiny keys is bookkeeping.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
