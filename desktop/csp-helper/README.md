# Android Spider helper

This directory contains MacBox's Java 17 compatibility helper for TVBox/FongMi
`type=3` entries whose API is `csp_ClassName`. Explicit `api=*.js` entries remain
on the QuickJS runtime even when they also carry a `jar` metadata field.

## Build and test

From `desktop/`:

```sh
npm run build:csp
npm run test:csp
```

The build requires a Java 17 JDK (`JAVA_HOME`, or `MACBOX_CSP_JAVA_HOME`) and
uses `unzip` on Unix or `tar` on Windows. It downloads pinned build dependencies,

- `target/macbox-csp-helper.jar` and `target/lib/` — packaged by electron-builder;
- `target/csp-fixture.jar` and `target/csp-oversized-fixture.jar` — generated from
  repository-owned test sources and excluded from the app.

No third-party Spider or generated binary is checked into the repository. The
normal unit-test run skips the real-DEX group when the generated fixture is
absent; `npm run test:csp` always builds it and is the required csp verification.

## Runtime boundary

Concurrent identical home calls without cancellation signals share one operation.
Downloads in progress can be shared within one site and proxy configuration.
After a successful helper call, the service can keep one remote JAR in memory
for up to two minutes from download, respecting shorter server limits and
no-store, no-cache or private responses. Reuse requires a matching site,
URL, declared MD5 and proxy. Each call still checks the declared MD5, writes
a fresh temporary copy and starts a new helper process with a minimal environment,
a Java heap limit, a deadline and host-side cancellation. The helper checks the DEX
header, rejects native libraries, converts DEX with the maintained dex2jar fork,
recomputes ASM stack frames using the converted JAR's full class hierarchy, and
loads only the requested CatVod Spider class. Java 17's security manager denies
converted code direct files, sockets, process execution, new threads,
environment/system properties, native libraries and private reflection. A pinned
Gson jar receives seven build-time ASM observation hooks (four reflection-target
and three annotation-type observations); the permission gate uses the actual
reflected class and exact adjacent Gson frames to permit converted models'
constructors and fields, plus ArrayList/LinkedHashMap/HashMap public no-args
constructor lookups for concrete collection fields. Collection fields/accessibility overrides,
direct converted-code reflection and all other host/JDK private reflection remain
denied. The TypeToken property check uses Gson's strict default without exposing
system properties. Gson's runtime annotation parser is initialized by host code before sandbox
installation. If the JDK still lazily creates a proxy for a converted model's host
`SerializedName` annotation, only that annotation's exact `AnnotationParser`/`Proxy`
definition, generated-constructor accessibility and instantiation paths are allowed;
direct or arbitrary-interface proxy creation by converted code remains denied.
Privileged JDK callbacks do not hide converted frames from this check. Converted standard
output is discarded so it cannot forge helper protocol messages. The real-DEX test
fixture attempts each privileged operation, including `EventHandler.doPrivileged`
and thread creation, and verifies rejection.

Network access exposed through the compatibility `OkHttp` class is a JSON-lines
callback to the Electron main process. The host permits only public HTTP(S)
addresses, resolves and rejects every private DNS candidate, pins the validated
addresses to the connection, revalidates every redirect, limits
headers/body/request counts and response sizes, and never forwards MacBox cloud
credentials. Playback media and HLS XHR requests use a token-protected loopback
proxy whose upstream connections use the same pinned Node transport; Chromium
never performs an unchecked second DNS resolution for those upstream URLs.

This is **process and Java-permission isolation, not a hypervisor**. A malicious
JAR still runs after the user explicitly enables that individual source. Do not
treat the helper as a guarantee against every JVM/converter vulnerability.
Java 21+ is deliberately not accepted for this SecurityManager-based runtime.

## Compatibility limits

An object-valued `ext` is passed as JSON. A bare site origin and the remote
configuration URL used by `csp_Bili` are passed to the rule as addresses.
Requests from the rule still go through the same restricted bridge. Empty
optional home results can trigger the first-category fallback, but a blank
result after a failed bridge request reports the failure.

If a DEX method exceeds the JVM bytecode limit, the helper emits a method
that throws an explicit conversion error on use. Other methods can still
load. File conversion errors stop the operation.

The helper currently implements the core Spider model and a small set of common
Android/CatVod classes. It does not provide Android UI, DRM, native `.so` loading,
arbitrary sockets/files/processes, persistent Android `SharedPreferences`, or a
complete Android framework. Real third-party sources can still require additional
compatibility methods; unsupported behavior must fail visibly rather than fall
back to unrestricted host execution.
