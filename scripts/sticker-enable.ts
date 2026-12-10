/**
 * Registers the Echo sticker picker as the account's m.stickerpicker widget.
 *
 * Reads/writes the m.widgets account-data event in exactly the shape
 * element-web's WidgetUtils.setUserWidget writes, so the stock Stickerpicker
 * component picks it up live (no restart needed).
 *
 * Usage:
 *   pnpm run stickers:enable -- --token <access_token>
 *   pnpm run stickers:enable -- --user @alice:echo-server --password hunter2
 *   ECHO_ACCESS_TOKEN=... pnpm run stickers:enable
 *
 * Re-run after every re-login: the widget URL embeds the access token the
 * picker uses to read the sticker catalog.
 */
const HOME_SERVER = "https://echo-server-a4ae.onrender.com";
const WIDGET_ID = "echo-stickerpicker";
const WIDGET_URL_PATH = "vector://vector/webapp/sticker-picker.html";

function argValue(flag: string): string | undefined {
    const argv = process.argv;
    const i = argv.indexOf(flag);
    if (i !== -1 && i + 1 < argv.length) return argv[i + 1];
    return undefined;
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

async function whoami(token: string): Promise<string> {
    const res = await fetch(`${HOME_SERVER}/_matrix/client/v3/account/whoami`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`whoami failed: HTTP ${res.status}`);
    const data = (await res.json()) as { user_id: string };
    return data.user_id;
}

async function main(): Promise<void> {
    const tokenArg = argValue("--token") ?? process.env.ECHO_ACCESS_TOKEN;
    const user = argValue("--user");
    const password = argValue("--password");
    let token = tokenArg;
    if (!token) {
        if (!user || !password) {
            throw new Error("provide a token via --token or ECHO_ACCESS_TOKEN, or credentials via --user/--password");
        }
        token = await login(user, password);
    }
    const userId = await whoami(token);

    // Read existing m.widgets map (404 → empty).
    const accountDataUrl = `${HOME_SERVER}/_matrix/client/v3/user/${encodeURIComponent(userId)}/account_data/m.widgets`;
    const getRes = await fetch(accountDataUrl, { headers: { Authorization: `Bearer ${token}` } });
    let map: Record<string, unknown> = {};
    if (getRes.ok) {
        const parsed = (await getRes.json()) as Record<string, unknown>;
        // Servers may return the content directly or wrapped in {content};
        // a wrapper's top level has no widget entries (no sender/state_key).
        if (
            parsed &&
            "content" in parsed &&
            typeof parsed["content"] === "object" &&
            parsed["content"] !== null &&
            !("sender" in parsed) &&
            !("state_key" in parsed)
        ) {
            map = parsed["content"] as Record<string, unknown>;
        } else {
            map = parsed;
        }
    } else if (getRes.status !== 404) {
        throw new Error(`reading m.widgets failed: HTTP ${getRes.status}: ${(await getRes.text()).slice(0, 300)}`);
    }

    const widgetUrl =
        `${WIDGET_URL_PATH}?access_token=${encodeURIComponent(token)}` +
        `&homeserver=${encodeURIComponent(HOME_SERVER)}`;
    map[WIDGET_ID] = {
        content: {
            id: WIDGET_ID,
            type: "m.stickerpicker",
            url: widgetUrl,
            name: "Echo Stickers",
            data: {},
            creatorUserId: userId,
        },
        sender: userId,
        state_key: WIDGET_ID,
        type: "m.widget",
        id: WIDGET_ID,
    };

    const putRes = await fetch(accountDataUrl, {
        method: "PUT",
        headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(map),
    });
    if (!putRes.ok) {
        throw new Error(`writing m.widgets failed: HTTP ${putRes.status}: ${(await putRes.text()).slice(0, 300)}`);
    }

    console.log(`echo-stickers: registered widget "${WIDGET_ID}" for ${userId}`);
    console.log(`echo-stickers: url = ${widgetUrl.slice(0, 60)}… (token embedded)`);
    console.log("echo-stickers: open the sticker button in any room and click Allow once (capability prompt).");
    console.log("echo-stickers: re-run this script after re-login — the embedded token goes stale then.");
}

main().catch((err: unknown) => {
    console.error(`echo-stickers: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
});
