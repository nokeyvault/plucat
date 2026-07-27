// Local evaluation of an AWS authorisation decision.
//
// The analyzer next door grades a policy. This answers the different and much
// harder question people actually arrive with: given these policies, is this
// specific call allowed? AWS's own Policy Simulator answers it and needs an
// account, credentials and the policies already attached. This needs a browser
// tab.
//
// The evaluation order below is AWS's, and it is worth stating plainly because
// almost every wrong answer comes from assuming specificity matters:
//
//   1. An explicit Deny anywhere wins. Nothing overrides it, ever.
//   2. A service control policy must Allow, or the call is denied.
//   3. A permissions boundary must Allow, or the call is denied.
//   4. Then an Allow from the identity policy or the resource policy.
//   5. Otherwise the implicit deny that everything starts from.
//
// Where this is honest about its limits: conditions are evaluated only against
// the context keys the visitor supplies, and a statement whose condition cannot
// be resolved is reported as such rather than guessed. A "conditional" answer
// is a real answer here, not a failure.

import { covers, globToRegExp, strings } from "./iam";

export type PolicyKind = "identity" | "resource" | "scp" | "boundary";

export const POLICY_LABEL: Record<PolicyKind, string> = {
  identity: "Identity policy",
  resource: "Resource policy",
  scp: "Service control policy",
  boundary: "Permissions boundary",
};

export interface EvaluationRequest {
  action: string;
  resource: string;
  principal: string;
  /** Cross-account calls need an Allow from both sides, not either. */
  sameAccount: boolean;
  /** Condition keys the caller supplies, lower-cased on the way in. */
  context: Record<string, string>;
}

export type ConditionState = "none" | "met" | "unmet" | "unknown";

export interface StatementTrace {
  kind: PolicyKind;
  sid: string;
  effect: "Allow" | "Deny";
  /** True when action, resource and principal all matched. */
  matches: boolean;
  /** Why it matched or did not, in the order the checks ran. */
  reasons: string[];
  condition: ConditionState;
  /** Condition keys referenced but not supplied. */
  missingKeys: string[];
}

export type Outcome = "allowed" | "denied" | "conditional";

export interface Evaluation {
  outcome: Outcome;
  /** One sentence: the decision and what produced it. */
  headline: string;
  detail: string;
  traces: StatementTrace[];
  /** Parse failures, keyed by the policy they came from. */
  errors: string[];
}

interface Statement {
  Sid?: string;
  Effect?: string;
  Action?: unknown;
  NotAction?: unknown;
  Resource?: unknown;
  NotResource?: unknown;
  Principal?: unknown;
  NotPrincipal?: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

export interface PolicyInput {
  kind: PolicyKind;
  text: string;
}

// --- condition operators ----------------------------------------------------

/**
 * The operators worth supporting. Anything outside this list makes the
 * statement "unknown" rather than being quietly treated as satisfied, because
 * assuming a condition holds is how a tool tells somebody they are safe when
 * they are not.
 */
const evaluateOperator = (
  operator: string,
  supplied: string,
  expected: string[],
): boolean | null => {
  const op = operator.toLowerCase().replace(/ifexists$/, "");
  const value = supplied;

  switch (op) {
    case "stringequals":
    case "arnequals":
    case "binaryequals":
      return expected.some((e) => e === value);
    case "stringnotequals":
    case "arnnotequals":
      return expected.every((e) => e !== value);
    case "stringequalsignorecase":
      return expected.some((e) => e.toLowerCase() === value.toLowerCase());
    case "stringnotequalsignorecase":
      return expected.every((e) => e.toLowerCase() !== value.toLowerCase());
    case "stringlike":
    case "arnlike":
      return expected.some((e) => globToRegExp(e).test(value));
    case "stringnotlike":
    case "arnnotlike":
      return expected.every((e) => !globToRegExp(e).test(value));
    case "bool":
      return expected.some((e) => e.toLowerCase() === value.toLowerCase());
    case "numericequals":
      return expected.some((e) => Number(e) === Number(value));
    case "numericnotequals":
      return expected.every((e) => Number(e) !== Number(value));
    case "numericlessthan":
      return expected.some((e) => Number(value) < Number(e));
    case "numericlessthanequals":
      return expected.some((e) => Number(value) <= Number(e));
    case "numericgreaterthan":
      return expected.some((e) => Number(value) > Number(e));
    case "numericgreaterthanequals":
      return expected.some((e) => Number(value) >= Number(e));
    case "dateequals":
      return expected.some((e) => Date.parse(e) === Date.parse(value));
    case "datelessthan":
      return expected.some((e) => Date.parse(value) < Date.parse(e));
    case "dategreaterthan":
      return expected.some((e) => Date.parse(value) > Date.parse(e));
    case "null":
      // Null:{key:"true"} asserts the key is absent.
      return expected.some((e) => (e.toLowerCase() === "true") === (value === ""));
    default:
      return null;
  }
};

const evaluateConditions = (
  statement: Statement,
  context: Record<string, string>,
): { state: ConditionState; missing: string[] } => {
  const block = statement.Condition;
  if (!block || Object.keys(block).length === 0) {
    return { state: "none", missing: [] };
  }

  const missing: string[] = [];
  let unknown = false;
  let allMet = true;

  for (const [operator, operands] of Object.entries(block)) {
    if (!operands || typeof operands !== "object") continue;

    for (const [key, raw] of Object.entries(operands)) {
      const lowered = key.toLowerCase();
      const expected = strings(raw);
      const supplied = context[lowered];

      // IfExists is satisfied when the key is absent, which is the whole point
      // of the suffix and a common source of policies that are weaker than
      // they look.
      if (supplied === undefined) {
        if (/ifexists$/i.test(operator) || operator.toLowerCase() === "null") {
          continue;
        }
        missing.push(key);
        unknown = true;
        continue;
      }

      const result = evaluateOperator(operator, supplied, expected);
      if (result === null) {
        unknown = true;
        continue;
      }
      if (!result) allMet = false;
    }
  }

  // An unmet condition is decisive; an unknown one is not.
  if (!allMet) return { state: "unmet", missing };
  if (unknown) return { state: "unknown", missing };
  return { state: "met", missing };
};

// --- matching ---------------------------------------------------------------

const matchesAction = (statement: Statement, action: string): boolean | string => {
  const allow = strings(statement.Action);
  const deny = strings(statement.NotAction);

  if (deny.length > 0) {
    // NotAction matches everything except the listed actions, which is why it
    // is so easy to write one that grants far more than intended.
    const listed = deny.some((p) => covers(p, action));
    return listed ? `NotAction lists ${action}, so this statement does not apply` : true;
  }

  if (allow.length === 0) return "no Action or NotAction";
  return allow.some((p) => covers(p, action))
    ? true
    : `Action does not cover ${action}`;
};

const matchesResource = (
  statement: Statement,
  resource: string,
  kind: PolicyKind,
): boolean | string => {
  const allow = strings(statement.Resource);
  const deny = strings(statement.NotResource);

  if (deny.length > 0) {
    const listed = deny.some((p) => globToRegExp(p).test(resource));
    return listed ? `NotResource lists this resource` : true;
  }

  if (allow.length === 0) {
    // Resource is optional in an SCP and in a trust policy; it is required in
    // an identity policy, and its absence there means the statement is invalid
    // rather than universal.
    if (kind === "scp" || kind === "resource") return true;
    return "no Resource";
  }

  return allow.some((p) => p === "*" || globToRegExp(p).test(resource))
    ? true
    : "Resource does not cover it";
};

const principalStrings = (principal: unknown): string[] => {
  if (typeof principal === "string") return [principal];
  if (principal && typeof principal === "object") {
    return Object.values(principal as Record<string, unknown>).flatMap((v) =>
      strings(v),
    );
  }
  return [];
};

const matchesPrincipal = (
  statement: Statement,
  principal: string,
  kind: PolicyKind,
): boolean | string => {
  // Only resource policies name a principal. In an identity policy the
  // principal is whoever the policy is attached to.
  if (kind !== "resource") return true;

  const not = principalStrings(statement.NotPrincipal);
  if (not.length > 0) {
    return not.some((p) => p === principal)
      ? "NotPrincipal lists this principal"
      : true;
  }

  const allow = principalStrings(statement.Principal);
  if (allow.length === 0) return "no Principal, which a resource policy requires";

  return allow.some((p) => p === "*" || globToRegExp(p).test(principal))
    ? true
    : "Principal does not include it";
};

// --- evaluation -------------------------------------------------------------

const parseStatements = (
  input: PolicyInput,
  errors: string[],
): Statement[] => {
  if (input.text.trim() === "") return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.text);
  } catch (err) {
    errors.push(
      `${POLICY_LABEL[input.kind]} is not valid JSON: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return [];
  }

  // JSON `null` and a bare array both parse, and neither has a Statement.
  const doc = (parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed
    : {}) as { Statement?: Statement | Statement[] };

  const written = Array.isArray(doc.Statement)
    ? doc.Statement
    : doc.Statement
      ? [doc.Statement]
      : [];

  // Statements that are not objects carry no Effect and cannot be evaluated.
  // Unlike the analyzers, this one reports them rather than dropping them
  // quietly: an unreadable statement might have been the Deny that decides the
  // answer, and silently skipping it would turn a denied verdict into an
  // allowed one. The whole claim this page makes is that a denial is reliable.
  const list = written.filter(
    (s): s is Statement => !!s && typeof s === "object" && !Array.isArray(s),
  );

  const skipped = written.length - list.length;
  if (skipped > 0) {
    errors.push(
      `${POLICY_LABEL[input.kind]} has ${skipped} statement${
        skipped === 1 ? "" : "s"
      } that ${skipped === 1 ? "is" : "are"} not an object and could not be evaluated. If any of them denies this call, the result below is wrong.`,
    );
  }

  if (list.length === 0 && skipped === 0) {
    errors.push(`${POLICY_LABEL[input.kind]} has no Statement array.`);
  }
  return list;
};

export const evaluate = (
  policies: PolicyInput[],
  request: EvaluationRequest,
): Evaluation => {
  const errors: string[] = [];
  const traces: StatementTrace[] = [];

  const context: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.context)) {
    context[key.toLowerCase()] = value;
  }

  for (const policy of policies) {
    const statements = parseStatements(policy, errors);

    statements.forEach((statement, index) => {
      const effect = /^deny$/i.test(String(statement.Effect ?? "")) ? "Deny" : "Allow";
      const reasons: string[] = [];

      const action = matchesAction(statement, request.action);
      const resource = matchesResource(statement, request.resource, policy.kind);
      const principal = matchesPrincipal(statement, request.principal, policy.kind);

      for (const [label, result] of [
        ["action", action],
        ["resource", resource],
        ["principal", principal],
      ] as const) {
        if (result === true) reasons.push(`${label} matches`);
        else reasons.push(String(result));
      }

      const matches = action === true && resource === true && principal === true;
      const { state, missing } = matches
        ? evaluateConditions(statement, context)
        : { state: "none" as ConditionState, missing: [] };

      traces.push({
        kind: policy.kind,
        sid: statement.Sid ?? `statement ${index + 1}`,
        effect,
        matches,
        reasons,
        condition: state,
        missingKeys: missing,
      });
    });
  }

  const applying = traces.filter((t) => t.matches && t.condition !== "unmet");
  const decided = (t: StatementTrace) => t.condition === "met" || t.condition === "none";

  // 1. Explicit deny, from anywhere, beats everything.
  const denies = applying.filter((t) => t.effect === "Deny");
  const firmDeny = denies.find(decided);

  if (firmDeny) {
    return {
      outcome: "denied",
      headline: "Denied by an explicit Deny",
      detail: `${POLICY_LABEL[firmDeny.kind]} statement "${firmDeny.sid}" denies this call. An explicit Deny cannot be overridden by any Allow, in any policy, however specific, so nothing else in this evaluation can change the answer.`,
      traces,
      errors,
    };
  }

  const conditionalDeny = denies.find((t) => t.condition === "unknown");

  // 2 and 3. An SCP and a boundary each have to allow, when supplied.
  for (const gate of ["scp", "boundary"] as const) {
    const supplied = policies.some((p) => p.kind === gate && p.text.trim() !== "");
    if (!supplied) continue;

    const allows = applying.filter((t) => t.kind === gate && t.effect === "Allow");
    if (allows.length === 0) {
      return {
        outcome: "denied",
        headline: `Denied: the ${POLICY_LABEL[gate].toLowerCase()} does not allow it`,
        detail:
          gate === "scp"
            ? "A service control policy is a ceiling, not a grant. Nothing in the organisation can exceed it, so an action it does not allow is denied however permissive the identity policy is."
            : "A permissions boundary is also a ceiling. The effective permissions are the intersection of the boundary and the identity policy, so an action outside the boundary is denied.",
        traces,
        errors,
      };
    }
  }

  // 4. An Allow from identity or resource policy.
  const identityAllow = applying.find(
    (t) => t.kind === "identity" && t.effect === "Allow" && decided(t),
  );
  const resourceAllow = applying.find(
    (t) => t.kind === "resource" && t.effect === "Allow" && decided(t),
  );

  const conditionalAllow = applying.find(
    (t) =>
      (t.kind === "identity" || t.kind === "resource") &&
      t.effect === "Allow" &&
      t.condition === "unknown",
  );

  const crossAccountSatisfied = identityAllow && resourceAllow;
  const allowed = request.sameAccount
    ? Boolean(identityAllow || resourceAllow)
    : Boolean(crossAccountSatisfied);

  if (allowed) {
    const source = identityAllow ?? resourceAllow!;
    const note = conditionalDeny
      ? " A Deny statement also matched but its condition could not be evaluated, so this answer holds only while that condition is false."
      : "";

    return {
      outcome: conditionalDeny ? "conditional" : "allowed",
      headline: conditionalDeny ? "Allowed, unless a Deny condition holds" : "Allowed",
      detail: `${POLICY_LABEL[source.kind]} statement "${source.sid}" allows it${
        request.sameAccount
          ? ""
          : ", and the other side allows it too, which a cross-account call requires"
      }.${note}`,
      traces,
      errors,
    };
  }

  if (conditionalAllow) {
    return {
      outcome: "conditional",
      headline: "Allowed only if the condition is met",
      detail: `${POLICY_LABEL[conditionalAllow.kind]} statement "${conditionalAllow.sid}" matches, and its condition could not be evaluated${
        conditionalAllow.missingKeys.length > 0
          ? `: no value was supplied for ${conditionalAllow.missingKeys.join(", ")}`
          : ""
      }. Supply that context key to get a definite answer.`,
      traces,
      errors,
    };
  }

  if (!request.sameAccount && (identityAllow || resourceAllow)) {
    return {
      outcome: "denied",
      headline: "Denied: only one side of a cross-account call allows it",
      detail: identityAllow
        ? "The identity policy allows it but no resource policy does. Across account boundaries both are required: the caller's account must permit the call and the resource's account must permit the caller."
        : "The resource policy allows it but the caller's identity policy does not. Across accounts both are required.",
      traces,
      errors,
    };
  }

  return {
    outcome: "denied",
    headline: "Denied by the implicit deny",
    detail:
      "No statement in any supplied policy allows this action on this resource. IAM denies by default, so an action nothing explicitly permits is refused, no error, just an AccessDenied.",
    traces,
    errors,
  };
};
