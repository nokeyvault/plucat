# Kafka CLI Command Builder

> kcat is librdkafka, not Kafka. Build the exact kcat, kafka-topics.sh or kafka-consumer-groups.sh command. kcat is librdkafka, so the property names are not Kafka's.

- Canonical page: https://www.cloudopstoolkit.com/kcat-command-builder/
- Category: Kafka
- Runs entirely in the browser. Nothing you paste is uploaded, stored or logged.

## Common mistakes

### Expecting Java client property names to work

**Why it goes wrong.** kcat is built on librdkafka, which has its own names. max.poll.records and several others simply do not exist.

**Instead.** Use the librdkafka names. The overlap is partial and the differences are silent.

### Omitting -e when consuming a finite set

**Why it goes wrong.** Without it kcat waits for more messages forever, which in a script hangs the pipeline.

**Instead.** Add -e to exit at the end of the partition.

### Using -X for a property that needs a prefix

**Why it goes wrong.** Consumer and producer specific properties need the right prefix in some contexts, and a wrong one is accepted and ignored.

**Instead.** Check with -X list, which prints what librdkafka actually recognises.

## Others in Kafka

- [Kafka client.properties Generator](https://www.cloudopstoolkit.com/kafka-client-properties-generator.md): Generate the Kafka client.properties every CLI tool asks for, with SASL and TLS set correctly and no password written into the file.
- [Kafka Streams Internal Topic Predictor](https://www.cloudopstoolkit.com/kafka-streams-topic-predictor.md): Predict the changelog and repartition topics a Kafka Streams application will create, from its application.
- [Kafka Connect SMT Chain Builder](https://www.cloudopstoolkit.com/kafka-connect-smt-builder.md): Build a single message transform chain and see what each transform does to a record that does not match its expectations.
- [Kafka ksqlDB Query Builder](https://www.cloudopstoolkit.com/ksqldb-query-builder.md): Build a ksqlDB statement with the rules attached to the choices that trigger them.
- [Kafka Consumer Config Generator](https://www.cloudopstoolkit.com/kafka-consumer-config-generator.md): Generate a Kafka consumer config where the commit mode decides your delivery semantics, and auto-commit quietly means at-most-once.

---

CloudOps Toolkit. Every tool here runs in the browser with no backend, so nothing
pasted into one leaves the machine it was pasted on. The index of all tools in
this format is at https://www.cloudopstoolkit.com/llms.txt.
