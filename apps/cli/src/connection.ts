import type { Socket } from "node:net";
import type { Reply } from "./protocol.js";
import { type Daemon, host, proof, secret } from "./runtime.js";

type Hello = { proof: string; build: string; stopping: boolean };

function exchange(
  socket: Socket,
  port: number,
  path: string,
  post?: { token: string; body: unknown }
) {
  const { request } = process.getBuiltinModule("node:http");
  return new Promise<string>((resolve, reject) => {
    const outgoing = request(
      {
        host,
        port,
        path: `/api/v1/${path}`,
        // Giving both requests the socket directly precludes reconnecting after proof.
        createConnection: () => socket,
        method: post ? "POST" : "GET",
        headers: post
          ? {
              Connection: "close",
              Authorization: `Bearer ${post.token}`,
              "Content-Type": "application/json",
            }
          : { Connection: "keep-alive" },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          text += chunk;
          if (!post && text.length > 4096) response.destroy(new Error("Oversized hello"));
        });
        response.once("error", reject);
        response.once("end", () => resolve(text));
      }
    );
    outgoing.once("error", reject);
    outgoing.end(post && JSON.stringify(post.body));
  });
}

export async function connect(state: Daemon) {
  const nonce = secret();
  const socket = process.getBuiltinModule("node:net").connect(state.port, host);
  const close = () => socket.destroy();
  const timeout = setTimeout(() => socket.destroy(new Error("Daemon did not answer")), 2000);
  try {
    const text = await exchange(socket, state.port, `hello?nonce=${nonce}`);
    let hello: Hello | undefined;
    try {
      hello = JSON.parse(text);
    } catch {
      // A foreign HTTP listener need not speak JSON.
    }
    if (hello?.proof !== proof(state.token, nonce)) {
      close();
      return;
    }
    return {
      ...hello,
      close,
      async post<T>(path: string, body: unknown): Promise<Reply<T>> {
        const reply = await exchange(socket, state.port, path, { token: state.token, body });
        return JSON.parse(reply);
      },
    };
  } catch (error) {
    close();
    // Timeouts and resets can be transient. Never evict a busy daemon on that evidence.
    if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED") throw error;
  } finally {
    clearTimeout(timeout);
  }
}
