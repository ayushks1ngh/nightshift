/** The signals a person or a supervisor stops a night with. `kill -9` cannot be handled, so it leaves no record. */
export type StopSignal = "SIGINT" | "SIGTERM";

type Listener = (signal: StopSignal) => void;
const listeners = new Set<Listener>();

/** Calls `listener` when SIGINT or SIGTERM stops the process, before it exits, until the returned function is called. */
export function onStopSignal(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tells every listener; one that fails is reported and never keeps the process from stopping. */
export function tellStopSignal(signal: StopSignal, report: (line: string) => void = (line) => void process.stderr.write(line)): void {
  for (const listener of listeners) {
    try {
      listener(signal);
    } catch (error) {
      report(`${new Date().toISOString()} [night] could not record the stop by ${signal}: ${(error as Error).message}\n`);
    }
  }
}
