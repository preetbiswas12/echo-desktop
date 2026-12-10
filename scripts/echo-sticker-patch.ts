/**
 * Copies the sticker picker page into the webapp deploy root so it ships
 * inside webapp.asar and is served at
 * `vector://vector/webapp/sticker-picker.html` — registerFileProtocol in
 * src/electron-main.ts maps `vector://vector/webapp/<path>` onto the asar
 * root, so any file at the deploy root is reachable under /webapp/.
 *
 * Fails loudly if the source page disappears or loses a key marker (upstream
 * or local drift), so a broken sticker picker can never ship silently.
 * Always overwriting the destination keeps the patch idempotent.
 */
import fs from "node:fs";
import path from "node:path";

const SOURCE = path.join("public", "sticker-picker.html");
const MARKERS = ["org.echoserver.stickers", "m.sticker"];

export function patchStickerPicker(deployDir: string): void {
    if (!fs.existsSync(SOURCE)) {
        throw new Error(`echo-stickers: ${SOURCE} missing — restore it before fetching`);
    }
    const src = fs.readFileSync(SOURCE, "utf8");
    for (const marker of MARKERS) {
        if (!src.includes(marker)) {
            throw new Error(`echo-stickers: ${SOURCE} lost marker "${marker}" — update scripts/echo-sticker-patch.ts`);
        }
    }
    const dest = path.join(deployDir, "sticker-picker.html");
    fs.writeFileSync(dest, src);
    console.log(`echo-stickers: sticker-picker.html → ${path.basename(deployDir)}/sticker-picker.html`);
}
