/**
 * Imports a folder of sticker images into the Echo sticker catalog.
 *
 * Flow (per docs/sticker-client-integration.md on the Echo server): create
 * the pack, then serially upload each image and add it as a sticker. Upload,
 * create and add share ONE rate budget (~burst 20, then ~4/min), so every
 * request goes through a retry loop that sleeps `retry_after_ms` on 429 —
 * a 30-sticker pack takes ~10 minutes; that is expected.
 *
 * Usage:
 *   pnpm run stickers:import -- --dir <folder> --name <pack> \
 *       [--desc "..."] [--keywords '["cute","cat"]'] \
 *       [--token <access_token> | --user <id> --password <pwd>]
 *
 * Images should be ≤512×512 (webp/png preferred); arbitrary sizes are
 * accepted by the server as-is.
 */
import fs from "node:fs";
import path from "node:path";

const HOME_SERVER = "https://echo-server-a4ae.onrender.com";
const EXT_TYPES: Record<string, string> = {
    ".png": "image/png",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
};

function argValue(flag: string): string | undefined {
    const argv = process.argv;
    const i = argv.indexOf(flag);
    if (i !== -1 && i + 1 < argv.length) return argv[i + 1];
    return undefined;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function login(user: string, password: string): Promise<string> {
    const res = await fetch(`${HOME_SERVER}/_matrix/client/v3/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            type: "m.login.password",
            identifier: { type: "m.id.user", user },
            password,
        }),
    });
    if (!res.ok) throw new Error(`login failed: HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { access_token: string };
    return data.access_token;
}

/** Runs a request; on 429 sleeps retry_after_ms (or 15s) and retries. */
async function request(label: string, doFetch: () => Promise<Response>): Promise<Response> {
    for (;;) {
        const res = await doFetch();
        if (res.status !== 429) return res;
        let delay = 15000;
        try {
            const body = (await res.json()) as { retry_after_ms?: number };
            if (typeof body.retry_after_ms === "number") delay = body.retry_after_ms;
        } catch {
            // Non-JSON 429 body — keep the default delay.
        }
        console.log(`  ${label}: rate limited — sleeping ${Math.round(delay / 1000)}s`);
        await sleep(delay);
    }
}

function authHeaders(token: string): Record<string, string> {
    return { Authorization: `Bearer ${token}` };
}

async function main(): Promise<void> {
    const dir = argValue("--dir");
    const name = argValue("--name");
    if (!dir || !name) {
        throw new Error(
            "usage: sticker-import --dir <folder> --name <pack> [--desc ...] [--keywords json] [--token|--user/--password]",
        );
    }
    const desc = argValue("--desc");
    const keywordsArg = argValue("--keywords");
    let keywords: string[] | undefined;
    if (keywordsArg) {
        keywords = JSON.parse(keywordsArg) as string[];
        if (!Array.isArray(keywords)) throw new Error("--keywords must be a JSON array of strings");
    }

    let token = argValue("--token") ?? process.env.ECHO_ACCESS_TOKEN;
    if (!token) {
        const user = argValue("--user");
        const password = argValue("--password");
        if (!user || !password) {
            throw new Error("provide a token via --token or ECHO_ACCESS_TOKEN, or credentials via --user/--password");
        }
        token = await login(user, password);
    }

    const files = fs
        .readdirSync(dir)
        .map((f) => path.join(dir, f))
        .filter((f) => fs.statSync(f).isFile() && EXT_TYPES[path.extname(f).toLowerCase()])
        .sort();
    if (files.length === 0) {
        throw new Error(`no images found in ${dir} (png/webp/jpg/gif)`);
    }
    console.log(`echo-stickers: importing ${files.length} images from ${dir} into pack "${name}"`);

    // Create the pack.
    const createRes = await request("create pack", () =>
        fetch(`${HOME_SERVER}/_matrix/client/unstable/org.echoserver.stickers/packs`, {
            method: "POST",
            headers: { ...authHeaders(token), "Content-Type": "application/json" },
            body: JSON.stringify({ name, ...(desc ? { description: desc } : {}) }),
        }),
    );
    if (!createRes.ok) {
        throw new Error(`create pack failed: HTTP ${createRes.status}: ${(await createRes.text()).slice(0, 300)}`);
    }
    const packId = ((await createRes.json()) as { pack_id: string }).pack_id;
    console.log(`  pack created: ${packId}`);

    // Serially upload + add each sticker.
    let done = 0;
    for (const file of files) {
        const base = path.basename(file);
        const ext = path.extname(file).toLowerCase();
        const type = EXT_TYPES[ext];
        const buf = fs.readFileSync(file);

        const upRes = await request(`upload ${base}`, () =>
            fetch(
                `${HOME_SERVER}/_matrix/media/v3/upload?filename=${encodeURIComponent(base)}` +
                    `&access_token=${encodeURIComponent(token)}`,
                { method: "POST", headers: { "Content-Type": type }, body: buf },
            ),
        );
        if (!upRes.ok) {
            throw new Error(`upload ${base} failed: HTTP ${upRes.status}: ${(await upRes.text()).slice(0, 300)}`);
        }
        const contentUri = ((await upRes.json()) as { content_uri: string }).content_uri;

        const stickerName = base.slice(0, base.length - ext.length);
        const addRes = await request(`add ${base}`, () =>
            fetch(`${HOME_SERVER}/_matrix/client/unstable/org.echoserver.stickers/packs/${packId}/stickers`, {
                method: "POST",
                headers: { ...authHeaders(token), "Content-Type": "application/json" },
                body: JSON.stringify({
                    mxc_url: contentUri,
                    name: stickerName,
                    ...(keywords ? { keywords } : {}),
                }),
            }),
        );
        if (!addRes.ok) {
            throw new Error(`add ${base} failed: HTTP ${addRes.status}: ${(await addRes.text()).slice(0, 300)}`);
        }
        done++;
        console.log(`  [${done}/${files.length}] ${base} → ${contentUri}`);
    }

    console.log(`echo-stickers: done — pack "${name}" (${packId}) with ${done} stickers`);
}

main().catch((err: unknown) => {
    console.error(`echo-stickers: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
});
