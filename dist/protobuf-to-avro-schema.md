# Kafka Protobuf to Avro Schema

> What does not survive the conversion. Convert a .proto to an Avro schema and see what was lost. uint64 and fixed64 have no Avro type, and proto3 has no null.

- Canonical page: https://www.cloudopstoolkit.com/protobuf-to-avro-schema/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Worked examples

Each of these is checked against the tool's own engine at build time: the
input really does produce the finding named, or the build fails.

### A proto3 message

The Avro record it becomes, and where the two type systems do not line up

```
syntax = "proto3";
message User {
  int32 id = 1;
  string email_address = 2;
}
```

Produces: `PA012`

### An enum and a repeated field

How proto enums and repeated fields map, including the zero-value rule

```
syntax = "proto3";
enum Status {
  UNKNOWN = 0;
  ACTIVE = 1;
}
message Order {
  Status status = 1;
  repeated string tags = 2;
}
```

Produces: `undefined`

## Common mistakes

### Expecting proto3 optionality to survive

**Why it goes wrong.** Proto3 scalars have no null. A field left unset is the zero value, which is not the same as an Avro null union.

**Instead.** Decide per field whether absence means null or zero, and encode that deliberately.

### Mapping enums directly

**Why it goes wrong.** Proto enums require a zero value and allow unknown values through. Avro enums are closed and reject anything unlisted.

**Instead.** Map to a string, or include a default symbol.

### Ignoring field numbers

**Why it goes wrong.** Protobuf identifies fields by number and Avro by name and position. A rename is safe in protobuf and breaking in Avro.

**Instead.** Keep names stable when both formats are in play.

## Others in Kafka

- [Kafka JSON Schema to Avro](https://www.cloudopstoolkit.com/json-schema-to-avro.md): Convert a JSON Schema to an Avro schema, with every keyword that has no Avro equivalent listed rather than dropped quietly.
- [Kafka Schema Compatibility Checker](https://www.cloudopstoolkit.com/schema-compatibility-checker.md): Will the Schema Registry accept this Avro version? Reader and writer resolution worked through, before you try to register it.
- [Kafka Schema Registry Config Generator](https://www.cloudopstoolkit.com/schema-registry-config-generator.md): Generate a Confluent Schema Registry configuration, with the compatibility level explained as what it actually decides: which side you can deploy first.
- [Kafka Protobuf JSON Converter](https://www.cloudopstoolkit.com/protobuf-to-json-converter.md): Check a JSON document against a .proto and get canonical proto3 back, including why int64 is encoded as a string rather than a number.
- [Kafka Avro Schema Validator](https://www.cloudopstoolkit.com/avro-schema-validator.md): Check an Avro schema and get the exact path to what is wrong, not a bare message.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
