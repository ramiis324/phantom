// wisp TCP relay: one WebSocket and many TCP streams, the wisp protocol.
// Packets are [type: u8][stream id: u32 little-endian][payload]:
//   CONNECT  1  payload is [stream type: u8][port: u16 little-endian][host]
//   DATA     2  payload is TCP bytes for that stream
//   CONTINUE 3  payload is the byte credit to send with (id 0: whole socket)
//   CLOSE    4  payload is a reason byte
import { connect } from "cloudflare:sockets";

const CONNECT = 1;
const DATA = 2;
const CONTINUE = 3;
const CLOSE = 4;
// The client holds a stream's bytes until it has credit, and takes each
// CONTINUE as the whole credit rather than an addition, so hand a generous
// one out and top it up as data arrives.
const CREDIT = 4 * 1024 * 1024;

function packet(type, id, payload) {
	const head = new Uint8Array(5);
	head[0] = type;
	new DataView(head.buffer).setUint32(1, id, true);
	const out = new Uint8Array(head.length + payload.length);
	out.set(head, 0);
	out.set(payload, head.length);
	return out;
}

function credit(size) {
	const bytes = new Uint8Array(4);
	new DataView(bytes.buffer).setUint32(0, size, true);
	return bytes;
}

export default {
	async fetch(request, env) {
		if (request.headers.get("Upgrade") !== "websocket") {
			return new Response("wisp tcp relay: use ws", { status: 426 });
		}
		const url = new URL(request.url);
		const token = url.pathname.replace(/^\/+|\/+$/g, "").split("/")[0];
		if (!env.WISP_SECRET || token !== env.WISP_SECRET) {
			return new Response("forbidden", { status: 403 });
		}

		const pair = new WebSocketPair();
		const client = pair[0];
		const server = pair[1];
		server.accept();

		const streams = new Map();

		function send(bytes) {
			if (server.readyState !== WebSocket.OPEN) return;
			try { server.send(bytes); } catch (e) {}
		}

		function drop(id, stream, reason) {
			if (!streams.delete(id)) return;
			try { stream.tcp.close(); } catch (e) {}
			/* A close from this side says why; the client's own CLOSE already
			   said it, so that one gets no answer back. */
			if (typeof reason === "number") send(packet(CLOSE, id, new Uint8Array([reason])));
		}

		/* The first packet is what tells the client the relay is there, and it
		   carries the socket's credit. */
		send(packet(CONTINUE, 0, credit(CREDIT)));

		async function open(id, host, port) {
			if (streams.has(id)) return;
			let tcp;
			try {
				tcp = connect({ hostname: host, port });
				await tcp.opened;
			} catch (e) {
				send(packet(CLOSE, id, new Uint8Array([1])));
				return;
			}
			const stream = { tcp: tcp };
			streams.set(id, stream);
			send(packet(CONTINUE, id, credit(CREDIT)));
			/* The tunnel is a raw TCP pipe: the browser runs its own TLS end
			   to end through it, so the relay never terminates or upgrades it. */
			(async () => {
				try {
					const reader = tcp.readable.getReader();
					while (true) {
						const step = await reader.read();
						if (step.done) break;
						send(packet(DATA, id, step.value));
					}
					drop(id, stream, 0);
				} catch (e) {
					drop(id, stream, 1);
				}
			})();
		}

		server.addEventListener("message", async (event) => {
			if (!(event.data instanceof ArrayBuffer)) return;
			const bytes = new Uint8Array(event.data);
			if (bytes.length < 5) return;
			const type = bytes[0];
			const id = new DataView(bytes.buffer, bytes.byteOffset + 1, 4).getUint32(0, true);
			const payload = bytes.subarray(5);

			if (type === CONNECT) {
				/* Only TCP streams are relayed. */
				if (payload.length < 3 || payload[0] !== 1) {
					send(packet(CLOSE, id, new Uint8Array([1])));
					return;
				}
				const port = payload[1] | (payload[2] << 8);
				const host = new TextDecoder().decode(payload.subarray(3));
				if (!/^[a-zA-Z0-9.\-]{1,120}$/.test(host) || !(port >= 1 && port <= 65535)) {
					send(packet(CLOSE, id, new Uint8Array([1])));
					return;
				}
				await open(id, host, port);
				return;
			}

			if (type === DATA) {
				const stream = streams.get(id);
				if (!stream) return;
				try {
					const writer = stream.tcp.writable.getWriter();
					await writer.write(payload.slice());
					writer.releaseLock();
				} catch (e) {
					drop(id, stream, 1);
					return;
				}
				send(packet(CONTINUE, id, credit(CREDIT)));
				return;
			}

			if (type === CLOSE) {
				const stream = streams.get(id);
				if (stream) drop(id, stream);
			}
		});

		server.addEventListener("close", () => {
			for (const entry of [...streams]) drop(entry[0], entry[1]);
		});

		return new Response(null, { status: 101, webSocket: client });
	}
};
