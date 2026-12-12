#!/usr/bin/env -S npx tsx
/*
 * Echo LiveKit patch: connects the element-web / element-call bundle to the
 * Echo server's LiveKit backend (Echo-server docs/livekit-client-integration.md).
 *
 * Five changes, applied to the extracted webapp bundle ("deploy" directory):
 *
 *  1. Token endpoint — MatrixClient._unstable_getLivekitToken (5 copies):
 *     POST /_matrix/client/unstable/org.echoserver.livekit/token instead of the
 *     MSC4195 endpoint, request body reduced to the Echo contract
 *     ({ room_id, call_id? }), and the response normalised to
 *     { ...res, jwt: res.access_token ?? res.jwt } so every downstream consumer
 *     that expects { jwt } keeps working while url/room/identity/expires_at
 *     flow through as well.
 *
 *  2. Transport discovery — Echo's /versions does not advertise
 *     org.matrix.msc4143, so getRTCTransports() always fails. The element-call
 *     session options' fallbackTransport is patched to a static
 *     { type: "livekit", url: "wss://echo-6n67ludd.livekit.cloud" }, which the
 *     transport kind selector routes into the csApi (token) flow.
 *
 *  3. E2EE gate — force PER_PARTICIPANT in useRoomEncryptionSystem even for
 *     rooms without an m.room.encryption state event, so media E2EE is on for
 *     every Echo call (doc §4). The SHARED_KEY (password) branch is untouched.
 *     NOTE: calls with vanilla Element clients will not decrypt media — the
 *     Echo ecosystem is Echo-only.
 *
 *  4. Key size — RTCEncryptionManager.generateRandomKey() 16 → 32 bytes to
 *     match the doc's 32-byte room key.
 *
 *  5. Participant identity filter — mediaFor() filters LiveKit participants by
 *     MSC4195 backendIdentities, which never match Echo's 32-char hex
 *     identities, so the call screen renders nothing (no remote tiles, no
 *     local preview). Accept /^[0-9a-f]{32}$/ identities as well — same fix
 *     as Android's ElementCallAssetPatcher (echo commit 7da9dc78).
 *
 * Applied automatically by fetch-package.ts before webapp.asar is packed, or
 * standalone:
 *   tsx scripts/echo-livekit-patch.ts <deployDir>
 *
 * Idempotent: re-running reports "already patched". Throws when a pattern is
 * missing and no patch marker is present (bundle drift after an element-web
 * update) so a broken integration can never ship silently.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const LIVEKIT_WS = "wss://echo-6n67ludd.livekit.cloud";
const TOKEN_PATH = "/org.echoserver.livekit/token";

type Rule = {
    /** Human-readable label used in log output. */
    label: string;
    /** Must be a global regex. */
    pattern: RegExp;
    /** Replacement (string or function); functions receive the regex groups. */
    replace: string | ((...args: any[]) => string);
    /** Text that must exist once patched — used for idempotency checks. */
    marker: string;
};

/**
 * R1: retarget MatrixClient._unstable_getLivekitToken.
 *
 * Matches `return await this.http.authedRequest(<method>, "/rtc/livekit/get_token",
 * <query>, <body>, { prefix: `<prefix>/io.element.msc4195` });` in all five
 * copies (readable in 3299/4885, beautified in 8546, minified in the two
 * widget workers). The prefix suffix is stripped so the final URL is
 * /_matrix/client/unstable/org.echoserver.livekit/token; the body is rebuilt
 * to the Echo contract; the response gains `jwt` for MSC4195-shaped consumers.
 * The delegateDelayedLeave call (same msc4195 prefix, different path) never
 * matches because the pattern is anchored on the get_token path.
 */
const TOKEN_ENDPOINT_RULE: Rule = {
    label: "token-endpoint",
    pattern:
        /return await this\.http\.authedRequest\(([^,]+),\s*(["'`])\/rtc\/livekit\/get_token\2,\s*(undefined|void 0),\s*([\w$]+),\s*\{\s*prefix:\s*`([^`]*)`\s*\}\s*\)\s*;?/g,
    replace: (_m, method, _quote, query, bodyVar, prefixTpl) => {
        const prefix = prefixTpl.replace(/\/io\.element\.msc4195$/, "");
        return (
            `const res = await this.http.authedRequest(${method}, "${TOKEN_PATH}", ${query}, ` +
            `{ room_id: ${bodyVar}.room_id, ...(${bodyVar}.call_id ? { call_id: ${bodyVar}.call_id } : {}) }, ` +
            `{ prefix: \`${prefix}\` }); ` +
            `return { ...res, jwt: res.access_token ?? res.jwt };`
        );
    },
    marker: TOKEN_PATH,
};

/**
 * R2/R3: static Echo transport fallback (host copy in 8546.js, widget copy in
 * index-CqnG6OLe.js). An object with `url` and without `livekit_service_url`
 * is classified as kind "csApi" → getSFUConfig → token endpoint above.
 */
const HOST_TRANSPORT_RULE: Rule = {
    label: "fallback-transport (host)",
    pattern:
        /fallbackTransport:\s*t\.livekit\s*&&\s*\{\s*type:\s*"livekit",\s*livekit_service_url:\s*t\.livekit\.livekit_service_url\s*\}/g,
    replace: `fallbackTransport: { type: "livekit", url: "${LIVEKIT_WS}" }`,
    marker: `fallbackTransport: { type: "livekit", url: "${LIVEKIT_WS}" }`,
};

const WIDGET_TRANSPORT_RULE: Rule = {
    label: "fallback-transport (widget)",
    pattern:
        /fallbackTransport:\s*t\.livekit\s*&&\s*\{\s*type:\s*[`"']livekit[`"'],\s*livekit_service_url:\s*t\.livekit\.livekit_service_url\s*\}/g,
    replace: `fallbackTransport:{type:"livekit",url:"${LIVEKIT_WS}"}`,
    marker: `fallbackTransport:{type:"livekit",url:"${LIVEKIT_WS}"}`,
};

/**
 * R4/R5: force PER_PARTICIPANT in useRoomEncryptionSystem. Replaces only the
 * inner `hasEncryptionStateEvent() ? PER_PARTICIPANT : NONE` arm with a
 * constant, keeping the outer room-exists guard and the SHARED_KEY (password)
 * branch intact: `a ? (password ? SHARED : PER_PARTICIPANT) : NONE`.
 */
const WIDGET_E2EE_GATE_RULE: Rule = {
    label: "e2ee-gate (widget)",
    pattern: /a\.hasEncryptionStateEvent\(\)\s*\?\s*\{\s*kind:qk\.PER_PARTICIPANT\s*\}\s*:\s*\{\s*kind:qk\.NONE\s*\}/g,
    replace: `{kind:qk.PER_PARTICIPANT}`,
    marker: `secret:i}:{kind:qk.PER_PARTICIPANT}`,
};

const HOST_E2EE_GATE_RULE: Rule = {
    label: "e2ee-gate (host)",
    pattern:
        /a\.hasEncryptionStateEvent\(\)\s*\?\s*\{\s*kind:\s*Mb\.PER_PARTICIPANT\s*\}\s*:\s*\{\s*kind:\s*Mb\.NONE\s*\}/g,
    replace: `{ kind: Mb.PER_PARTICIPANT }`,
    marker: `} : { kind: Mb.PER_PARTICIPANT }`,
};

/**
 * R6: RTCEncryptionManager.generateRandomKey() 16 → 32 bytes. The minified
 * bodies differ slightly (/* @__PURE__ *\/ comment, spacing), so the pattern
 * tolerates those; the marker is the exact patched head per file.
 */
const KEY_SIZE_PATTERN =
    /(generateRandomKey\(\)\s*\{\s*let\s*e\s*=\s*(?:\/\* @__PURE__ \*\/\s*)?new Uint8Array\()16(\))/g;

function keySizeReplace(_m: string, head: string, tail: string): string {
    return head + "32" + tail;
}

const WORKER1_KEY_SIZE_RULE: Rule = {
    label: "e2ee-key-32 (IndexedDBWorker)",
    pattern: KEY_SIZE_PATTERN,
    replace: keySizeReplace,
    marker: `generateRandomKey(){let e=/* @__PURE__ */ new Uint8Array(32)`,
};

const WORKER2_KEY_SIZE_RULE: Rule = {
    label: "e2ee-key-32 (crypto-store)",
    pattern: KEY_SIZE_PATTERN,
    replace: keySizeReplace,
    marker: `generateRandomKey(){let e=new Uint8Array(32)`,
};

const HOST_KEY_SIZE_RULE: Rule = {
    label: "e2ee-key-32 (host)",
    pattern: KEY_SIZE_PATTERN,
    replace: keySizeReplace,
    marker: `generateRandomKey() {\n\t\tlet e = /* @__PURE__ */ new Uint8Array(32)`,
};

/**
 * R7: accept Echo participant identities in the mediaFor filter. Echo's
 * /livekit/token derives LiveKit identities as 32-char lowercase hex
 * (derive_identity on the server), but stock Element Call filters participants
 * against MSC4195 backendIdentities (base64url sha256) — so every member,
 * including self, is filtered out, mediaFor returns null, and the call screen
 * stays blank with no local preview. Mirrors Android's ElementCallAssetPatcher
 * acceptEchoParticipantIdentities rule (echo commit 7da9dc78).
 */
const HOST_IDENTITY_FILTER_RULE: Rule = {
    label: "identity-filter (host)",
    pattern: /\.filter\(\(e\) => n\.includes\(e\.identity\)\)/g,
    replace: `.filter((e) => n.includes(e.identity)||/^[0-9a-f]{32}$/.test(e.identity))`,
    marker: `||/^[0-9a-f]{32}$/.test(e.identity)`,
};

const WIDGET_IDENTITY_FILTER_RULE: Rule = {
    label: "identity-filter (widget)",
    pattern: /\.filter\(e=>n\.includes\(e\.identity\)\)/g,
    replace: `.filter(e=>n.includes(e.identity)||/^[0-9a-f]{32}$/.test(e.identity))`,
    marker: `||/^[0-9a-f]{32}$/.test(e.identity)`,
};

/**
 * Every target file with the rules that apply to it. Paths are relative to the
 * deploy directory (chunk names are content-hashed, so an element-web update
 * that renames a chunk fails loudly below).
 */
const TARGETS: Array<{ file: string; rules: Rule[] }> = [
    { file: "bundles/5c066073ac52321603a1/3299.js", rules: [TOKEN_ENDPOINT_RULE] },
    { file: "bundles/5c066073ac52321603a1/4885.js", rules: [TOKEN_ENDPOINT_RULE] },
    {
        file: "bundles/5c066073ac52321603a1/8546.js",
        rules: [
            TOKEN_ENDPOINT_RULE,
            HOST_TRANSPORT_RULE,
            HOST_E2EE_GATE_RULE,
            HOST_KEY_SIZE_RULE,
            HOST_IDENTITY_FILTER_RULE,
        ],
    },
    {
        file: "widgets/element-call/assets/IndexedDBWorker-BPz05kYz.js",
        rules: [TOKEN_ENDPOINT_RULE, WORKER1_KEY_SIZE_RULE],
    },
    {
        file: "widgets/element-call/assets/indexeddb-crypto-store-DhcF1r_g.js",
        rules: [TOKEN_ENDPOINT_RULE, WORKER2_KEY_SIZE_RULE],
    },
    {
        file: "widgets/element-call/assets/index-CqnG6OLe.js",
        rules: [WIDGET_TRANSPORT_RULE, WIDGET_E2EE_GATE_RULE, WIDGET_IDENTITY_FILTER_RULE],
    },
];

function applyRule(content: string, rule: Rule, file: string): string {
    rule.pattern.lastIndex = 0;
    const matches = content.match(rule.pattern);
    const count = matches ? matches.length : 0;
    if (count > 0) {
        rule.pattern.lastIndex = 0;
        const out = content.replace(rule.pattern, rule.replace as any);
        console.log(`echo-livekit: ${rule.label} — ${count} replacement(s) in ${file}`);
        return out;
    }
    if (content.includes(rule.marker)) {
        console.log(`echo-livekit: ${rule.label} — already patched (${file})`);
        return content;
    }
    throw new Error(`echo-livekit: pattern drift — ${rule.label} not found and marker absent in ${file}`);
}

export async function patchEchoLiveKit(deployDir: string): Promise<void> {
    let updated = 0;
    let unchanged = 0;
    for (const { file, rules } of TARGETS) {
        const filePath = path.join(deployDir, ...file.split("/"));
        if (!fs.existsSync(filePath)) {
            throw new Error(`echo-livekit: missing target ${file} under ${deployDir}`);
        }
        const before = fs.readFileSync(filePath, "utf8");
        let content = before;
        for (const rule of rules) {
            content = applyRule(content, rule, file);
        }
        if (content !== before) {
            fs.writeFileSync(filePath, content);
            updated++;
        } else {
            unchanged++;
        }
    }
    console.log(`echo-livekit: done (${updated} file(s) updated, ${unchanged} already patched)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const deployDir = process.argv[2];
    if (!deployDir) {
        console.error("Usage: tsx scripts/echo-livekit-patch.ts <deployDir>");
        process.exit(1);
    }
    await patchEchoLiveKit(deployDir);
}
