#!/usr/bin/env -S npx tsx
/*
 * Echo branding patch: rewrites user-visible Matrix/Element branding inside an
 * extracted element-web bundle (the "deploy" directory) so the UI reads as Echo.
 *
 * Applied automatically by fetch-package.ts before webapp.asar is packed (so it
 * survives every re-fetch), or standalone:
 *   tsx scripts/echo-brand-patch.ts <deployDir>
 *
 * Only string VALUES are touched — JSON keys, code identifiers (matrixTo,
 * matrixId, _matrix API paths, matrix.to / matrix.org URLs, %(placeholders)s)
 * are preserved.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const ECHO_SERVER = "echo-server-jfgi.onrender.com";

/**
 * Exact replacements for the English source strings (en_EN), keyed by their
 * slash-joined JSON path. Exact values keep the copy readable instead of doing
 * a blind swap.
 */
const EN_STRING_MAP: Record<string, string> = {
    "auth/autodiscovery_invalid_hs": "Homeserver URL does not appear to be a valid Echo homeserver",
    "auth/incorrect_credentials_detail": `Please note you are logging into the %(hs)s server, not ${ECHO_SERVER}.`,
    "auth/reset_password_email_not_associated":
        "Your email address does not appear to be associated with an Echo ID on this account provider.",
    "auth/server_picker_description":
        "You can use the custom server options to sign into other account providers by specifying a different homeserver URL. This allows you to use %(brand)s with an existing Echo account at a different account provider.",
    "auth/server_picker_explainer":
        "Use your preferred account provider if you have one, or host your own Echo homeserver.",
    "auth/server_picker_matrix.org":
        "Your Echo homeserver is a private account provider — a registration code is required to create an account.",
    "bug_reporting/matrix_security_issue": "To report a security issue, please contact your Echo server administrator.",
    "common/matrix": "Echo",
    "invite/unable_find_profiles_description_default":
        "Unable to find profiles for the Echo IDs listed below - would you like to invite them anyway?",
    "labs/feature_matrixrtc_slots": "Require open RTC slots for Echo Call calls",
    "powered_by_matrix": "Powered by Echo",
    "room_settings/advanced/unfederated": "This room is not accessible by remote Echo servers",
    "service_worker_error/description":
        "%(brand)s requires a service worker for loading authenticated media from Echo content repositories. This is not supported by your browser so you may experience media failing to load.",
    "settings/key_export_import/export_description_1":
        "This process allows you to export the keys for messages you have received in encrypted rooms to a local file. You will then be able to import the file into another Echo client in the future, so that client will also be able to decrypt these messages.",
    "settings/key_export_import/import_description_1":
        "This process allows you to import encryption keys that you had previously exported from another Echo client. You will then be able to decrypt any messages that the other client could decrypt.",
    "settings/prompt_invite": "Prompt before sending invites to potentially invalid Echo IDs",
    "settings/sessions/unverified_session_explainer_3":
        "For best security and privacy, it is recommended to use Echo clients that support encryption.",
    "settings/sidebar/metaspaces_video_rooms_description_invite_extension":
        "In conferences you can invite people outside of Echo.",
    "share/share_call_subtitle": "Link for external users to join the call without an Echo account:",
    "slash_command/query_not_found_phone_number": "Unable to find Echo ID for phone number",
    "spotlight/public_rooms/network_dropdown_selected_label": "Show: Echo rooms",
    // "timeline/disambiguated_profile" is intentionally absent: "%(matrixId)s" is a
    // code placeholder, not user-visible text, and renaming it would break rendering.
    "unsupported_server_description":
        "This server is using an older version of Echo. Upgrade to Echo %(version)s to use %(brand)s without errors.",
};

/** Placeholder values that must never be swapped. */
function swapMatrixWord(value: string): string {
    const guards = [
        "matrix.org",
        "Matrix.org",
        "matrix.to",
        "Matrix.to",
        "_matrix",
        "matrixTo",
        "matrixId",
        "matrix://",
        "MatrixRTC",
        "matrixRtc",
    ];
    let out = value;
    guards.forEach((g, i) => {
        out = out.split(g).join(`%%ECHO_GUARD_${i}%%`);
    });
    out = out.replace(/[Mm]atrix/g, (m) => (m === "Matrix" ? "Echo" : "echo"));
    // "Element" (the product name) → "Echo". Inflected brand forms are swapped
    // as whole tokens first — a prefix-only swap would mangle them ("Elementu"
    // → "Echou"). Then any standalone "Element" bounded by non-identifier
    // characters is swapped; the preceding-character rule keeps identifiers such
    // as `initializeElementCall` intact, and `welcome/title_element` ("Be in
    // your element", an idiom) is skipped by the caller.
    for (const [from, to] of Object.entries(ELEMENT_TOKEN_MAP)) {
        out = out.split(from).join(to);
    }
    out = out.replace(/(?<![\w$])Element(?![\w$])/g, "Echo");
    guards.forEach((g, i) => {
        out = out.split(`%%ECHO_GUARD_${i}%%`).join(g);
    });
    return out;
}

/**
 * Inflected forms of the untranslated product name in other languages, where a
 * bare prefix swap would leave a mangled word. Each appears as a possessive or
 * case suffix glued onto "Element" in that locale's copy.
 */
const ELEMENT_TOKEN_MAP: Record<string, string> = {
    Elementu: "Echo", // Serbian/Croatian: "u Elementu sadrži..."
    Elemento: "Echo", // Esperanto-style: "Via Elemento estas..."
    Elementiniz: "Echo", // Turkish: "Elementiniz yanlış..."
    Elementisi: "Echo", // Estonian: "Elementisi asetused..."
    Elementkonfiguration: "Echo", // Swedish compound: "Din Elementkonfiguration..."
};

type Json = string | Json[] | { [k: string]: Json } | boolean | number | null;

function isPlainObject(v: Json): v is { [k: string]: Json } {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function walkStrings(node: Json, prefix: string, isEn: boolean, changed: { n: number }): void {
    if (typeof node === "string") {
        return; // handled by caller
    }
    if (Array.isArray(node)) {
        node.forEach((item, i) => {
            if (typeof item === "string") {
                const swapped = swapMatrixWord(item);
                if (swapped !== item) {
                    node[i] = swapped;
                    changed.n++;
                }
            } else {
                walkStrings(item, `${prefix}[${i}]`, isEn, changed);
            }
        });
        return;
    }
    if (isPlainObject(node)) {
        for (const key of Object.keys(node)) {
            const value = node[key];
            const childPath = prefix ? `${prefix}/${key}` : key;
            if (typeof value === "string") {
                let newValue = value;
                if (isEn && EN_STRING_MAP[childPath] !== undefined) {
                    newValue = EN_STRING_MAP[childPath];
                } else if (key === "title_element") {
                    // welcome/title_element is the idiom "Be in your element",
                    // not the product name — never swap it.
                    newValue = value;
                } else {
                    newValue = swapMatrixWord(value);
                }
                if (newValue !== value) {
                    node[key] = newValue;
                    changed.n++;
                }
            } else {
                walkStrings(value, childPath, isEn, changed);
            }
        }
    }
}

function patchI18n(deployDir: string): void {
    const i18nDir = path.join(deployDir, "i18n");
    if (!fs.existsSync(i18nDir)) return;
    for (const file of fs.readdirSync(i18nDir)) {
        if (!file.endsWith(".json")) continue;
        const filePath = path.join(i18nDir, file);
        const json = JSON.parse(fs.readFileSync(filePath, "utf8")) as Json;
        const changed = { n: 0 };
        walkStrings(json, "", file.startsWith("en_EN"), changed);
        if (changed.n > 0) {
            fs.writeFileSync(filePath, JSON.stringify(json, null, 4));
            console.log(`echo-brand: ${file} — ${changed.n} strings updated`);
        }
    }
}

function patchHtml(deployDir: string): void {
    const htmlPath = path.join(deployDir, "index.html");
    if (!fs.existsSync(htmlPath)) return;
    let html = fs.readFileSync(htmlPath, "utf8");
    const replacements: Array<[string, string]> = [
        ["<title>Element</title>", "<title>Echo</title>"],
        ['content="Element"', 'content="Echo"'],
        ["Sorry, Element requires JavaScript", "Sorry, Echo requires JavaScript"],
        ["https://app.element.io/themes/element/img/logos/opengraph.png", "themes/element/img/logos/opengraph.png"],
    ];
    let n = 0;
    for (const [from, to] of replacements) {
        while (html.includes(from)) {
            html = html.replace(from, to);
            n++;
        }
    }
    if (n > 0) {
        fs.writeFileSync(htmlPath, html);
        console.log(`echo-brand: index.html — ${n} replacements`);
    }
}

function patchManifest(deployDir: string): void {
    const manifestPath = path.join(deployDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) return;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    let changed = false;
    if (manifest["name"] !== "Echo") {
        manifest["name"] = "Echo";
        manifest["short_name"] = "Echo";
        manifest["theme_color"] = "#071A6E"; // Echo Navy
        changed = true;
    }
    if (changed) {
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 4));
        console.log("echo-brand: manifest.json updated");
    }
}

/**
 * Overwrites the bundle's icon/logo assets with the pre-rendered Echo images
 * from the cache directory produced by scripts/make-echo-icons.ps1
 * (%TEMP%/echo-icons/echo-<size>.png).
 */
function patchIcons(deployDir: string): void {
    const cacheDir = path.join(process.env.TEMP ?? process.env.TMP ?? "", "echo-icons");
    if (!fs.existsSync(cacheDir)) {
        console.warn("echo-brand: icon cache not found, run scripts/make-echo-icons.ps1 first");
        return;
    }
    const read = (size: number): Buffer | undefined => {
        const p = path.join(cacheDir, `echo-${size}.png`);
        return fs.existsSync(p) ? fs.readFileSync(p) : undefined;
    };

    // vector-icons: favicon set + manifest icons (plain and content-hashed names)
    const iconsDir = path.join(deployDir, "vector-icons");
    if (fs.existsSync(iconsDir)) {
        let n = 0;
        for (const file of fs.readdirSync(iconsDir)) {
            const m = /^(\d+)(\.[0-9a-f]+)?\.png$/.exec(file);
            if (!m) continue;
            const buf = read(Number(m[1]));
            if (buf) {
                fs.writeFileSync(path.join(iconsDir, file), buf);
                n++;
            }
        }
        console.log(`echo-brand: vector-icons — ${n} icons replaced`);
    }

    // Element logos inside the theme (fallback auth logo, badge-drawing logo, og image)
    const logosDir = path.join(deployDir, "themes", "element", "img", "logos");
    if (fs.existsSync(logosDir)) {
        const appLogo = read(320);
        const appLogoPath = path.join(logosDir, "element-app-logo.png");
        if (appLogo && fs.existsSync(appLogoPath)) {
            fs.writeFileSync(appLogoPath, appLogo);
        }
        const png320 = read(320);
        const svgPath = path.join(logosDir, "element-logo.svg");
        if (png320 && fs.existsSync(svgPath)) {
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320"><image width="320" height="320" href="data:image/png;base64,${png320.toString("base64")}"/></svg>`;
            fs.writeFileSync(svgPath, svg);
        }
        const ogPath = path.join(logosDir, "opengraph.png");
        const og = path.join(cacheDir, "echo-opengraph.png");
        if (fs.existsSync(ogPath) && fs.existsSync(og)) {
            fs.writeFileSync(ogPath, fs.readFileSync(og));
        }
        console.log("echo-brand: theme logos replaced");
    }
}

/** Sample config shipped in the bundle: rebrand its display-name fields. */
function patchSampleConfig(deployDir: string): void {
    const samplePath = path.join(deployDir, "config.sample.json");
    if (!fs.existsSync(samplePath)) return;
    let src = fs.readFileSync(samplePath, "utf8");
    const before = src;
    src = src.split('"brand": "Element Call"').join('"brand": "Echo Call"');
    src = src.split('"brand": "Element"').join('"brand": "Echo"');
    // Help URLs point at Element's help pages; blank them (the runtime config
    // blanks them too, and the bundle patch nulls the hrefs).
    src = src.replace(/"(help_url|help_encryption_url|help_key_storage_url)":\s*"[^"]*"/g, '"$1": ""');
    if (src !== before) {
        fs.writeFileSync(samplePath, src);
        console.log("echo-brand: config.sample.json — brand fields updated");
    }
}

/**
 * Bundle-level branding. The webapp ships three kinds of "Element" text:
 *
 *  1. "Element Call" — the call product's name, in every locale's embedded
 *     element-call i18n, component strings, log lines and comments. A raw
 *     substring swap is safe: identifiers never contain a space, and the SPDX
 *     license headers don't contain the phrase.
 *  2. Bare "Element" inside element-call's embedded i18n strings (those
 *     chunks are recognised by `link_copied_toast` or `url_params` together
 *     with `join_button` — no single key is present in every locale, e.g.
 *     the Greek chunk lacks `link_copied_toast`) — e.g.
 *     "To continue to Element". Swapped only inside double-quoted string
 *     literals via patterns that cannot hit code (`instanceof Element`,
 *     `e.Element = n`) or property keys (`"Element":`, `["Element"]`).
 *  3. A handful of exact literals elsewhere (logo alt text, config fallbacks).
 *  4. Help-link anchors. Echo has no help pages, so the four hardcoded
 *     `href: SdkConfig…get("help_…")` props (settings Help & About, the
 *     encryption confirmation dialog, the key-storage panel) are nulled —
 *     config also blanks the three help_* keys, but the render sites pass
 *     the value straight to href with no empty check, so an empty string
 *     would render a dead link; `href: null` renders an inert anchor.
 *     Intentionally NOT touched: `ELEMENT_BRAND` (functional constant),
 *     mobileguide.js app names (they link to the real Element app-store
 *     listings), and copyright/SPDX headers.
 *
 * Fails loudly when the expected strings disappear (upstream restructure),
 * so a broken rebrand can never ship silently.
 */
function patchBundleBranding(deployDir: string): void {
    const jsFiles: string[] = [];
    const walk = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(p);
            else if (entry.name.endsWith(".js")) jsFiles.push(p);
        }
    };
    walk(deployDir);

    // Exact literals outside the element-call i18n chunks (rule 3).
    const exact: Array<[string, string]> = [
        ['alt: "Element"', 'alt: "Echo"'],
        ['? _config$brand : "Element"', '? _config$brand : "Echo"'],
        ['defaultDeviceDisplayName: "Element login check"', 'defaultDeviceDisplayName: "Echo login check"'],
        [
            '"Element prefix URL does not appear to be an HTTP(S) URL"',
            '"Echo prefix URL does not appear to be an HTTP(S) URL"',
        ],
        ['brand: "Element"', 'brand: "Echo"'],
    ];
    // Help-link hrefs nulled to inert anchors (rule 4) — see doc comment.
    const helpHrefs: Array<[string, string]> = [
        ['href: SdkConfig/* default */.A.get("help_url")', "href: null"],
        ['href: SdkConfig/* default */.A.get("help_encryption_url")', "href: null"],
        ['href: SdkConfig/* default */.A.get("help_key_storage_url")', "href: null"],
    ];
    // Bare-brand patterns for element-call's embedded i18n (rule 2). Each is
    // anchored so it can only match inside a string literal: a leading/trailing
    // quote, never code. The lookahead skips property keys and index access.
    const i18nPatterns: Array<[RegExp, string]> = [
        [/ Element"/g, ' Echo"'], // string tail: "…to Element"
        [/"Element /g, '"Echo '], // string head: "Element Κεντρική…"
        [/"Element'/g, "\"Echo'"], // possessive: "Element'e devam… (keep the apostrophe!)
        [/"Element"(?![:\]])/g, '"Echo"'], // exact value, not a key/index
    ];

    let callReplaced = 0;
    let echoCallSeen = 0;
    let markerSeen = false;
    let i18nReplaced = 0;
    let exactReplaced = 0;
    let helpReplaced = 0;
    let helpNullSeen = false;
    for (const file of jsFiles) {
        const src = fs.readFileSync(file, "utf8");
        let out = src;

        // Rule 1: product name, everywhere (raw — safe, see doc comment).
        const hits = (out.match(/Element Call/g) ?? []).length;
        if (hits > 0) {
            out = out.split("Element Call").join("Echo Call");
            callReplaced += hits;
        } else if (out.includes("Echo Call")) {
            echoCallSeen++;
        }

        // Rule 2: bare brand inside element-call's embedded i18n chunks only.
        // Marker: (link_copied_toast OR url_params) AND join_button — covers
        // every locale chunk while excluding element-web's own bundles
        // (element-web-app.js/init.js have join_button but neither of the
        // other two) and DOM/vendor code (6781.js etc.).
        if ((out.includes("link_copied_toast") || out.includes("url_params")) && out.includes("join_button")) {
            markerSeen = true;
            for (const [re, to] of i18nPatterns) {
                const before = out;
                out = out.replace(re, to);
                i18nReplaced += before.match(re)?.length ?? 0;
            }
        }
        // Rule 3: exact literals anywhere in the bundles (alt text, config
        // fallbacks). The patterns are specific enough to never match code.
        for (const [from, to] of exact) {
            if (out.includes(from)) {
                exactReplaced += out.split(from).length - 1;
                out = out.split(from).join(to);
            }
        }
        // Rule 4: null the help-link hrefs (see doc comment). Anchor-
        // specific needles, so they cannot hit code; runs after rule 3.
        for (const [from, to] of helpHrefs) {
            if (out.includes(from)) {
                helpReplaced += out.split(from).length - 1;
                out = out.split(from).join(to);
            }
        }
        if (out.includes("href: null")) helpNullSeen = true;

        if (out !== src) fs.writeFileSync(file, out);
    }

    if (callReplaced === 0 && echoCallSeen === 0) {
        throw new Error(
            "echo-brand: no bundle contains 'Element Call' — call branding drifted; update scripts/echo-brand-patch.ts",
        );
    }
    if (!markerSeen) {
        throw new Error(
            "echo-brand: no bundle contains element-call i18n ((link_copied_toast|url_params)+join_button) — widget i18n layout changed; update scripts/echo-brand-patch.ts",
        );
    }
    if (helpReplaced === 0 && !helpNullSeen) {
        throw new Error(
            "echo-brand: no bundle contains the help-link href props — help UI changed; update scripts/echo-brand-patch.ts",
        );
    }
    console.log(
        `echo-brand: bundles — 'Element Call' x${callReplaced}` +
            (callReplaced === 0 ? " (already patched)" : "") +
            `, element-call i18n x${i18nReplaced}, exact literals x${exactReplaced}, help links x${helpReplaced}`,
    );
}

export async function patchEchoBranding(deployDir: string): Promise<void> {
    patchI18n(deployDir);
    patchHtml(deployDir);
    patchManifest(deployDir);
    patchBundleBranding(deployDir);
    patchSampleConfig(deployDir);
    patchIcons(deployDir);
    console.log("echo-brand: done");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const deployDir = process.argv[2];
    if (!deployDir) {
        console.error("Usage: tsx scripts/echo-brand-patch.ts <deployDir>");
        process.exit(1);
    }
    await patchEchoBranding(deployDir);
}
