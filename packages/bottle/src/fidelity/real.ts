import { type ChildProcess, fork } from "node:child_process";
import { LIBRARIES } from "./build.ts";

export interface Answer {
  status: number;
  // biome-ignore lint/suspicious/noExplicitAny: Valhalla's answers
  body: any;
  cpuMs?: number;
}

/** The real Valhalla on a graph (build.ts). */
export class Real {
  private readonly child: ChildProcess;
  // biome-ignore lint/suspicious/noExplicitAny: messages of engine.ts
  private readonly waiting = new Map<number, (message: any) => void>();
  private last = 0;

  private constructor(dir: string, env: NodeJS.ProcessEnv) {
    this.child = fork(new URL("./engine.ts", import.meta.url), [dir], {
      env: { ...process.env, ...LIBRARIES, UV_THREADPOOL_SIZE: "1", ...env },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    this.child.on("message", (message: { id: number }) => {
      this.waiting.get(message.id)?.(message);
      this.waiting.delete(message.id);
    });
  }

  static async start(dir: string, env: NodeJS.ProcessEnv = {}): Promise<Real> {
    const real = new Real(dir, env);
    await new Promise<void>((done, failed) => {
      real.waiting.set(0, () => done());
      real.child.once("exit", (code) => failed(new Error(`Valhalla ended with ${code}`)));
    });
    return real;
  }

  async ask(path: string, body: object): Promise<Answer> {
    const id = ++this.last;
    const { text, error, cpuMs } = await new Promise<{
      text?: string;
      error?: { message: string };
      cpuMs: number;
    }>((resolve) => {
      this.waiting.set(id, resolve);
      this.child.send({ id, path, body: JSON.stringify(body) });
    });
    if (text !== undefined) return { status: 200, body: JSON.parse(text), cpuMs };
    return { status: 400, body: error, cpuMs };
  }

  stop(): void {
    this.child.removeAllListeners("exit");
    this.child.kill();
  }
}
