/* Builds phantom.html — the single file the Download button hands out.
 *
 *   bun gen-phantom.mjs      (or: node gen-phantom.mjs)
 *
 * phantom.loader.js is the readable source. Boiling it down here keeps the file
 * a single upload and keeps its code out of plain sight: it is XOR'd with the
 * key below and base64'd, and phantom.html decodes it and runs it. That is
 * obfuscation, not encryption — the key travels with the file, so anyone who
 * opens devtools can read the code, and the site it loads is public anyway.
 */
import { readFileSync, writeFileSync } from "node:fs";

const KEY = [0x51, 0x2f, 0x9c, 0x1d, 0x77, 0xe3, 0x0a, 0x46, 0xb8, 0x31, 0x5d, 0xc4];

const source = readFileSync(new URL("./phantom.loader.js", import.meta.url), "utf8");
const bytes = Buffer.from(source, "utf8");
const hidden = Buffer.alloc(bytes.length);
for (let i = 0; i < bytes.length; i++) hidden[i] = bytes[i] ^ KEY[i % KEY.length];

const blob = hidden.toString("base64");
const key = KEY.map((k) => "0x" + k.toString(16)).join(", ");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Phantom</title>
<style>
	html, body { height: 100%; margin: 0; }
	body {
		display: flex; align-items: center; justify-content: center;
		background: #0b0b0c; color: #e8e8ea;
		font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
	}
	.boot { max-width: 30rem; padding: 24px; text-align: center; }
	.ring {
		width: 32px; height: 32px; margin: 0 auto 16px;
		border: 3px solid rgba(255, 255, 255, 0.16); border-top-color: #fff;
		border-radius: 50%; animation: spin 0.85s linear infinite;
	}
	@keyframes spin { to { transform: rotate(360deg); } }
	@media (prefers-reduced-motion: reduce) { .ring { animation-duration: 2.4s; } }
	p { margin: 0; color: #b6b6bb; }
	a { color: #fff; }
	small { color: #8b8b93; }
</style>
</head>
<body>
	<div class="boot">
		<div class="ring" id="ring"></div>
		<p id="msg">Starting Phantom\u2026</p>
	</div>
	<script>
		/* The loader is stored obfuscated: XOR'd with this key and base64'd, then
		   decoded and run here. It is not a secret — anyone with devtools can
		   read it, and the site it loads is public. */
		(function () {
			"use strict";
			var KEY = [${key}];
			var BLOB = "${blob}";
			var raw = atob(BLOB);
			var bytes = new Uint8Array(raw.length);
			for (var i = 0; i < raw.length; i++) {
				bytes[i] = raw.charCodeAt(i) ^ KEY[i % KEY.length];
			}
			try {
				new Function(new TextDecoder("utf-8").decode(bytes))();
			} catch (err) {
				var ring = document.getElementById("ring");
				var msg = document.getElementById("msg");
				if (ring) ring.style.display = "none";
				if (msg) msg.textContent = "Phantom could not start: " + err.message;
			}
		})();
	</script>
</body>
</html>
`;

writeFileSync(new URL("./phantom.html", import.meta.url), html.replace(/\n/g, "\r\n"));
console.log(
	"phantom.html  " + (Buffer.byteLength(html) / 1024).toFixed(1) + " KB" +
	"  (loader " + (bytes.length / 1024).toFixed(1) + " KB, stored " + (blob.length / 1024).toFixed(1) + " KB)"
);
