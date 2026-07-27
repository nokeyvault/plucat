# Blog queue

Raw material, not posts. These were the per-tool FAQ entries, removed from
the tool pages on 2026-07-27 because an accordion entry cannot rank for the
query it answers — Google dropped FAQ rich results for non-government sites
in August 2023, and a three-sentence answer buried on a tool page does not
compete with an established thread.

The content is still good. In the right format it is a blog post that can
earn the inbound link WHY.md is chasing. Ranked roughly by whether the
question is one people actually search for rather than one we invented.

`Tool.astro` still accepts a `faq` prop and renders it when non-empty, so
reinstating any of this on a page is passing the array back.

## aws-arn-decoder

**What is an ARN, exactly?**

An Amazon Resource Name: six colon-separated fields that uniquely identify one thing in AWS. arn, then the partition, the service, the region, the account id, and the resource. Fields that do not apply are left empty rather than omitted, which is why you see runs of colons in S3 and IAM ARNs.

**Why does my ARN have more than six colons?**

Because only the first five are separators. Everything after the fifth colon is the resource, and some services use a colon inside it: SNS topics and Step Functions state machines both do. The decoder splits on the first five only, which is what AWS does.

**Is a wildcard in an ARN valid?**

Yes, in a policy. arn:aws:s3:::my-app-*/* is a perfectly good Resource. It is not valid as an identifier for an actual resource, so the same string means different things depending on where it appears, and the decoder treats a * as a legitimate value rather than an error.

**Does it check the resource actually exists?**

No, and it cannot: that needs credentials for your account. This checks the shape, which catches the errors that are invisible in a review and silent at runtime. Whether the role named in a valid ARN exists is a question for the API.

**Is anything sent anywhere?**

No. It runs in this tab. ARNs name your accounts and resources, so a decoder that uploads them would be handing over a partial map of your estate.

**The path in my role ARN was flagged. Is that a problem?**

Not an error, but worth knowing. A role created at a path has that path as part of its identity, so a policy referencing the role without its path will not match it. It is a common surprise when roles are created by a provisioning tool that uses paths and referenced by hand-written policies that do not.

## base64-encode-decode

**Is base64 encryption?**

No. It is an encoding with no key and no secret: anyone can reverse it, as this page demonstrates. It exists to move bytes safely through channels that only handle text. A base64 string in a config file protects nothing.

**Why did another tool fail on my text?**

Almost certainly non-ASCII input. The browser's btoa works on bytes, not characters, and throws on anything above U+00FF. Encoding to UTF-8 first is the fix, and it is what this page does.

**What is URL-safe base64?**

The same encoding with dash and underscore in place of plus and slash, so the result survives being put in a URL or filename. Padding is usually dropped too. JWTs use it.

**Is my input uploaded?**

No, it runs here. Which matters, because base64 in the wild is usually credentials, certificates or tokens.

## cidr-calculator

**Why does AWS say 251 usable addresses in a /24 and not 254?**

AWS reserves five addresses in every subnet: the network address, the VPC router, the DNS server, one held for future use, and the broadcast address. Standard networking only reserves two, the network and broadcast. Azure reserves five as well, GCP four. The gap matters most on small subnets, where it is a large fraction of the total.

**What size should my VPC be?**

/16 is the largest allowed and there is rarely a reason to go smaller, since addresses in private space cost nothing and running out means rebuilding. The real decision is which /16, because that is what determines whether you can ever peer with anyone.

**Why does it warn about 10.0.0.0/16?**

Because it is the range in every tutorial and every default, which makes it the most likely block to already exist in a partner network, an acquisition, or another team's account. It is perfectly valid. It is just the most contended address space there is, and renumbering a live VPC is not a small job.

**Does it support IPv6?**

Not yet. IPv6 subnetting in the cloud works differently enough (fixed /56 and /64 allocations, no address scarcity, no NAT) that the useful questions are different ones. This is IPv4 only and says so rather than half-supporting it.

**Is anything sent to a server?**

No. It is arithmetic, done in this tab. Your internal address plan stays in the browser, which matters more than it sounds: a network diagram is a useful thing for an attacker to have.

## cron-expression-generator

**Why is the day of month capped at 28?**

Because 29, 30 and 31 do not exist in every month. A schedule on the 31st runs in seven months a year and silently does nothing in the other five, and nothing reports the missed runs. If you need the last day of the month, cron cannot express it: run daily and exit unless tomorrow is the 1st.

**Can I generate a schedule for Friday the 13th?**

No, and neither can cron. When day-of-month and day-of-week are both restricted, cron fires when either matches, so you would get the 13th of every month plus every Friday. The form deliberately does not offer the combination rather than producing something that looks right and is not.

**What timezone does the schedule run in?**

For a Kubernetes CronJob, UTC, unless you set spec.timeZone to an IANA name, which the generator does for you if you fill in the field. This is the most common reason a job runs an hour off, or at 2am instead of 2pm, and it needs Kubernetes 1.27 or later.

**Why suggest not scheduling on the hour?**

Because everyone schedules on the hour, so shared infrastructure sees a spike at :00 and cloud APIs throttle hardest at exactly those moments. Moving to an arbitrary minute costs nothing and spreads the load.

**Does the CronJob manifest actually run something?**

The container command is a placeholder you replace. Everything around it is filled in: image pull policy, resource requests, security context, restart policy, history limits and a writable /tmp, so what you get is a manifest that would pass review rather than a snippet you have to finish.

## cron-expression-parser

**Why are the times in UTC?**

Because that is what Kubernetes uses. A CronJob schedule is interpreted in UTC unless spec.timeZone names an IANA zone, and that default is the single most common reason a job runs an hour off, or at 2am instead of 2pm. Your browser's local time is shown next to each run so the difference is visible rather than assumed.

**What is the difference between 5 and 6 fields?**

The six-field form adds seconds at the front, and comes from Quartz, Spring and some Go libraries. Standard cron and Kubernetes take five fields starting at minutes, so pasting a six-field expression into a CronJob either fails validation or shifts every field by one position, which produces a schedule that is valid and wrong.

**Does it handle L, W and # ?**

No, and neither does Kubernetes. Those are Quartz extensions for things like the last weekday of the month. Standard cron cannot express them, so if you need one, run the job daily and exit early unless today qualifies.

**Why does it suggest not scheduling on the hour?**

Because everybody schedules on the hour. Shared infrastructure sees a spike at :00, jobs contend with each other, and cloud provider APIs throttle hardest at exactly those moments. Moving to an arbitrary minute like 7 or 23 costs nothing and spreads the load.

**Is my expression sent anywhere?**

No. Parsing and the run-time calculation happen in this tab.

## csp-evaluator

**Why does my policy fail when it has a long allowlist of domains?**

Because a host allowlist is not what stops XSS. If 'unsafe-inline' is present, an injected inline script runs regardless of which domains you listed. And if any allowlisted host serves a JSONP endpoint or a copy of a library with a known gadget, an attacker uses that host. The modern approach is a per-request nonce with 'strict-dynamic', which makes the allowlist irrelevant.

**What is a nonce and why is it better than a domain list?**

A random value generated per response, put in the header and on each script tag you intend to run. An injected script cannot guess it, so it does not execute — which holds no matter which origin the attacker controls. It has to be genuinely random and genuinely per-request; a nonce reused across responses is the same as no nonce.

**Should I use report-only first?**

Yes, almost always. Content-Security-Policy-Report-Only sends violation reports and blocks nothing, so you can find out what a strict policy would break before it breaks it for real users. Run it until the reports are clean, then serve the same value under the enforcing header name. This tool tells you which one you have pasted.

**Can you check my live site?**

No, and nothing in a browser can. Reading another origin's response headers is blocked by CORS, so a page like this cannot fetch your site and inspect it. Anything claiming to do that from the browser is really calling its own backend. Copy the header out of devtools or your config and paste it here.

**Is my policy uploaded?**

No, evaluation runs in this tab. A CSP names your CDNs, analytics vendors and internal hostnames, which is a reasonable map of your stack.

## dockerfile-linter

**Is this Hadolint?**

No. Hadolint is written in Haskell and does not run in a browser, so these rules are our own. They are chosen on one criterion: does getting this wrong cost real time or real money later. That means no style opinions about instruction order, and a lot of attention to the handful of mistakes that produce a container which cannot be stopped cleanly or an image with a credential in it. Run Hadolint in CI as well — it catches more, and it can see your whole repository.

**Why does it care about shell form so much?**

Because the symptom is so far from the cause. A container that takes exactly thirty seconds to stop, drops connections during a deploy, and never runs its shutdown handler looks like an application bug. It is one character of Dockerfile syntax. It is the finding on this page most likely to be new to an experienced engineer.

**Does it understand multi-stage builds?**

Yes. Stages are parsed separately and the rules about the shipped image — USER, CMD, HEALTHCHECK — are applied only to the final stage, since nothing from an earlier one survives except what you COPY out of it. Base image pinning is checked on every stage, because a build stage that drifts still changes your output.

**Is my Dockerfile uploaded?**

No. Parsing and every rule run in this tab. Dockerfiles routinely contain internal registry hostnames, build arguments and occasionally credentials, none of which should go to a stranger's server.

**It did not flag something I know is wrong.**

The rules only fire on what is literally in the file. Anything behind a build argument or a variable is invisible here, and a rule that guessed would produce findings about an image it cannot see. That trade is deliberate and it is the same one every tool on this site makes.

## hash-generator

**Why does this give a different hash than sha256sum?**

Almost always the trailing newline. echo hello | sha256sum hashes seven bytes, because echo appends a newline; printf hello | sha256sum hashes five. This page hashes exactly what you paste and tells you which one you did, so you can match either.

**Can you decrypt or reverse a hash?**

No, and neither can anything else. A digest is the same length whatever went in, so the input is not recoverable from it even in principle. What lookup sites do is hash millions of common inputs in advance and check whether yours is one of them, which works for password and hunter2 and nothing more.

**Is MD5 still safe for checksums?**

For catching accidental corruption, yes, and that is why it survives in ETags and package manifests. For anything where someone might want two different files to have the same hash, no: collisions have been practical since 2004 and take seconds now. Use SHA-256 if an adversary is in the picture.

**Should I hash passwords with SHA-256?**

No. Fast is the wrong property: a GPU tries billions of SHA-256 candidates a second against a stolen database, and unsalted digests are identical for identical passwords, so one crack breaks every account that shared it. Use bcrypt, scrypt or Argon2id, which are deliberately slow and salted per user.

**Is my input uploaded?**

No, it is hashed in this tab. Which is the point: the digests come from your browser's own crypto, so hashing something confidential does not involve trusting us with it.

## iam-policy-analyzer

**Is my policy sent to a server?**

No. The analysis is JavaScript running in this tab. Nothing is uploaded, which is the point: an IAM policy is a map of what your credentials can reach, and it is not something to paste into a stranger's backend.

**What kinds of policy can I paste?**

Identity policies, resource policies such as an S3 bucket policy or KMS key policy, and role trust policies. Statements carrying a Principal are recognised as resource policies and get the trust-specific checks.

**It flagged Resource "*" but the action does not support resource-level permissions.**

That case is reported at low severity with a note saying exactly that. Many Describe and List operations genuinely cannot be scoped, so the finding is there to make you confirm the enumeration is acceptable, not to tell you it is wrong.

**How do I actually write a tighter policy?**

Start from real usage rather than from guesswork. IAM Access Analyzer generates a policy from the last 90 days of CloudTrail activity for a role, which gets you a working baseline. Paste the result back in here to see what it still leaves open.

**Does this tell me who can reach a specific resource?**

No. That question needs the whole account: every identity policy, every resource policy, every SCP and permissions boundary, and the trust graph between roles. This reads one document at a time.

**What does the scanner add?**

It reads every policy in the connected account together, along with credential age, unused permissions, users without MFA and roles nobody has assumed in months, and it prices the risk alongside the cost findings from the same pass.

## iam-policy-evaluator

**How is this different from AWS's Policy Simulator?**

The simulator evaluates against your real account: it reads the policies actually attached, so it knows things this cannot. It also requires an account, credentials and permission to call iam:SimulatePrincipalPolicy, which means you cannot use it to reason about a policy in a pull request or one a colleague pasted into Slack. This evaluates whatever you give it, in your browser, before any of it exists.

**Is it accurate?**

For the evaluation logic, yes: deny precedence, NotAction and NotResource, wildcards, SCPs, permissions boundaries and the cross-account rule are all implemented as AWS documents them, and each is covered by a test. What it cannot know is your account — resource ownership, session policies, service-specific quirks like S3 ACLs or KMS grants, and organisation structure. Treat a denied result as reliable and an allowed result as 'nothing in these documents prevents it'.

**Why did it say conditional instead of allowed?**

Because a statement that matched has a condition it could not resolve — either you did not supply a value for the context key, or the operator is one it does not implement. Add the key under condition context and you get a definite answer. This is deliberate: silently treating an unresolvable condition as satisfied would turn a maybe into a confident yes.

**Do I need to fill in every policy box?**

No. Most questions need only the identity policy. Add a resource policy when the resource has one, which for S3, KMS, SQS and SNS it usually does. Add an SCP or a permissions boundary only if one applies — leaving them blank means they are not considered, rather than being treated as denying everything.

**Are my policies uploaded?**

No. Evaluation runs entirely in this tab. IAM policies name your accounts, roles, buckets and internal services, which together are a map of your estate, and none of that should be pasted into somebody else's backend.

## json-validator

**Why does my large number change?**

Because JSON numbers are doubles. Above 2^53 minus 1 there are integers a double cannot represent, so the parser picks the nearest one it can. This is why APIs that hand out 64-bit ids, including X and Discord, send them as strings. Quote the value and the problem disappears.

**Is my JSON uploaded?**

No. Parsing and formatting run in this browser tab. Nothing is transmitted or stored.

**Can I use comments in JSON?**

No. JSON has no comment syntax at all, which is the main reason config files end up in YAML or TOML. JSON5 and JSONC add them, and neither is what a strict parser accepts.

**Why is a trailing comma an error?**

Because the specification says so. JavaScript, Python and HCL all allow it, which is exactly why it turns up in JSON so often. It is the single most common reason a hand-edited JSON file fails to load.

## jwt-decoder

**Is it safe to paste a real token here?**

Safer than anywhere that does it server-side, which is most JWT sites. Everything runs in this tab: the token is never sent anywhere, and closing the page is all the cleanup there is. That said, a live access token is a live credential, so if you have already pasted one into a site that decodes on its server, treat it as leaked and get a new one.

**Can you verify the signature?**

No, and that is deliberate rather than unfinished. Verifying properly means fetching the issuer's JWKS endpoint over the network, which this site does not do. Checking against a key you paste in yourself would be technically possible and would answer a question nobody has, so it is left out rather than half-done. Verify server-side, with a library that pins the expected algorithm and issuer.

**Why does my token say it is expired when it just worked?**

Usually clock skew, or exp emitted in milliseconds instead of seconds. Both are flagged here. Compare iat and exp in the timestamp table: if the gap is not the lifetime you configured, the issuer is the thing to look at.

**Is a JWT encrypted?**

No. A signed JWT is protected against tampering, not against reading. If you need the contents hidden, that is JWE, which has five segments instead of three and cannot be decoded without the key — this page will tell you when you paste one.

**Why can I not revoke a JWT?**

Because the whole point is that the verifier does not have to ask anyone. Once issued, a token is valid until it expires, so the exp you set is the real blast radius of a leak. That is why long lifetimes are flagged here as a finding rather than a preference.

## kubernetes-rbac-viewer

**What should I paste?**

Roles, ClusterRoles, RoleBindings and ClusterRoleBindings together, separated by --- if they are in one file. kubectl get roles,clusterroles,rolebindings,clusterrolebindings -A -o yaml gives you everything at once, though that is a large paste on a real cluster and you may prefer to narrow it to one namespace.

**Why does it say a binding references something it cannot find?**

Because the role is not in what you pasted. Usually that is a built-in like cluster-admin, edit or view, which exist in every cluster and are not in your manifests. Paste the built-in too if you want its rules resolved. It can also mean the reference is broken, in which case the binding grants nothing — and note that roleRef is immutable, so fixing a typo means deleting and recreating the binding.

**Does this see everything a subject can do?**

Only what you paste. A subject may hold more through bindings elsewhere, through group membership your manifests do not describe, or through the aggregated ClusterRoles the API server builds automatically. Read a finding as 'this input grants at least this much', never as a complete picture of the subject's access.

**Why is creating a pod flagged so highly?**

Because creating a pod means choosing its service account, its volumes and its security context. The holder can mount any Secret in the namespace, run as a more privileged identity, or ask for a privileged container with the host filesystem attached. It is the most under-rated permission in Kubernetes, and denying pods while allowing Deployments achieves nothing since a Deployment creates pods.

**Is my RBAC uploaded?**

No, it is resolved in this tab. RBAC manifests are a map of who can do what in your cluster, which is exactly the document an attacker would most like to read.

## kubernetes-resource-calculator

**Why is my cluster full at 15% utilisation?**

Because the scheduler places pods by their requests, not by what they use. If your workloads request far more than they consume, the nodes fill up with reservations while the CPU graphs stay flat. That gap is the single biggest source of waste in most Kubernetes bills, and this page is how you measure it: compare the reserved total here against what your metrics say is actually used.

**Should I set CPU limits at all?**

It is genuinely contested. Limits protect neighbours from a runaway container, and they also throttle a well-behaved one that briefly needs headroom. Many teams run with CPU requests and no CPU limits, relying on requests for fair scheduling, and reserve limits for workloads they do not trust. Memory is different — it is not compressible, so there is no throttling, only killing, and a memory limit is worth having.

**What should the request be?**

Roughly the p90 of observed usage, not the peak and not a guess. Set it from metrics rather than from the number that made the pod stop crashing. Vertical Pod Autoscaler in recommendation mode will produce these figures from real traffic without changing anything.

**How accurate is the node count?**

It is a floor, not a plan. It assumes 10% of each node is reserved for the kubelet, the OS and system daemons, and it ignores DaemonSets that run on every node, pod topology constraints, anti-affinity rules and the fact that a pod cannot be split across nodes. Real bin-packing needs more nodes than the arithmetic suggests, never fewer.

**Are my manifests uploaded?**

No. Parsing and every calculation run in this tab.

## kubernetes-secret-decoder

**Is my Secret uploaded anywhere?**

No, and this is the tool where that matters most. Decoding happens in this browser tab with no network request at all. Every other decoder you find by searching is a form that posts your credentials to somebody's server, and the whole point of a Secret is that this should never happen.

**Why does Kubernetes use base64 if it is not secure?**

Because Secret values are arbitrary bytes, and YAML needs them to be printable text. base64 solves an encoding problem, not a security one. The confusion is understandable and expensive: it is why Secrets end up committed to public repositories, on the assumption that the encoding is doing something.

**So how do I actually protect a Secret?**

Three separate things. Keep the plaintext out of git entirely, with Sealed Secrets, External Secrets Operator or a cloud secret store via the CSI driver. Turn on encryption at rest for etcd, or the values sit in the datastore in the clear. And restrict get and list on Secrets in RBAC, because anything that can list Secrets in a namespace holds every credential in it.

**Can I encode as well as decode?**

Not from this page, deliberately. Encoding a value to paste into a manifest is the workflow worth breaking rather than smoothing, since the result belongs in a secret store instead. The Kubernetes YAML Generator on this site emits a secretKeyRef and no Secret object for the same reason.

**It flagged a JWT that looks unchanged.**

A JWT is itself base64, so decoding a base64-wrapped JWT gives you something that still looks encoded. That is expected. Worth checking its expiry while you are here: service account tokens created this way used to have none at all.

## kubernetes-yaml-generator

**Is anything sent to a server?**

No. The generator is JavaScript running in this tab, like the rest of these tools. Your image names, hostnames and variable names stay in the browser.

**How do I know the output is actually valid?**

Because it is checked in front of you. Every time the form changes, the generated manifest is run through our own Kubernetes YAML Validator, and the strip under the output reports what it found. If we ever generate something our own validator objects to, you will see it before you copy it.

**Why are there no Secret objects in the output?**

Deliberate. Marking a variable as Secret generates a secretKeyRef pointing at a Secret you create separately. Writing the value into the manifest would put it in git, and base64 is an encoding rather than encryption, so it protects nothing.

**Why is the CPU limit empty by default?**

A CPU limit throttles the container even when the node has spare capacity, which shows up as unexplained latency. Requests are what the scheduler needs. Memory limits are the ones worth setting, because memory is not compressible and a leak takes the node's other pods with it.

**Can I generate a Helm chart or Kustomize overlay?**

Not yet. This produces plain manifests you can commit, or use as the base a kustomization patches. It is meant as the correct starting point rather than a packaging tool.

**Are these defaults right for my workload?**

They are right often enough to start from, and every one of them is a decision you would otherwise make by forgetting to make it. The resource numbers in particular are placeholders: replace them with what you actually observe, ideally the p95 over a week.

## kubernetes-yaml-validator

**Does this send my manifests anywhere?**

No. Parsing and every check run in your browser. Nothing is transmitted, logged or stored, which matters here because manifests routinely contain Secret objects and internal hostnames.

**My file is valid YAML but kubectl still rejects it.**

Then the problem is schema rather than syntax, and this tool checks the parts that are the same on every cluster: apiVersion, kind, names, and pod template structure. For full schema validation against one specific cluster version, kubeconform is the right tool and pairs well with this one.

**Does it validate against the real Kubernetes OpenAPI schema?**

No, and that is deliberate. Doing it properly means shipping megabytes of schema and being wrong about which cluster version you run. What it does instead is answer the question that has one right answer regardless of version: is this valid YAML, and if not, exactly where.

**Can I paste a multi-document file?**

Yes. Documents separated by --- are checked individually and findings are attributed to the object they came from. Helm output works too, as long as you paste rendered YAML rather than templates, since an unrendered {{ .Values.x }} is not valid YAML.

**Why does it complain about NO and yes and 0644?**

Because YAML 1.1 parsers, which is what Kubernetes uses, read those as a boolean, a boolean and the number 420. The file is valid, and the value your application receives is not the one you typed. The Norway country code is the famous case, and file modes are the one that quietly changes permissions.

**What does the Use this button do?**

It replaces the editor content with the cleaned-up version and re-runs the check, so you can watch the whitespace findings disappear. The clean-up is whitespace only: tabs become spaces, trailing spaces go, line endings normalise. Your comments, key order and quoting are untouched, which is why it does not reformat through the parser.

## s3-bucket-policy-analyzer

**Does this tell me if my real bucket is public?**

It tells you what this policy grants. That is not the whole answer: account and bucket level public access blocks override a policy, and object ACLs can grant access a policy never mentions. A policy that grants public read with the block turned on is not public today, and is exposed the moment somebody turns the block off, which is why it is still reported.

**Why can't it just check the bucket for me?**

A browser cannot. It has no credentials for your account, and it cannot probe the bucket over the network either, because cross-origin rules block reading the response, so any result would be a guess. Anything claiming otherwise from a web page is either wrong or asking for your keys.

**Is my bucket policy uploaded?**

No. Parsing and every rule run in this tab. A bucket policy names your accounts, roles and buckets, which is a map of your estate and not something to paste into a stranger's backend.

**What about ACLs and public access block settings?**

This reads bucket policies. ACLs are a legacy mechanism that AWS now disables by default with object ownership set to bucket owner enforced, and if you can turn them off you should. Public access blocks are four booleans rather than a document, and they are worth turning on at the account level whatever your policies say.

**It flagged my CloudFront policy.**

If the Service principal is cloudfront.amazonaws.com with no aws:SourceArn condition, that is a real finding: any CloudFront distribution in any AWS account can read the bucket, not only yours. Add the condition pinning it to your distribution ARN.

**How do I write a better one?**

The S3 Bucket Policy Generator on this site produces one from a short form, with the HTTPS and encryption guardrails included, and pipes its output back through this analyzer so you can see the result before you copy it.

## s3-bucket-policy-generator

**How do I know the generated policy is safe?**

You do not have to take our word for it. Every change is piped straight through the S3 Bucket Policy Analyzer on this site, and the strip under the policy reports what it found. Choose public read and you will see it reported as public, immediately, on our own page.

**Why is HTTPS-only on by default?**

S3 accepts plain HTTP as well as HTTPS, and never tells you when a client uses it. The only way to know is to deny it, and there is no real cost to doing so: every modern SDK and browser uses TLS anyway. It is one of the few settings where the safe option has no downside.

**What is the difference between requiring SSE-KMS and just encrypting?**

S3 encrypts everything at rest by default now, so data is protected either way. Requiring SSE-KMS is about being able to say which key protects it, and being able to rotate and revoke that key. On regulated data that is the question an auditor asks, and the default AWS-owned key has no answer.

**Why does the CloudFront option need a distribution ARN?**

Without it, the policy grants read to the CloudFront service principal generally, which means any distribution in any AWS account can pull from your bucket. The aws:SourceArn condition is what pins it to yours. The generator warns when you leave it blank rather than quietly emitting the weaker policy.

**Can I generate an IAM identity policy instead?**

Not from this page. A bucket policy says who may reach the bucket; an identity policy says what a role may do. For the second, write it and paste it into the IAM Policy Validator on this site to see what it really grants.

**Is anything sent to a server?**

No. The generator and the analyzer both run in this tab, so your bucket names, account ids and distribution ARNs stay in the browser.

## terraform-scanner

**Is my Terraform code uploaded anywhere?**

No. The parser, the formatter and every rule are JavaScript running in your browser tab. There is no request to a server, no analytics event carrying your input, and nothing stored. You can disconnect from the network and it still works.

**Is this the same as terraform validate?**

No. terraform validate checks your configuration against the real provider schemas, so it knows that aws_s3_bucket has no argument called publicly_accessible. That needs a provider download and an initialised working directory. This checks the structure of the file itself: whether it parses, and whether it is formatted the way terraform fmt would write it. Use both.

**Does the formatter match terraform fmt exactly?**

For the things people notice, yes: indentation, assignment alignment, tabs, trailing whitespace and the final newline. It does not rewrap long expressions or reorder anything, and it never touches your comments. If the output differs from real terraform fmt on your file, the file is the thing worth trusting, so run fmt.

**Which providers does it understand for the security checks?**

AWS, Azure (azurerm) and Google Cloud, which covers the resource types most Terraform repositories are made of. Resources from other providers still get the syntax and formatting checks; they are simply not evaluated by the security and cost rules.

**Why did it miss something I know is wrong?**

The rules only fire on literal values. If a setting comes from a variable, a local, a module input or an interpolation, the scanner cannot see the value and stays quiet rather than guessing. That is a deliberate trade: a public tool that invents findings about infrastructure it cannot see is worse than one that says less.

**Can I scan a whole repository or a module?**

Paste or drop one file at a time. Cross-file relationships are only resolved within what you paste, so a bucket in one file and its public access block in another will show as a missing block. Concatenating the files first gives an accurate result.

**How is this different from running a scan on my account?**

Terraform describes what you intended to create. A scan of the account describes what exists: resources created by hand, drift since the last apply, snapshots and volumes nobody claimed, and what every one of them costs per month. The two answer different questions and you want both.

**Does it replace tfsec, Checkov or Trivy?**

No, and it is not trying to. Those belong in CI with a policy file and an exception process. This is the fast answer when you have a file in front of you and want to know whether it is safe to apply.

## unix-timestamp-converter

**Seconds or milliseconds?**

Depends entirely on what produced it. Go, Python, Postgres and most Unix tooling emit seconds. Java, JavaScript and Kafka emit milliseconds. A JWT exp claim is seconds, and passing it a millisecond value is a very common bug that produces a token valid for 50,000 years.

**Why does my timestamp show 1 January 1970?**

Because the number is small, which almost always means a duration was mistaken for a point in time, or a millisecond value was divided by 1000 twice.

**What timezone is used?**

Everything is computed in UTC and shown again in this browser's timezone, so any difference between the two is visible. If a date string has no offset, the tool says it assumed local time, because that assumption is where most timezone bugs start.

**Can I convert dates before 1970?**

Yes, they are negative timestamps. Be careful storing them that way: plenty of libraries and databases reject or wrap negative epoch values, so historical dates are better kept as an ISO string or a real date type.

## uuid-generator

**Should I use v4 or v7?**

v7 if the UUID will be a database primary key, v4 for everything else. Random v4 values insert all over a B-tree index rather than at the end of it, which fragments pages and gets slower as the table grows. v7 values arrive in roughly time order, so inserts append. The cost is that a v7 leaks when it was created.

**Can two UUIDs collide?**

Not in practice for v4. There are 122 random bits, so you would need to generate about a billion a second for 85 years to reach a 50% chance of a single collision. If you are seeing duplicates, something is reusing a seed or copying a value, not losing a lottery.

**Is v7 an approved standard?**

Yes. Versions 6, 7 and 8 were standardised in RFC 9562 in 2024, which replaced the old RFC 4122. Language and database support is still catching up, which is why a generator that offers v7 is still worth having.

**Are two UUIDs generated in the same millisecond ordered correctly?**

Not by this page. Within one millisecond the remaining bits are random, so their relative order is arbitrary; across milliseconds the ordering is exact. A server-side library that keeps a counter can be stricter, and if you need a total order within a millisecond you want that rather than this.

**Are these generated on your server?**

No. They are generated in your tab by your browser's own crypto, which means they have never existed anywhere else and were never transmitted. Reload the page and they are gone.

## vpc-subnet-planner

**How big should each subnet be?**

Bigger than you think, because addresses in private space cost nothing and running out means rebuilding. The trap is EKS: pods take IPs from the subnet, so a node running fifty pods consumes fifty addresses, and a /27 disappears under a single node. If Kubernetes is anywhere in the plan, /22 or /21 per subnet is not excessive.

**Why leave part of the VPC unallocated?**

Because the alternative is renumbering. Subnet ranges cannot be changed in place, so adding a fourth availability zone to a VPC with no free space means creating new subnets somewhere awkward, or rebuilding. Leaving half the VPC free costs nothing and buys you the next two years of changes.

**Do I need a database tier?**

Not always, but it is cheap to have. It is a subnet group with no route to the internet at all, which means a compromised application server cannot exfiltrate the database over the internet even if it can reach it. RDS requires two in different availability zones before it will accept a subnet group.

**One NAT gateway or one per zone?**

One per zone survives an availability zone failure; one shared costs less and does not. They are billed hourly plus per GB processed, so on a three-zone VPC the resilient option is three times the base cost. Our scanner reports NAT gateway spend against actual traffic, which is usually how teams discover they are paying for three and using one.

**Is the plan sent anywhere?**

No. The arithmetic and the validation both run in this tab. An address plan is a map of your network, which is a useful document for the wrong person to have.

## yaml-json-converter

**Is the conversion lossless?**

Neither direction is completely. YAML to JSON loses comments, anchors and the document separator. JSON to YAML preserves the data but changes how a future reader could misinterpret it, which is why risky strings come back quoted.

**What happens to a multi-document YAML file?**

It becomes a JSON array, because JSON has no equivalent of the --- separator. Anything expecting a single object will reject that, so the tool says so rather than letting you find out.

**Why are some strings quoted in the YAML output?**

Because they would not survive the round trip otherwise. A JSON string holding no, or true, or null becomes an actual boolean or null in a YAML 1.1 parser. Quoting keeps it a string.

**Is my data sent anywhere?**

No. Both parsers run in this browser tab.

## yaml-validator

**Why is a tab an error and not just bad style?**

Because the YAML specification forbids tabs in indentation outright, in every version. The parser stops, and the error it reports is often blamed on the line above. It is the one whitespace rule in YAML that is not a preference.

**What is the Norway problem?**

In YAML 1.1, the unquoted value NO is the boolean false. So a country list with Norway in it loses Norway. The same applies to yes, on, off, y and n. YAML 1.2 fixed it, and plenty of widely used parsers still implement 1.1, so quoting is the only reliable answer.

**Does this validate against a schema?**

No, it checks the YAML itself. For Kubernetes manifests, the Kubernetes YAML Validator on this site adds API-version, naming and pod-security checks on top.

**What does Use this do?**

Replaces the editor content with the cleaned-up version and re-runs the check. The clean-up is whitespace only: tabs become spaces, trailing spaces go, line endings normalise. Comments, key order and quoting are untouched, which is why it does not reformat through the parser.
