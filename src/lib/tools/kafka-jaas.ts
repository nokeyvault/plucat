// `sasl.jaas.config`, parsed, checked and explained without printing the password.
//
// This is one line of configuration that fails in a dozen ways, and the error
// messages are unhelpful enough that the JAAS string is where SASL setups get
// stuck. The failures worth catching, roughly in the order people hit them:
//
//   - **No trailing semicolon.** The single most common one. JAAS requires it to
//     terminate the login module entry and the exception names neither the
//     semicolon nor the setting.
//   - **The login module does not match `sasl.mechanism`.** `PlainLoginModule`
//     with `SCRAM-SHA-512` fails at handshake with a message about the mechanism,
//     which sends people to the broker's `sasl.enabled.mechanisms` instead of to
//     this line.
//   - **`security.protocol` left at `PLAINTEXT`.** Then none of this is read at
//     all: the client never attempts SASL, and the symptom is an authentication
//     setting that appears to be ignored, which it is.
//   - **A password containing a quote, a backslash or a semicolon**, unescaped.
//     The parse then ends early and the remaining options are silently dropped.
//
// The value never appears in the output, which is the reason this can be a public
// page at all: a JAAS string is a credential by definition, and it is the exact
// thing people most need a second opinion on.

import { buildExcerpt, type AnalysisResult, type Finding } from "./findings";
import { parseProperties, valueOf } from "./kafka-properties";

export interface JaasOption {
  name: string;
  value: string;
  quoted: boolean;
  /**
   * The value must not be printed. **Default-deny**: true for anything not on
   * the safe list, not just for names that look like a password.
   *
   * A denylist was tried first and it leaks. `extra="hunter2"` is not a
   * credential-shaped name, and a JAAS entry is a credential in its entirety, so
   * a vendor option holding a token gets its value printed by any rule that
   * works by recognising secrets. Recognising the handful of options that are
   * definitely safe is the only direction that fails closed.
   */
  sensitive: boolean;
  /**
   * The name says this is specifically a password, secret or passphrase, which
   * is a narrower question than `sensitive` and drives the "use a config
   * provider" finding. Suggesting that for every unknown vendor option would be
   * noise.
   */
  credential: boolean;
}

export interface JaasEntry {
  loginModule: string;
  /** The short class name, which is what people recognise. */
  moduleShortName: string;
  controlFlag: string;
  options: JaasOption[];
  /** True when the entry was terminated with a semicolon, as JAAS requires. */
  terminated: boolean;
  /** Anything left over after the terminating semicolon. */
  trailing: string;
}

export interface JaasParseResult {
  entry: JaasEntry | null;
  /** Why it could not be read, when it could not. */
  error?: string;
  /** More than one login module, which `sasl.jaas.config` does not allow. */
  extraEntries: number;
}

const CREDENTIAL_OPTION =
  /^(password|.*[._-]?password|secret|.*[._-]?secret|.*passphrase|token|.*[._-]?token|key)$/i;

/**
 * The only option names whose values are printed back.
 *
 * Every one of these is either a flag, a path, an identity or a service name:
 * useful for understanding the entry and not a credential. Anything absent from
 * this list has its value hidden, including options this tool has never heard
 * of, because an unrecognised option on a login module is far more likely to be
 * a token than to be interesting.
 */
const SAFE_TO_SHOW = new Set(
  [
    "username",
    "principal",
    "serviceName",
    "useKeyTab",
    "useTicketCache",
    "storeKey",
    "doNotPrompt",
    "renewTGT",
    "refreshKrb5Config",
    "debug",
    "keyTab",
    "ticketCache",
    "tokenauth",
    "clientId",
    "scope",
  ].map((n) => n.toLowerCase()),
);

const CONTROL_FLAGS = ["required", "requisite", "sufficient", "optional"];

/** Login module to the SASL mechanisms it implements. */
export const MODULE_MECHANISMS: Record<string, string[]> = {
  PlainLoginModule: ["PLAIN"],
  ScramLoginModule: ["SCRAM-SHA-256", "SCRAM-SHA-512"],
  OAuthBearerLoginModule: ["OAUTHBEARER"],
  GssapiLoginModule: ["GSSAPI"],
  Krb5LoginModule: ["GSSAPI"],
};

/** The class Kafka ships for each mechanism, for the fix text. */
export const MECHANISM_MODULE: Record<string, string> = {
  PLAIN: "org.apache.kafka.common.security.plain.PlainLoginModule",
  "SCRAM-SHA-256": "org.apache.kafka.common.security.scram.ScramLoginModule",
  "SCRAM-SHA-512": "org.apache.kafka.common.security.scram.ScramLoginModule",
  OAUTHBEARER: "org.apache.kafka.common.security.oauthbearer.OAuthBearerLoginModule",
  GSSAPI: "com.sun.security.auth.module.Krb5LoginModule",
};

/**
 * Parses a JAAS login module entry.
 *
 * Hand-written rather than split on whitespace, because option values are quoted
 * and a password legitimately contains spaces, `=` and almost anything else. A
 * `split(" ")` implementation reports a password with a space in it as two
 * malformed options, which is a false positive on a config that works.
 */
export function parseJaasConfig(src: string): JaasParseResult {
  const text = src.trim();
  if (text === "") return { entry: null, error: "empty", extraEntries: 0 };

  let i = 0;
  const skipSpace = () => {
    while (i < text.length && /\s/.test(text[i])) i += 1;
  };

  const readBareToken = () => {
    const start = i;
    while (i < text.length && !/[\s;=]/.test(text[i])) i += 1;
    return text.slice(start, i);
  };

  skipSpace();
  const loginModule = readBareToken();
  if (loginModule === "") {
    return { entry: null, error: "No login module class at the start of the entry.", extraEntries: 0 };
  }

  skipSpace();
  const controlFlag = readBareToken();
  if (controlFlag === "") {
    return {
      entry: null,
      error: `No control flag after ${loginModule}. A JAAS entry is "<LoginModule> <flag> [options];" and the flag is almost always "required".`,
      extraEntries: 0,
    };
  }

  const options: JaasOption[] = [];
  let terminated = false;

  while (i < text.length) {
    skipSpace();
    if (i >= text.length) break;
    if (text[i] === ";") {
      terminated = true;
      i += 1;
      break;
    }

    const name = readBareToken();
    if (name === "") {
      // A stray character that is not a name, an `=` or a `;`.
      i += 1;
      continue;
    }
    skipSpace();
    if (text[i] !== "=") {
      return {
        entry: null,
        error: `Option "${name}" has no value. Every JAAS option is name=value, and a bare word is not valid.`,
        extraEntries: 0,
      };
    }
    i += 1; // the =
    skipSpace();

    let value = "";
    let quoted = false;
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i];
      quoted = true;
      i += 1;
      let closed = false;
      while (i < text.length) {
        if (text[i] === "\\" && i + 1 < text.length) {
          // An escaped character, kept as its escaped self: this is a parser,
          // not an unescaper, and the value is never printed anyway.
          value += text[i + 1];
          i += 2;
          continue;
        }
        if (text[i] === quote) {
          closed = true;
          i += 1;
          break;
        }
        value += text[i];
        i += 1;
      }
      if (!closed) {
        return {
          entry: null,
          error: `The value for "${name}" opens with ${quote} and is never closed. An unescaped ${quote} inside a password is the usual cause, and it makes the rest of the line part of the value.`,
          extraEntries: 0,
        };
      }
    } else {
      const start = i;
      while (i < text.length && !/[\s;]/.test(text[i])) i += 1;
      value = text.slice(start, i);
    }

    options.push({
      name,
      value,
      quoted,
      sensitive: !SAFE_TO_SHOW.has(name.toLowerCase()),
      credential: CREDENTIAL_OPTION.test(name),
    });
  }

  const trailing = text.slice(i).trim();
  const moduleShortName = loginModule.split(".").pop() ?? loginModule;

  // A second login module: `sasl.jaas.config` takes exactly one, unlike a JAAS
  // file, which is where the habit comes from.
  const extraEntries = trailing === "" ? 0 : (trailing.match(/LoginModule/g) ?? []).length;

  return {
    entry: { loginModule, moduleShortName, controlFlag, options, terminated, trailing },
    extraEntries,
  };
}

// --- analysis -------------------------------------------------------------

/**
 * Reads either a bare JAAS string or a whole `.properties` file containing one.
 *
 * Accepting both matters: people arrive with the line they were given and with
 * the file they put it in, and the file is the more useful case because
 * `sasl.mechanism` and `security.protocol` live there and half the failures are
 * a disagreement between the three.
 */
export function analyzeKafkaJaas(src: string): AnalysisResult {
  const trimmed = src.trim();
  if (trimmed === "") {
    return {
      verdict: {
        ok: false,
        title: "Nothing to check",
        detail:
          "Paste a sasl.jaas.config value, or a whole .properties file containing one. The password is never printed back to you.",
      },
      findings: [],
    };
  }

  // A properties file if any line looks like a Kafka setting other than the JAAS
  // line itself. A bare JAAS string contains `=` too, so the test is whether a
  // known key is present.
  const parsedProps = parseProperties(src);
  const jaasFromFile = valueOf(parsedProps, "sasl.jaas.config");
  const listenerKey = [...parsedProps.effective.keys()].find((k) =>
    /^listener\.name\..+\.sasl\.jaas\.config$/.test(k),
  );
  const jaasFromListener = listenerKey ? valueOf(parsedProps, listenerKey) : undefined;
  const jaasText = jaasFromFile ?? jaasFromListener ?? trimmed;
  const isFile = jaasFromFile !== undefined || jaasFromListener !== undefined;

  const mechanism = valueOf(parsedProps, "sasl.mechanism")?.trim();
  const protocol = valueOf(parsedProps, "security.protocol")?.trim();

  const findings: Finding[] = [];
  const parsed = parseJaasConfig(jaasText);

  const jaasLine = isFile
    ? parsedProps.effective.get(jaasFromFile !== undefined ? "sasl.jaas.config" : (listenerKey as string))?.line
    : 1;
  const excerptSrc = src.replace(/\r\n?/g, "\n");
  // No excerpt is ever attached, on any finding, because every line this tool
  // looks at either is the credential or sits next to it. The line number is
  // enough to navigate to and carries nothing.

  if (!parsed.entry) {
    return {
      verdict: {
        ok: false,
        title: "Cannot read the JAAS config",
        detail:
          parsed.error === "empty"
            ? "The sasl.jaas.config value is empty."
            : (parsed.error ?? "The entry could not be parsed."),
        line: jaasLine,
      },
      findings: [],
    };
  }

  const entry = parsed.entry;
  const optionNames = entry.options.map((o) => o.name);
  const has = (name: string) => optionNames.some((n) => n.toLowerCase() === name.toLowerCase());
  const mechanisms = MODULE_MECHANISMS[entry.moduleShortName];

  // --- the missing semicolon, which is the headline ------------------------

  if (!entry.terminated) {
    findings.push({
      id: "KAFKA_JAAS_NO_SEMICOLON",
      severity: "critical",
      lens: "validity",
      title: "The entry does not end with a semicolon",
      resource: "sasl.jaas.config",
      line: jaasLine,
      detail:
        "JAAS needs a semicolon to terminate the login module entry. Without it the client fails to start, and the exception talks about the JAAS configuration or the control flag rather than naming the missing character, which is why this one costs people an afternoon.",
      fix: `Add a semicolon after the last option: ...${entry.options.length > 0 ? `${entry.options[entry.options.length - 1].name}="..."` : entry.controlFlag};`,
    });
  }

  // --- the control flag ---------------------------------------------------

  if (!CONTROL_FLAGS.includes(entry.controlFlag.toLowerCase())) {
    findings.push({
      id: "KAFKA_JAAS_BAD_FLAG",
      severity: "critical",
      lens: "validity",
      title: `"${entry.controlFlag}" is not a JAAS control flag`,
      resource: "sasl.jaas.config",
      line: jaasLine,
      detail: `The second token must be one of ${CONTROL_FLAGS.join(", ")}. This position is where the flag goes, so a class name or an option here means the whole entry is misread.`,
      fix: `Use "required", which is the only flag that makes sense for a single Kafka login module: ${entry.loginModule} required ...`,
    });
  } else if (entry.controlFlag.toLowerCase() !== "required") {
    findings.push({
      id: "KAFKA_JAAS_UNUSUAL_FLAG",
      severity: "medium",
      lens: "reliability",
      title: `The control flag is "${entry.controlFlag}" rather than "required"`,
      resource: "sasl.jaas.config",
      line: jaasLine,
      detail:
        "The other flags exist to combine several login modules in a stack, and sasl.jaas.config takes only one. With a single module, anything other than required either behaves identically or lets authentication succeed without this module having done anything.",
      fix: "Use required unless you know precisely why not.",
    });
  }

  // --- a second login module ----------------------------------------------

  if (entry.trailing !== "") {
    findings.push({
      id: "KAFKA_JAAS_TRAILING",
      severity: parsed.extraEntries > 0 ? "critical" : "high",
      lens: "validity",
      title:
        parsed.extraEntries > 0
          ? "There is more than one login module in the value"
          : "There is text after the terminating semicolon",
      resource: "sasl.jaas.config",
      line: jaasLine,
      detail:
        parsed.extraEntries > 0
          ? "sasl.jaas.config accepts exactly one login module entry. A JAAS file can hold a stack of them under a named context, which is where the habit comes from, but this property cannot, and the client rejects the value."
          : "Everything after the semicolon is outside the entry. Usually it is a second option that was meant to be inside it, and it is silently not applied.",
      fix:
        parsed.extraEntries > 0
          ? "Keep one login module. If you genuinely need a stack, use a JAAS file with java.security.auth.login.config instead."
          : "Move it before the semicolon, or remove it.",
    });
  }

  // --- module and mechanism have to agree ---------------------------------

  if (!mechanisms) {
    findings.push({
      id: "KAFKA_JAAS_UNKNOWN_MODULE",
      severity: "medium",
      lens: "validity",
      title: `${entry.moduleShortName} is not one of the login modules Kafka ships`,
      resource: entry.loginModule,
      line: jaasLine,
      detail:
        "Kafka's own modules are PlainLoginModule, ScramLoginModule, OAuthBearerLoginModule and Krb5LoginModule. A custom or vendor module is perfectly valid and this tool cannot check its options, so nothing below is claimed about them.",
      fix: "If this is a vendor module, that is fine. If it was meant to be one of Kafka's, check the class name and the package.",
    });
  } else if (mechanism && !mechanisms.includes(mechanism.toUpperCase())) {
    findings.push({
      id: "KAFKA_JAAS_MECHANISM_MISMATCH",
      severity: "critical",
      lens: "validity",
      title: `${entry.moduleShortName} does not implement sasl.mechanism=${mechanism}`,
      resource: "sasl.mechanism",
      line: parsedProps.effective.get("sasl.mechanism")?.line,
      detail: `${entry.moduleShortName} implements ${mechanisms.join(" and ")}. The handshake fails with a message about the mechanism, which sends people to the broker's sasl.enabled.mechanisms rather than to this line, and the broker is usually configured correctly.`,
      fix: MECHANISM_MODULE[mechanism.toUpperCase()]
        ? `For ${mechanism} use ${MECHANISM_MODULE[mechanism.toUpperCase()]}.`
        : `Set sasl.mechanism to one of ${mechanisms.join(" or ")}, or change the login module.`,
    });
  } else if (mechanisms && !mechanism && isFile) {
    findings.push({
      id: "KAFKA_JAAS_NO_MECHANISM",
      severity: "high",
      lens: "validity",
      title: "sasl.mechanism is not set, so it defaults to GSSAPI",
      resource: "sasl.mechanism",
      detail: `The default is GSSAPI, which is Kerberos, and this config uses ${entry.moduleShortName} for ${mechanisms.join(" or ")}. The client will attempt the wrong mechanism and the JAAS entry will look like it is being ignored.`,
      fix: `Set sasl.mechanism=${mechanisms[0]}.`,
    });
  }

  // --- security.protocol, without which none of this is read --------------

  if (isFile) {
    if (!protocol) {
      findings.push({
        id: "KAFKA_JAAS_NO_PROTOCOL",
        severity: "high",
        lens: "validity",
        title: "security.protocol is not set, so it defaults to PLAINTEXT and no SASL is attempted",
        resource: "security.protocol",
        detail:
          "The default is PLAINTEXT, which does not authenticate. Every SASL setting in the file is then read and unused, which is the most confusing possible outcome: the configuration is present, correct and inert.",
        fix: "Set security.protocol=SASL_SSL for anything over a network, or SASL_PLAINTEXT only inside a trusted network, remembering that SASL_PLAINTEXT sends PLAIN and SCRAM credentials without encryption.",
      });
    } else if (!/^SASL_/i.test(protocol)) {
      findings.push({
        id: "KAFKA_JAAS_WRONG_PROTOCOL",
        severity: "critical",
        lens: "validity",
        title: `security.protocol=${protocol} does not use SASL, so this JAAS config is never read`,
        resource: "security.protocol",
        line: parsedProps.effective.get("security.protocol")?.line,
        detail:
          "Only SASL_PLAINTEXT and SASL_SSL perform a SASL handshake. With anything else the client does not authenticate and every setting here is ignored without an error.",
        fix: "Set security.protocol=SASL_SSL, or SASL_PLAINTEXT inside a trusted network.",
      });
    } else if (/^SASL_PLAINTEXT$/i.test(protocol) && mechanisms && !mechanisms.includes("GSSAPI")) {
      findings.push({
        id: "KAFKA_JAAS_PLAINTEXT_CREDENTIALS",
        severity: "high",
        lens: "security",
        title: "SASL_PLAINTEXT sends these credentials unencrypted",
        resource: "security.protocol",
        line: parsedProps.effective.get("security.protocol")?.line,
        detail: `${entry.moduleShortName} sends a username and password over the connection. With SASL_PLAINTEXT there is no TLS, so anything on the path reads them, and for PLAIN that is the password itself rather than a hash or a challenge.`,
        fix: "Use SASL_SSL unless this is a loopback connection. SCRAM is a challenge and does not send the password, but it is still worth encrypting.",
      });
    }
  }

  // --- per-mechanism required options -------------------------------------

  const needsUserPass = mechanisms && (mechanisms.includes("PLAIN") || mechanisms.some((m) => m.startsWith("SCRAM")));
  if (needsUserPass) {
    if (!has("username")) {
      findings.push({
        id: "KAFKA_JAAS_NO_USERNAME",
        severity: "critical",
        lens: "validity",
        title: "No username option",
        resource: "sasl.jaas.config",
        line: jaasLine,
        detail: `${entry.moduleShortName} requires username and password options on the entry.`,
        fix: 'Add username="..." inside the entry, before the semicolon.',
      });
    }
    if (!has("password")) {
      findings.push({
        id: "KAFKA_JAAS_NO_PASSWORD",
        severity: "critical",
        lens: "validity",
        title: "No password option",
        resource: "sasl.jaas.config",
        line: jaasLine,
        detail: `${entry.moduleShortName} requires a password option. Without it the login module fails rather than prompting for one.`,
        fix: 'Add password="..." inside the entry. Consider a ${file:...} config provider reference instead of the literal value.',
      });
    }
  }

  if (mechanisms?.includes("GSSAPI")) {
    if (!has("useKeyTab") && !has("useTicketCache")) {
      findings.push({
        id: "KAFKA_JAAS_KRB_NO_SOURCE",
        severity: "critical",
        lens: "validity",
        title: "Kerberos with neither useKeyTab nor useTicketCache",
        resource: "sasl.jaas.config",
        line: jaasLine,
        detail: "Krb5LoginModule needs to be told where the credential comes from. With neither option it has no keytab and no cache to read.",
        fix: 'For a service, useKeyTab=true keyTab="/path/to/file.keytab" principal="svc/host@REALM". For a developer machine, useTicketCache=true.',
      });
    }
    if (has("useKeyTab") && !has("keyTab")) {
      findings.push({
        id: "KAFKA_JAAS_KRB_NO_KEYTAB_PATH",
        severity: "critical",
        lens: "validity",
        title: "useKeyTab is set with no keyTab path",
        resource: "sasl.jaas.config",
        line: jaasLine,
        detail: "The module looks in the default location, which is almost never where the keytab is, and the failure names the principal rather than the path.",
        fix: 'Add keyTab="/path/to/file.keytab".',
      });
    }
    if (!has("principal")) {
      findings.push({
        id: "KAFKA_JAAS_KRB_NO_PRINCIPAL",
        severity: "high",
        lens: "validity",
        title: "No principal option",
        resource: "sasl.jaas.config",
        line: jaasLine,
        detail: "A keytab can hold several principals and the module needs to know which to use.",
        fix: 'Add principal="service/hostname@REALM".',
      });
    }
    if (isFile && !valueOf(parsedProps, "sasl.kerberos.service.name")) {
      findings.push({
        id: "KAFKA_JAAS_KRB_NO_SERVICE_NAME",
        severity: "high",
        lens: "validity",
        title: "sasl.kerberos.service.name is not set",
        resource: "sasl.kerberos.service.name",
        detail: "GSSAPI needs the broker's service name, which is conventionally kafka. It is a client setting and it is separate from the principal in the JAAS entry.",
        fix: "Set sasl.kerberos.service.name=kafka, matching the broker's own configuration.",
      });
    }
  }

  // --- credentials in the file, and the better shape ----------------------

  const sensitive = entry.options.filter((o) => o.credential && o.value !== "");
  const providerReference = sensitive.filter((o) => /^\$\{[^}]+\}$/.test(o.value));
  if (sensitive.length > providerReference.length) {
    findings.push({
      id: "KAFKA_JAAS_LITERAL_SECRET",
      severity: "medium",
      lens: "security",
      title: `The ${sensitive.map((o) => o.name).join(" and ")} value is a literal in the config`,
      resource: "sasl.jaas.config",
      line: jaasLine,
      detail:
        "A .properties file holding a password is as sensitive as the password. It ends up in an image layer, a ConfigMap, a Helm values file and a git history, and each of those is a copy nobody is tracking.",
      fix: 'Use a config provider reference: password="${file:/mnt/secrets/kafka.properties:password}" with config.providers=file and config.providers.file.class=org.apache.kafka.common.config.provider.FileConfigProvider. The value then lives in a mounted secret and never in the config.',
    });
  }

  if (providerReference.length > 0 && isFile && !valueOf(parsedProps, "config.providers")) {
    findings.push({
      id: "KAFKA_JAAS_PROVIDER_NOT_CONFIGURED",
      severity: "critical",
      lens: "validity",
      title: "A ${...} config provider reference is used and config.providers is not set",
      resource: "config.providers",
      detail:
        "Without config.providers the reference is not resolved, and it is not an error either: the literal string ${file:...} is used as the password. Authentication fails with bad credentials and the config looks correct.",
      fix: "Set config.providers=file and config.providers.file.class=org.apache.kafka.common.config.provider.FileConfigProvider.",
    });
  }

  // --- what it is, always last so the report leads with problems ----------

  findings.push({
    id: "KAFKA_JAAS_SUMMARY",
    severity: "info",
    lens: "validity",
    title: `${entry.moduleShortName}, ${entry.controlFlag}, with ${entry.options.length} option${entry.options.length === 1 ? "" : "s"}`,
    resource: entry.loginModule,
    line: jaasLine,
    detail: `Options: ${
      entry.options.length === 0
        ? "none"
        : entry.options
            .map((o) => (o.sensitive ? `${o.name}=(hidden)` : `${o.name}=${o.value === "" ? "(empty)" : o.value}`))
            .join(", ")
    }.${mechanisms ? ` This module implements ${mechanisms.join(" and ")}.` : ""}`,
    fix: "Values for password, secret and passphrase options are never printed by this page, including in the summary above.",
  });

  const blocking = findings.filter((f) => f.severity === "critical").length;
  const serious = findings.filter((f) => f.severity === "high").length;

  return {
    verdict:
      blocking > 0
        ? {
            ok: false,
            title: `${blocking} problem${blocking === 1 ? "" : "s"} that will stop this authenticating`,
            detail: `Read as a ${entry.moduleShortName} entry${mechanism ? ` for ${mechanism}` : ""}. The critical findings below each prevent a successful login.`,
            line: jaasLine,
          }
        : serious > 0
          ? {
              ok: false,
              title: `Parses, with ${serious} thing${serious === 1 ? "" : "s"} worth fixing first`,
              detail: `A valid ${entry.moduleShortName} entry. Nothing here is a syntax error, and the findings below are the settings that make a correct JAAS line behave as though it were being ignored.`,
              line: jaasLine,
            }
          : {
              ok: true,
              title: `Valid ${entry.moduleShortName} entry${mechanism ? ` for ${mechanism}` : ""}`,
              detail: `Terminated correctly, ${entry.controlFlag}, with ${entry.options.length} option${entry.options.length === 1 ? "" : "s"}. ${
                isFile ? "The surrounding mechanism and protocol settings agree with it." : "Paste the whole .properties file to have sasl.mechanism and security.protocol checked against it too."
              }`,
            },
    findings,
  };
}
